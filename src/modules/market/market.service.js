const db = require('./market.db');
const { generateBrief } = require('./market.brief');
const redis = require('../../lib/redis');

// Tickers hidden from the dashboard (excluded from signals/news/overview).
const EXCLUDED_TICKERS = new Set(['EXPO']);

// Cache the LLM brief for 1 hour (Redis if configured; in-memory fallback).
const BRIEF_TTL_SECONDS = 60 * 60;
const BRIEF_CACHE_KEY = 'market:brief';
let briefMemoryCache = null; // { at, key, value } — fallback when Redis is off

// Minimal ticker → sector map for presentation (extends as coverage grows).
const SECTORS = {
  JKH: 'Diversified Holdings', HAYL: 'Diversified Holdings', LOLC: 'Diversified Holdings',
  SPEN: 'Tourism', AEL: 'Construction & Engineering',
  COMB: 'Banking', HNB: 'Banking', SAMP: 'Banking', NTB: 'Banking', LFIN: 'Finance',
  DIAL: 'Telecommunication', SLTL: 'Telecommunication',
  CTC: 'Manufacturing', LION: 'Beverage', CARG: 'Food & Beverage', DIST: 'Food & Beverage',
  TKYO: 'Manufacturing', DIMO: 'Motors', ASIR: 'Healthcare',
  LGAZ: 'Energy', LIOC: 'Energy', HSIG: 'Insurance', TJL: 'Manufacturing', SUN: 'Diversified Holdings',
};

const sectorFor = (ticker) => SECTORS[ticker] || 'CSE';

