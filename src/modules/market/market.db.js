const { supabaseAdmin } = require('../../supabase');
const { getCseSymbol } = require('../prices/cseTickers');

const ANALYSIS = 'news_impact_analysis';
const ARTICLES = 'news_articles';
const PRICES = 'price_history';

/**
 * Latest analysis row per ticker. Pulls a recent window ordered by analyzed_at
 * and dedupes in memory (keeping the newest per ticker), which is cheap at this
 * scale and avoids a DISTINCT-ON the PostgREST API can't express directly.
 *
 * @param {{ limit?: number, lookback?: number }} opts
 * @returns {Promise<Array>} one row per ticker, newest first
 */
async function getLatestSignalsPerTicker({ lookback = 400 } = {}) {
  const { data, error } = await supabaseAdmin
    .from(ANALYSIS)
    .select(
      'article_id, ticker, company, sentiment, magnitude, confidence_score, risk_level, summary, analyzed_at',
    )
    .not('ticker', 'is', null)
    .order('analyzed_at', { ascending: false })
    .limit(lookback);

  if (error) throw new Error(`Failed to fetch signals: ${error.message}`);

  const seen = new Map();
  for (const row of data || []) {
    if (!seen.has(row.ticker)) seen.set(row.ticker, row);
  }
  return Array.from(seen.values());
}

/** All analysis rows for one ticker, newest first (history). */
async function getSignalsForTicker(ticker, limit = 20) {
  const { data, error } = await supabaseAdmin
    .from(ANALYSIS)
    .select(
      'article_id, ticker, company, sentiment, magnitude, confidence_score, risk_level, summary, analyzed_at',
    )
    .eq('ticker', ticker)
    .order('analyzed_at', { ascending: false })
    .limit(limit);

  if (error) throw new Error(`Failed to fetch signals for ${ticker}: ${error.message}`);
  return data || [];
}

/**
 * Recent analyzed articles with their impact rows, grouped by article.
 * Returns the newest `limit` distinct articles that have analysis.
 */
async function getRecentAnalyzedNews(limit = 20) {
  // Pull a window of recent analysis rows, then join article metadata.
  const { data: rows, error } = await supabaseAdmin
    .from(ANALYSIS)
    .select(
      'article_id, article_title, ticker, sentiment, magnitude, confidence_score, affects_cse, affected_sectors, classification_reasoning, analyzed_at',
    )
    .order('analyzed_at', { ascending: false })
    .limit(limit * 8);

  if (error) throw new Error(`Failed to fetch news: ${error.message}`);

  // Group by article_id, keep insertion order (already newest-first).
  const byArticle = new Map();
  for (const r of rows || []) {
    if (!byArticle.has(r.article_id)) {
      byArticle.set(r.article_id, {
        article_id: r.article_id,
        title: r.article_title,
        analyzed_at: r.analyzed_at,
        affects_cse: r.affects_cse,
        affected_sectors: r.affected_sectors || [],
        classification_reasoning: r.classification_reasoning,
        rows: [],
      });
    }
    byArticle.get(r.article_id).rows.push(r);
  }

  const articleIds = Array.from(byArticle.keys()).slice(0, limit);
  if (articleIds.length === 0) return [];

  // Fetch article metadata (url, published_date) for those ids.
  const { data: arts } = await supabaseAdmin
    .from(ARTICLES)
    .select('id, title, url, published_date, scraped_at')
    .in('id', articleIds);

  const artMeta = new Map((arts || []).map((a) => [a.id, a]));
  return articleIds.map((id) => ({ ...byArticle.get(id), article: artMeta.get(id) || null }));
}

/**
 * Paginated news feed with DB-side filters. Because analysis is stored one row
 * per (article, ticker), we page over a deduped stream of articles:
 *  - filters (sentiment / sector / title search / date) are applied at the DB
 *  - rows are ordered by analyzed_at desc, deduped to distinct articles
 *  - offset/limit are applied to the DISTINCT-article sequence
 *
 * @param {{ offset, limit, sig, sector, search, sinceIso }} opts
 * @returns {Promise<{ items: Array, hasMore: boolean }>}
 */
