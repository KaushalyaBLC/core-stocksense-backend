/**
 * Retrieval helpers for the chat endpoints.
 * Pulls context from: the company KB Pinecone index, the news Pinecone index,
 * and Supabase (article rows + per-company analysis).
 *
 * News recency: all chat news queries are capped to the last 3 months so that
 * the AI never surfaces stale signals as current market context.
 */
const { Pinecone } = require('@pinecone-database/pinecone');
const { embedText } = require('../analysis/utils/embed');
const { queryKB } = require('../analysis/utils/pinecone');
const { supabaseAdmin } = require('../../supabase');

/**
 * Returns an ISO-8601 date string exactly 3 months before now.
 * Used as the recency cutoff for all chat news/analysis queries.
 */
function threeMonthsAgo() {
  const d = new Date();
  d.setMonth(d.getMonth() - 3);
  return d.toISOString().slice(0, 10); // 'YYYY-MM-DD'
}

let _newsIndex = null;
function getNewsIndex() {
  if (!process.env.PINECONE_NEWS_INDEX) return null;
  if (!_newsIndex) {
    const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
    _newsIndex = pc.index(process.env.PINECONE_NEWS_INDEX);
  }
  return _newsIndex;
}

/** Vector-search the company KB. Returns [{ ticker, company, industry, text, score }]. */
async function searchKB(embedding, topK = 5, minScore = 0.4) {
  const matches = await queryKB(embedding, topK * 2);
  const seen = new Map();
  for (const m of matches) {
    if ((m.score ?? 0) < minScore) continue;
    const t = m.metadata?.ticker;
    if (!t) continue;
    if (!seen.has(t) || m.score > seen.get(t).score) {
      seen.set(t, {
        ticker: t,
        company: m.metadata?.company ?? t,
        industry: m.metadata?.industry ?? '',
        text: m.metadata?.text ?? '',
        score: Math.round((m.score ?? 0) * 1000) / 1000,
      });
    }
  }
  return Array.from(seen.values()).sort((a, b) => b.score - a.score).slice(0, topK);
}

/**
 * Vector-search the news index.
 * Results are automatically restricted to articles published within the last
 * 3 months so chat answers never surface stale news as current context.
 *
 * @param {number[]} embedding
 * @param {object} [opts] { topK, minScore, filter } — filter is a Pinecone metadata filter.
 *   Any caller-supplied filter is merged with the date recency filter.
 */
async function searchNews(embedding, { topK = 5, minScore = 0.3, filter } = {}) {
  const index = getNewsIndex();
  if (!index) return [];

  // Build a recency filter: published_date >= YYYY-MM-DD (3 months ago).
  // Merge with any caller-supplied filter (e.g. ticker constraint).
  const recencyFilter = { published_date: { $gte: threeMonthsAgo() } };
  const combinedFilter = filter
    ? { $and: [recencyFilter, filter] }
    : recencyFilter;

  const res = await index.query({
    vector: embedding,
    topK,
    includeMetadata: true,
    filter: combinedFilter,
  });
  return (res.matches || [])
    .filter((m) => (m.score ?? 0) >= minScore)
    .map((m) => ({
      article_id: m.metadata?.article_id,
      title: m.metadata?.title ?? '',
      source: m.metadata?.source ?? '',
      published_date: m.metadata?.published_date ?? '',
      tickers: m.metadata?.tickers ?? [],
      companies: m.metadata?.companies ?? [],
      sectors: m.metadata?.sectors ?? [],
      sentiment: m.metadata?.sentiment ?? '',
      magnitude: m.metadata?.magnitude ?? '',
      confidence: m.metadata?.confidence ?? null,
      score: Math.round((m.score ?? 0) * 1000) / 1000,
    }));
}

/** Fetch one article + its per-company analysis rows from Supabase. */
async function getArticleContext(articleId) {
  const [{ data: article }, { data: analysis }] = await Promise.all([
    supabaseAdmin
      .from('news_articles')
      .select('id, title, content, url, published_date')
      .eq('id', articleId)
      .maybeSingle(),
    supabaseAdmin
      .from('news_impact_analysis')
      .select('ticker, company, sentiment, magnitude, confidence_score, risk_level, summary, bull_case, bear_case, affected_sectors, classification_reasoning')
      .eq('article_id', articleId)
      .order('confidence_score', { ascending: false }),
  ]);
  if (!article) return null;
  return { article, analysis: analysis || [] };
}

/**
 * Fetch recent analysis rows for specific tickers.
 * Restricted to analyses from the last 3 months so only current signals
 * are surfaced in chat context.
 */
async function getAnalysesByTickers(tickers, limit = 8) {
  if (!tickers || tickers.length === 0) return [];
  const { data } = await supabaseAdmin
    .from('news_impact_analysis')
    .select('ticker, company, article_title, sentiment, magnitude, confidence_score, risk_level, summary, analyzed_at')
    .in('ticker', tickers)
    .gte('analyzed_at', threeMonthsAgo())
    .order('analyzed_at', { ascending: false })
    .limit(limit);
  return data || [];
}

/** KB profile chunks for a single ticker (all topics). */
async function getCompanyKB(ticker) {
  // Embed the ticker/company name to pull its KB chunks, then keep only that ticker.
  const embedding = await embedText(`${ticker} company profile business financials`);
  const matches = await queryKB(embedding, 20);
  return matches
    .filter((m) => m.metadata?.ticker === ticker)
    .map((m) => ({ topic: m.metadata?.topic ?? '', text: m.metadata?.text ?? '' }));
}

module.exports = {
  getNewsIndex,
  searchKB,
  searchNews,
  getArticleContext,
  getAnalysesByTickers,
  getCompanyKB,
  embedText,
};
