/**
 * Ingest CSE-related news into the "news" Pinecone index.
 *
 * Source: Supabase news_articles + news_impact_analysis.
 * Filter: only articles the pipeline classified as affects_cse = true.
 * Embeds title + content (via gemini-embedding-001, 1536 dims — must match the
 * index) and upserts one vector per article with rich metadata: article
 * identity, affected companies/tickers/sectors, and the aggregated AI signal.
 *
 * Env: PINECONE_API_KEY, PINECONE_NEWS_INDEX (e.g. "news"), GOOGLE_API_KEY,
 *      SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 *
 * Usage:
 *   node scripts/ingestNewsIndex.js            # ingest all CSE articles
 *   node scripts/ingestNewsIndex.js --limit 50 # first 50 (testing)
 *   node scripts/ingestNewsIndex.js --dry-run  # no upsert, just report
 */
require('dotenv').config();

const { Pinecone } = require('@pinecone-database/pinecone');
const { supabaseAdmin } = require('../src/supabase');
const { embedText } = require('../src/modules/analysis/utils/embed');

const ANALYSIS = 'news_impact_analysis';
const ARTICLES = 'news_articles';
const PAGE = 1000; // Supabase page size when scanning analysis rows
const EMBED_CONCURRENCY = 4;
const UPSERT_BATCH = 50;

// ── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const LIMIT = (() => {
  const i = args.indexOf('--limit');
  return i >= 0 ? parseInt(args[i + 1], 10) : Infinity;
})();
// Resume support: skip the first N already-ingested articles.
const SKIP = (() => {
  const i = args.indexOf('--skip');
  return i >= 0 ? parseInt(args[i + 1], 10) : 0;
})();

const log = (...a) => console.log(`[news-ingest] ${new Date().toISOString()} -`, ...a);

function getNewsIndex() {
  const name = process.env.PINECONE_NEWS_INDEX;
  if (!name) throw new Error('PINECONE_NEWS_INDEX is not set');
  const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
  return pc.index(name);
}

/** Source name from an article URL host. */
function sourceFromUrl(url) {
  if (!url) return 'CSE News';
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return host.split('.')[0].replace(/^\w/, (c) => c.toUpperCase());
  } catch {
    return 'CSE News';
  }
}

const SENT_SCORE = { positive: 1, neutral: 0, negative: -1 };
const MAG_RANK = { High: 3, Medium: 2, Low: 1 };
const RISK_RANK = { High: 3, Medium: 2, Low: 1 };

/**
 * Fetch every affects_cse=true analysis row (paged) and group by article_id.
 * @returns {Map<number, { rows: object[] }>}
 */