async function getNewsPage({ offset = 0, limit = 12, sig, sector, search, sinceIso } = {}) {
  // We need `offset + limit + 1` distinct articles to know if more exist.
  const wantArticles = offset + limit + 1;
  const byArticle = new Map();

  // Scan in chunks until we have enough distinct articles or run out.
  const CHUNK = 200;
  let from = 0;
  let exhausted = false;

  while (byArticle.size < wantArticles && !exhausted) {
    let q = supabaseAdmin
      .from(ANALYSIS)
      .select(
        'article_id, article_title, ticker, sentiment, magnitude, confidence_score, affects_cse, affected_sectors, classification_reasoning, analyzed_at',
      )
      .order('analyzed_at', { ascending: false })
      .range(from, from + CHUNK - 1);

    if (sig) q = q.eq('sentiment', sig);
    if (sector) q = q.contains('affected_sectors', [sector]);
    if (search) q = q.ilike('article_title', `%${search}%`);
    if (sinceIso) q = q.gte('analyzed_at', sinceIso);

    const { data, error } = await q;
    if (error) throw new Error(`Failed to fetch news page: ${error.message}`);
    if (!data || data.length === 0) {
      exhausted = true;
      break;
    }

    for (const r of data) {
      if (!byArticle.has(r.article_id)) {
        byArticle.set(r.article_id, {
          article_id: r.article_id,
          title: r.article_title,
          analyzed_at: r.analyzed_at,
          affects_cse: r.affects_cse,
          affected_sectors: r.affected_sectors || [],
          classification_reasoning: r.classification_reasoning,
          rows: [],
        });
      }
      byArticle.get(r.article_id).rows.push(r);
    }

    if (data.length < CHUNK) exhausted = true;
    from += CHUNK;
  }

  const allIds = Array.from(byArticle.keys());
  const pageIds = allIds.slice(offset, offset + limit);
  const hasMore = allIds.length > offset + limit;

  if (pageIds.length === 0) return { items: [], hasMore: false };

  const { data: arts } = await supabaseAdmin
    .from(ARTICLES)
    .select('id, title, url, published_date, scraped_at')
    .in('id', pageIds);
  const artMeta = new Map((arts || []).map((a) => [a.id, a]));

  return {
    items: pageIds.map((id) => ({ ...byArticle.get(id), article: artMeta.get(id) || null })),
    hasMore,
  };
}

/** Distinct affected sectors present in analysis (for the filter dropdown). */
async function getSectors() {
  const { data, error } = await supabaseAdmin
    .from(ANALYSIS)
    .select('affected_sectors')
    .not('affected_sectors', 'is', null)
    .order('analyzed_at', { ascending: false })
    .limit(1000);

  if (error) throw new Error(`Failed to fetch sectors: ${error.message}`);
  const set = new Set();
  for (const r of data || []) {
    for (const s of r.affected_sectors || []) set.add(s);
  }
  return Array.from(set).sort();
}

/** One article: metadata + all its analysis rows + decision trail. */
async function getArticleWithAnalysis(articleId) {
  const [{ data: article }, { data: analysis, error }] = await Promise.all([
    supabaseAdmin
      .from(ARTICLES)
      .select('id, title, content, url, published_date, scraped_at')
      .eq('id', articleId)
      .maybeSingle(),
    supabaseAdmin
      .from(ANALYSIS)
      .select('*')
      .eq('article_id', articleId)
      .order('confidence_score', { ascending: false }),
  ]);

  if (error) throw new Error(`Failed to fetch article analysis: ${error.message}`);
  return { article: article || null, analysis: analysis || [] };
}

/** Daily price history for a ticker within a date window. */
async function getPriceHistory(ticker, fromDate) {
  const { data, error } = await supabaseAdmin
    .from(PRICES)
    .select('date, open, high, low, close, volume')
    .eq('ticker', ticker)
    .gte('date', fromDate)
    .order('date', { ascending: true });

  if (error) throw new Error(`Failed to fetch prices for ${ticker}: ${error.message}`);
  return data || [];
}

/** Count of distinct articles analyzed since a timestamp. */
async function countNewsAnalyzedSince(sinceIso) {
  const { data, error } = await supabaseAdmin
    .from(ANALYSIS)
    .select('article_id')
    .gte('analyzed_at', sinceIso)
    .limit(2000);

  if (error) throw new Error(`Failed to count news: ${error.message}`);
  return new Set((data || []).map((r) => r.article_id)).size;
}

module.exports = {
  getLatestSignalsPerTicker,
  getSignalsForTicker,
  getRecentAnalyzedNews,
  getNewsPage,
  getSectors,
  getArticleWithAnalysis,
  getPriceHistory,
  countNewsAnalyzedSince,
  getCseSymbol,
};
