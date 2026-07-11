/**
 * News vector index (Pinecone) helpers — shared by the pipeline (live upsert of
 * CSE-affecting articles) and the backfill script (scripts/ingestNewsIndex.js).
 *
 * Env: PINECONE_API_KEY, PINECONE_NEWS_INDEX. If PINECONE_NEWS_INDEX is unset,
 * the module no-ops (so analysis never breaks when the index isn't configured).
 */
const { Pinecone } = require('@pinecone-database/pinecone');
const { embedText } = require('./embed');

let _index = null;

function isEnabled() {
  return Boolean(process.env.PINECONE_NEWS_INDEX && process.env.PINECONE_API_KEY);
}

function getNewsIndex() {
  if (!isEnabled()) return null;
  if (!_index) {
    const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    _index = pc.index(process.env.PINECONE_NEWS_INDEX);
  }
  return _index;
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
 * Aggregate per-company analysis rows into one signal summary for the article.
 * Accepts rows shaped like scoredAnalyses (ticker, sentiment, magnitude,
 * confidence_score, risk_level, summary) — from the pipeline or the DB.
 */
function aggregateSignal(rows) {
  const withTicker = (rows || []).filter((r) => r.ticker);
  const head = [...withTicker].sort(
    (a, b) => (b.confidence_score ?? 0) - (a.confidence_score ?? 0),
  )[0];

  let net = 0;
  for (const r of withTicker) {
    net += (SENT_SCORE[(r.sentiment || '').toLowerCase()] ?? 0) * (r.confidence_score ?? 0);
  }
  const sentiment = net > 0.05 ? 'positive' : net < -0.05 ? 'negative' : 'neutral';

  const magnitude =
    withTicker.map((r) => r.magnitude).sort((a, b) => (MAG_RANK[b] ?? 0) - (MAG_RANK[a] ?? 0))[0] ||
    'Low';
  const risk =
    withTicker.map((r) => r.risk_level).sort((a, b) => (RISK_RANK[b] ?? 0) - (RISK_RANK[a] ?? 0))[0] ||
    'Low';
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

/**
 * Build the Pinecone vector (id, values, metadata) for one CSE-affecting article.
 * Returns null if it can't be built (no title / embed fails).
 *
 * @param {object} article  { id, title, content, url, published_date, scraped_at }
 * @param {Array}  rows     per-company analysis rows (scoredAnalyses)
 * @param {object} classification { affected_sectors }
 */
async function buildArticleVector(article, rows, classification = {}) {
  const title = article.title || '';
  if (!title) return null;

  const withTicker = (rows || []).filter((r) => r.ticker);
  const tickers = [...new Set(withTicker.map((r) => r.ticker))];
  const companies = [...new Set(withTicker.map((r) => r.company).filter(Boolean))];
  const sectors = [...new Set(classification.affected_sectors || [])];
  const sig = aggregateSignal(rows);

  const body = (article.content || sig.headline_summary || '').slice(0, 4000);
  const text = `${title}\n\n${body}`;

  let values;
  try {
    values = await embedText(text);
  } catch {
    return null;
  }
  if (!Array.isArray(values) || values.length === 0) return null;

  return {
    id: `news-${article.id}`,
    values,
    metadata: {
      article_id: article.id,
      title,
      url: article.url || '',
      source: sourceFromUrl(article.url),
      published_date: article.published_date || '',
      scraped_at: article.scraped_at || '',
      analyzed_at: new Date().toISOString(),
      tickers,
      companies,
      sectors,
      sentiment: sig.sentiment,
      magnitude: sig.magnitude,
      risk: sig.risk,
      confidence: sig.confidence,
      headline_ticker: sig.headline_ticker || '',
    },
  };
}

/**
 * Upsert a single CSE-affecting article into the news index. Non-fatal: any
 * failure is logged and swallowed so it never breaks the analysis pipeline.
 * No-ops if the index isn't configured.
 */
async function upsertArticleVector(article, rows, classification) {
  const index = getNewsIndex();
  if (!index) return { skipped: true, reason: 'not_configured' };
  try {
    const vector = await buildArticleVector(article, rows, classification);
    if (!vector) return { skipped: true, reason: 'no_vector' };
    await index.upsert({ records: [vector] });
    return { upserted: true, id: vector.id };
  } catch (err) {
    console.warn(`[newsVector] upsert failed for article ${article?.id}: ${err.message}`);
    return { skipped: true, reason: 'error' };
  }
}

module.exports = {
  isEnabled,
  getNewsIndex,
  sourceFromUrl,
  aggregateSignal,
  buildArticleVector,
  upsertArticleVector,
};