/** Derive the design's signal kind: strong-* when magnitude is High. */
function toSignalKind(sentiment, magnitude) {
  const s = (sentiment || 'neutral').toLowerCase();
  if (s !== 'positive' && s !== 'negative') return 'neutral';
  return magnitude === 'High' ? `strong-${s}` : s;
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

/** Relative "x ago" from an ISO/text timestamp. */
function timeAgo(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const mins = Math.max(1, Math.round((Date.now() - t) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

/** Map a raw analysis row → API signal shape. */
function toSignal(row) {
  return {
    ticker: row.ticker,
    company: row.company,
    sector: sectorFor(row.ticker),
    signal: toSignalKind(row.sentiment, row.magnitude),
    confidence: Math.round((row.confidence_score ?? 0) * 100),
    risk: row.risk_level || 'Low',
    magnitude: row.magnitude || 'Low',
    reason: row.summary || '',
    article_id: row.article_id,
    analyzed_at: row.analyzed_at,
  };
}

const isPos = (s) => s.signal.includes('positive');
const isNeg = (s) => s.signal.includes('negative');

async function listSignals({ tone = 'all', sector, minConfidence = 0, limit = 50 } = {}) {
  const rows = await db.getLatestSignalsPerTicker();
  let signals = rows.map(toSignal).filter((s) => !EXCLUDED_TICKERS.has(s.ticker));
  if (tone === 'positive') signals = signals.filter(isPos);
  else if (tone === 'negative') signals = signals.filter(isNeg);
  if (sector) signals = signals.filter((s) => s.sector === sector);
  if (minConfidence) signals = signals.filter((s) => s.confidence >= minConfidence);
  signals.sort((a, b) => b.confidence - a.confidence);
  return signals.slice(0, limit);
}

async function getTickerSignal(ticker) {
  const rows = await db.getSignalsForTicker(ticker.toUpperCase());
  if (rows.length === 0) return null;
  return { latest: toSignal(rows[0]), history: rows.map(toSignal) };
}

/** Map grouped article → API news shape. */
function toNews(group) {
  const tickerRows = group.rows.filter((r) => r.ticker && !EXCLUDED_TICKERS.has(r.ticker));
  const best = tickerRows.sort(
    (a, b) => (b.confidence_score ?? 0) - (a.confidence_score ?? 0),
  )[0];
  const headRow = best || group.rows[0];
  return {
    id: group.article_id,
    title: group.title || group.article?.title || 'Untitled',
    source: sourceFromUrl(group.article?.url),
    url: group.article?.url || null,
    published_at: group.article?.published_date || null,
    time: timeAgo(group.analyzed_at),
    signal: toSignalKind(headRow?.sentiment, headRow?.magnitude),
    magnitude: headRow?.magnitude || 'Low',
    confidence: Math.round((headRow?.confidence_score ?? 0) * 100),
    summary: group.classification_reasoning || headRow?.summary || '',
    affects_cse: group.affects_cse,
    affected_sectors: group.affected_sectors,
    affected_tickers: tickerRows.map((r) => r.ticker),
  };
}

async function listNews({ sig, sector, limit = 20 } = {}) {
  const groups = await db.getRecentAnalyzedNews(limit * 2);
  let news = groups.map(toNews);
  if (sig) news = news.filter((n) => n.signal.includes(sig));
  if (sector) news = news.filter((n) => (n.affected_sectors || []).includes(sector));
  return news.slice(0, limit);
}

const DAYS_FROM_RANGE = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 };

/**
 * Paginated, filtered news feed for the full News page.
 * @param {{ page, pageSize, sig, sector, search, range }} opts
 */
async function listNewsPage({ page = 0, pageSize = 12, sig, sector, search, range } = {}) {
  let sinceIso;
  if (range && DAYS_FROM_RANGE[range]) {
    sinceIso = new Date(Date.now() - DAYS_FROM_RANGE[range] * 86400000).toISOString();
  }

  const { items, hasMore } = await db.getNewsPage({
    offset: page * pageSize,
    limit: pageSize,
    sig: sig || undefined,
    sector: sector || undefined,
    search: search || undefined,
    sinceIso,
  });

  return { items: items.map(toNews), page, pageSize, hasMore };
}

async function listSectors() {
  return db.getSectors();
}

async function getNewsDetail(articleId) {
  const { article, analysis } = await db.getArticleWithAnalysis(articleId);
  if (!article) return null;
  const companies = analysis
    .filter((r) => r.ticker && !EXCLUDED_TICKERS.has(r.ticker))
    .map((r) => ({
      ...toSignal(r),
      bull_case: r.bull_case ?? null,
      bear_case: r.bear_case ?? null,
      time_horizon: r.time_horizon ?? null,
    }));
  return {
    id: article.id,
    title: article.title,
    source: sourceFromUrl(article.url),
    url: article.url,
    published_at: article.published_date,
    content: article.content,
    affects_cse: analysis[0]?.affects_cse ?? null,
    affected_sectors: analysis[0]?.affected_sectors ?? [],
    classification_reasoning: analysis[0]?.classification_reasoning ?? null,
    macro_context: analysis[0]?.macro_context ?? null,
    decision_trail: analysis[0]?.decision_trail ?? null,
    companies,
  };
}

const RANGE_DAYS = { '1M': 30, '3M': 90, '6M': 180, '1Y': 365 };

async function getPrices(ticker, range = '3M') {
  const days = RANGE_DAYS[range] || 90;
  const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const points = await db.getPriceHistory(ticker.toUpperCase(), from);
  return { ticker: ticker.toUpperCase(), range, points };
}

/** Aggregate everything the dashboard needs above the fold (7-day window). */
async function getOverview() {
  const weekAgo = new Date(Date.now() - 7 * 86400000);

  const [signals, newsGroups, analyzedWeek] = await Promise.all([
    listSignals({ limit: 100 }),
    db.getRecentAnalyzedNews(10),
    db.countNewsAnalyzedSince(weekAgo.toISOString()),
  ]);

  const positives = signals.filter(isPos);
  const negatives = signals.filter(isNeg);
  const neutrals = signals.filter((s) => s.signal === 'neutral');
  const highConf = signals.filter((s) => s.confidence >= 75);
  const news = newsGroups.map(toNews);

  const counts = {
    total: signals.length,
    positive: positives.length,
    negative: negatives.length,
    neutral: neutrals.length,
    highConfidence: highConf.length,
    newsWeek: analyzedWeek,
    period: 'week',
  };

  const brief = await buildBrief({ signals, news, counts });

  return {
    metrics: {
      news_analyzed_week: analyzedWeek,
      companies_affected: signals.length,
      high_confidence_signals: highConf.length,
      watchlist_alerts: 0, // watchlist not yet implemented
    },
    brief,
    top_positive: positives.slice(0, 3),
    top_negative: negatives.slice(0, 2),
    latest_news: news.slice(0, 5),
  };
}

/** Deterministic fallback brief (no LLM) — also used if the LLM call fails. */
function fallbackBrief(signals, counts) {
  const positives = signals.filter(isPos);
  const negatives = signals.filter(isNeg);
  const pConf = positives.filter((s) => s.confidence >= 70).length;
  const nConf = negatives.filter((s) => s.confidence >= 70).length;
  let mood = 'Mixed';
  if (pConf > nConf * 1.5) mood = 'Risk-On';
  else if (nConf > pConf * 1.5) mood = 'Risk-Off';

  const topSector = positives[0]?.sector || negatives[0]?.sector || 'the market';
  return {
    mood,
    summary:
      `This week, ${counts.positive} companies show positive signals and ${counts.negative} negative. ` +
      `${topSector} stands out among the strongest movers.`,
    badges: [
      `${mood} market mood`,
      `${counts.newsWeek} news analyzed this week`,
      `${counts.total} companies affected`,
      `${counts.highConfidence} high-confidence signals`,
    ],
    generated_by: 'rules',
  };
}

/**
 * LLM-written brief, cached in Redis for 1 hour (in-memory fallback when Redis
 * is unconfigured). The cache key incorporates a snapshot of the day's data, so
 * a materially different market refreshes the brief even within the hour.
 */
async function buildBrief({ signals, news, counts }) {
  const snapshot = `${counts.total}:${counts.positive}:${counts.negative}:${counts.newsToday}:${signals[0]?.ticker ?? ''}:${signals[0]?.confidence ?? ''}`;
  const cacheKey = `${BRIEF_CACHE_KEY}:${snapshot}`;

  // 1. Redis cache
  const cached = await redis.getJson(cacheKey);
  if (cached) return cached;

  // 2. In-memory fallback (used when Redis is disabled)
  if (
    !redis.isEnabled() &&
    briefMemoryCache &&
    briefMemoryCache.key === snapshot &&
    Date.now() - briefMemoryCache.at < BRIEF_TTL_SECONDS * 1000
  ) {
    return briefMemoryCache.value;
  }

  // 3. Generate
  let brief;
  try {
    const llm = await generateBrief({ signals, news, counts });
    brief = { ...llm, generated_by: 'ai' };
  } catch (err) {
    console.warn(`[market] LLM brief failed, using fallback: ${err.message}`);
    brief = fallbackBrief(signals, counts);
  }

  // 4. Store (1h)
  await redis.setJson(cacheKey, brief, BRIEF_TTL_SECONDS);
  briefMemoryCache = { at: Date.now(), key: snapshot, value: brief };
  return brief;
}

module.exports = {
  listSignals,
  getTickerSignal,
  listNews,
  listNewsPage,
  listSectors,
  getNewsDetail,
  getPrices,
  getOverview,
};