async function loadCseAnalysisByArticle() {
  const byArticle = new Map();
  let from = 0;
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from(ANALYSIS)
      .select(
        'article_id, article_title, affected_sectors, company, ticker, sentiment, magnitude, confidence_score, risk_level, summary, analyzed_at',
      )
      .eq('affects_cse', true)
      .order('analyzed_at', { ascending: false })
      .range(from, from + PAGE - 1);

    if (error) throw new Error(`Supabase read failed: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const r of data) {
      if (!byArticle.has(r.article_id)) {
        byArticle.set(r.article_id, {
          article_id: r.article_id,
          title: r.article_title,
          analyzed_at: r.analyzed_at,
          sectors: new Set(),
          rows: [],
        });
      }
      const g = byArticle.get(r.article_id);
      for (const s of r.affected_sectors || []) g.sectors.add(s);
      g.rows.push(r);
    }

    if (data.length < PAGE) break;
    from += PAGE;
  }
  return byArticle;
}

/** Aggregate the per-company rows of an article into a single signal summary. */
function aggregateSignal(rows) {
  const withTicker = rows.filter((r) => r.ticker);
  // Headline company = highest confidence.
  const head = [...withTicker].sort(
    (a, b) => (b.confidence_score ?? 0) - (a.confidence_score ?? 0),
  )[0];

  // Net sentiment across companies (weighted by confidence).
  let net = 0;
  for (const r of withTicker) {
    net += (SENT_SCORE[(r.sentiment || '').toLowerCase()] ?? 0) * (r.confidence_score ?? 0);
  }
  const sentiment = net > 0.05 ? 'positive' : net < -0.05 ? 'negative' : 'neutral';

  const magnitude =
    withTicker
      .map((r) => r.magnitude)
      .sort((a, b) => (MAG_RANK[b] ?? 0) - (MAG_RANK[a] ?? 0))[0] || 'Low';
  const risk =
    withTicker
      .map((r) => r.risk_level)
      .sort((a, b) => (RISK_RANK[b] ?? 0) - (RISK_RANK[a] ?? 0))[0] || 'Low';
  const confidence = Math.round((head?.confidence_score ?? 0) * 100);

  return {
    sentiment,
    magnitude,
    risk,
    confidence,
    headline_ticker: head?.ticker ?? null,
    headline_summary: head?.summary ?? '',
  };
}

async function main() {
  log(`Starting news-index ingest${DRY_RUN ? ' (DRY RUN)' : ''}${LIMIT !== Infinity ? ` limit=${LIMIT}` : ''}`);
  log(`Target index: ${process.env.PINECONE_NEWS_INDEX}`);

  log('Loading CSE-affecting analysis rows...');
  const byArticle = await loadCseAnalysisByArticle();
  let articleIds = Array.from(byArticle.keys());
  log(`Found ${articleIds.length} distinct CSE-related articles`);
  // Deterministic order (analyzed_at desc) → --skip resumes reliably.
  if (SKIP > 0) {
    articleIds = articleIds.slice(SKIP);
    log(`Skipping first ${SKIP} (already ingested) → ${articleIds.length} remaining`);
  }
  if (LIMIT !== Infinity) articleIds = articleIds.slice(0, LIMIT);

  // Fetch article metadata (url, dates, content) in chunks.
  const artMeta = new Map();
  for (let i = 0; i < articleIds.length; i += 500) {
    const chunk = articleIds.slice(i, i + 500);
    const { data } = await supabaseAdmin
      .from(ARTICLES)
      .select('id, title, content, url, published_date, scraped_at')
      .in('id', chunk);
    for (const a of data || []) artMeta.set(a.id, a);
  }

  const index = DRY_RUN ? null : getNewsIndex();
  let embedded = 0;
  let upserted = 0;
  let skipped = 0;
  let pending = [];

  async function flush() {
    // Only keep well-formed vectors (id + non-empty values array).
    const batch = pending.filter(
      (v) => v && v.id && Array.isArray(v.values) && v.values.length > 0,
    );
    pending = [];
    if (batch.length === 0) return;
    // Pinecone SDK v8 takes an options object: { records: [...] }.
    if (!DRY_RUN) await index.upsert({ records: batch });
    upserted += batch.length;
    log(`Upserted batch (${upserted}/${articleIds.length})`);
  }

  // Process with small embedding concurrency.
  for (let i = 0; i < articleIds.length; i += EMBED_CONCURRENCY) {
    const group = articleIds.slice(i, i + EMBED_CONCURRENCY);
    const vectors = await Promise.all(
      group.map(async (id) => {
        const g = byArticle.get(id);
        const art = artMeta.get(id);
        const title = g.title || art?.title || '';
        if (!title) return null;

        const withTicker = g.rows.filter((r) => r.ticker);
        const tickers = [...new Set(withTicker.map((r) => r.ticker))];
        const companies = [...new Set(withTicker.map((r) => r.company).filter(Boolean))];
        const sectors = [...g.sectors];
        const sig = aggregateSignal(g.rows);

        // Text to embed: title + content excerpt (falls back to summary).
        const body = (art?.content || sig.headline_summary || '').slice(0, 4000);
        const text = `${title}\n\n${body}`;

        let embedding;
        try {
          embedding = await embedText(text);
        } catch (e) {
          log(`Embed failed for article ${id}: ${e.message} — skipping`);
          return null;
        }
        if (!Array.isArray(embedding) || embedding.length === 0) {
          log(`Empty embedding for article ${id} — skipping`);
          return null;
        }
        embedded += 1;

        return {
          id: `news-${id}`,
          values: embedding,
          metadata: {
            // core
            article_id: id,
            title,
            url: art?.url || '',
            source: sourceFromUrl(art?.url),
            published_date: art?.published_date || '',
            scraped_at: art?.scraped_at || '',
            analyzed_at: g.analyzed_at || '',
            // companies
            tickers,
            companies,
            sectors,
            // signal
            sentiment: sig.sentiment,
            magnitude: sig.magnitude,
            risk: sig.risk,
            confidence: sig.confidence,
            headline_ticker: sig.headline_ticker || '',
          },
        };
      }),
    );

    for (const v of vectors) {
      if (!v) {
        skipped += 1;
        continue;
      }
      pending.push(v);
      if (pending.length >= UPSERT_BATCH) await flush();
    }
  }
  await flush();

  log(
    `Done. embedded=${embedded}, upserted=${DRY_RUN ? 0 : upserted}, skipped=${skipped}` +
      (DRY_RUN ? ' (dry run — nothing written)' : ''),
  );
}

main().catch((err) => {
  console.error('[news-ingest] FAILED:', err);
  process.exit(1);
});
