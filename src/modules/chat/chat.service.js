const r = require('./chat.retrieval');
const { answer } = require('./chat.llm');

/**
 * Flow 1 — GENERAL chat.
 * Vector-searches BOTH the company KB and the news index from the question,
 * then answers with combined context.
 */
async function generalChat({ message, history = [] }) {
  const embedding = await r.embedText(message);
  const [companies, news] = await Promise.all([
    r.searchKB(embedding, 4),
    r.searchNews(embedding, { topK: 5 }),
  ]);

  // Pull analyses for the tickers surfaced by KB + news.
  const tickers = [
    ...new Set([
      ...companies.map((c) => c.ticker),
      ...news.flatMap((n) => n.tickers || []),
    ]),
  ].slice(0, 6);
  const analyses = await r.getAnalysesByTickers(tickers, 8);

  const text = await answer({ question: message, history, companies, news, analyses });
  return {
    answer: text,
    sources: {
      companies: companies.map((c) => c.ticker),
      news: news.map((n) => ({ article_id: n.article_id, title: n.title })),
    },
  };
}

/**
 * Flow 2 — NEWS chat (news is FIXED by articleId).
 * Uses that article + its analyzed companies' KB profiles. The question is only
 * used for phrasing the answer, not for choosing the news.
 */
async function newsChat({ articleId, message, history = [] }) {
  const ctx = await r.getArticleContext(articleId);
  if (!ctx) return null;

  const { article, analysis } = ctx;
  const tickers = [...new Set(analysis.map((a) => a.ticker).filter(Boolean))];

  // KB profiles for the companies this article affects.
  const companies = [];
  for (const t of tickers.slice(0, 4)) {
    const chunks = await r.getCompanyKB(t);
    if (chunks.length) {
      companies.push({
        ticker: t,
        company: analysis.find((a) => a.ticker === t)?.company ?? t,
        text: chunks.map((c) => `${c.topic}: ${c.text}`).join('\n').slice(0, 1200),
      });
    }
  }

  const news = [
    {
      title: article.title,
      published_date: article.published_date,
      source: '',
      content: article.content,
      tickers,
    },
  ];

  const analyses = analysis.map((a) => ({
    ticker: a.ticker,
    company: a.company,
    article_title: article.title,
    sentiment: a.sentiment,
    magnitude: a.magnitude,
    confidence_score: a.confidence_score,
    risk_level: a.risk_level,
    summary: a.summary,
    bull_case: a.bull_case,
    bear_case: a.bear_case,
  }));

  const text = await answer({ question: message, history, companies, news, analyses });
  return {
    answer: text,
    article: { id: article.id, title: article.title },
    sources: { companies: tickers },
  };
}

/**
 * Flow 3 — COMPANY chat (company SELECTED by ticker).
 * Uses that company's KB profile + news related to it by vector search.
 */
async function companyChat({ ticker, message, history = [] }) {
  const tk = ticker.toUpperCase();

  const kbChunks = await r.getCompanyKB(tk);
  if (kbChunks.length === 0) return null;

  const companyName = kbChunks[0]?.company; // may be undefined; KB chunks carry topic/text
  const companies = [
    {
      ticker: tk,
      company: companyName || tk,
      text: kbChunks.map((c) => `${c.topic}: ${c.text}`).join('\n').slice(0, 1500),
    },
  ];

  // News related to this company: vector search filtered to the ticker.
  const embedding = await r.embedText(`${tk} ${message}`);
  let news = await r.searchNews(embedding, { topK: 5, filter: { tickers: { $in: [tk] } } });
  if (news.length === 0) {
    // Fallback: unfiltered vector search (still relevant to the question).
    news = await r.searchNews(embedding, { topK: 4 });
  }

  const analyses = await r.getAnalysesByTickers([tk], 6);

  const text = await answer({ question: message, history, companies, news, analyses });
  return {
    answer: text,
    company: tk,
    sources: { news: news.map((n) => ({ article_id: n.article_id, title: n.title })) },
  };
}

module.exports = { generalChat, newsChat, companyChat };
