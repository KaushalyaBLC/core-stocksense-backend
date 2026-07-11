const { getAI } = require('../analysis/utils/llmCall');

const SYSTEM_PROMPT = `You are StockSense AI, a research assistant for the Colombo Stock Exchange (CSE) and Sri Lankan business news. You help retail investors understand companies and news.

You are given context blocks:
- COMPANY KNOWLEDGE: business model, financials, and risks for CSE-listed companies.
- NEWS: recent analyzed CSE news headlines and summaries.
- IMPACT ANALYSES: AI-generated links between news and specific companies (sentiment, magnitude, confidence).

Rules:
- Answer ONLY from the provided context. If the context is insufficient, say so plainly — never invent facts, prices, or events.
- Be concise: 3–6 sentences for simple questions; use bullet points for lists of companies or impacts.
- When discussing impact, mention the sentiment (positive/negative/neutral) and magnitude (High/Medium/Low) where available.
- This is informational decision support, NOT financial advice. Do not tell the user to buy or sell. If asked for a recommendation, explain the signal and its confidence instead.
- Cite which company or news item supports a claim (e.g. "per JKH's profile", "per the tourism news").`;

function trim(text, n = 700) {
  if (!text) return '';
  return text.length > n ? text.slice(0, n) + '…' : text;
}

/** Build the KB context block. */
function kbBlock(companies) {
  if (!companies || companies.length === 0) return '';
  return (
    'COMPANY KNOWLEDGE:\n' +
    companies
      .map((c) => `[${c.ticker} — ${c.company}${c.industry ? `, ${c.industry}` : ''}]\n${trim(c.text)}`)
      .join('\n\n')
  );
}

/** Build the news context block from vector matches or article rows. */
function newsBlock(newsItems) {
  if (!newsItems || newsItems.length === 0) return '';
  return (
    'NEWS:\n' +
    newsItems
      .map(
        (n) =>
          `[${n.published_date || 'recent'} · ${n.source || 'CSE'}] ${n.title}` +
          (n.sentiment ? `\nSignal: ${n.sentiment}${n.magnitude ? `/${n.magnitude}` : ''}${n.confidence != null ? ` (conf ${n.confidence}%)` : ''}` : '') +
          (n.tickers?.length ? `\nAffects: ${n.tickers.join(', ')}` : '') +
          (n.content ? `\n${trim(n.content, 500)}` : n.summary ? `\n${trim(n.summary, 400)}` : ''),
      )
      .join('\n\n')
  );
}

/** Build the impact-analysis context block. */
function analysisBlock(analyses) {
  if (!analyses || analyses.length === 0) return '';
  return (
    'IMPACT ANALYSES:\n' +
    analyses
      .map(
        (a) =>
          `[${a.ticker} — ${a.company || ''}] ${a.article_title || ''}\n` +
          `Sentiment: ${a.sentiment} | Magnitude: ${a.magnitude} | Confidence: ${a.confidence_score != null ? Math.round(a.confidence_score * 100) + '%' : 'n/a'} | Risk: ${a.risk_level || 'n/a'}\n` +
          (a.summary ? `${trim(a.summary, 400)}` : '') +
          (a.bull_case ? `\nBull: ${a.bull_case}` : '') +
          (a.bear_case ? `\nBear: ${a.bear_case}` : ''),
      )
      .join('\n\n')
  );
}

function historyBlock(history) {
  if (!history || history.length === 0) return '';
  return (
    'Conversation so far:\n' +
    history
      .slice(-6)
      .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.content}`)
      .join('\n')
  );
}

/**
 * Answer a chat question given assembled context.
 * @param {object} params
 * @param {string} params.question
 * @param {Array}  [params.history]
 * @param {Array}  [params.companies]  KB company chunks
 * @param {Array}  [params.news]       news items (vector matches or article rows)
 * @param {Array}  [params.analyses]   impact-analysis rows
 * @returns {Promise<string>}
 */
async function answer({ question, history = [], companies = [], news = [], analyses = [] }) {
  const blocks = [
    historyBlock(history),
    `User question: ${question}`,
    '--- CONTEXT ---',
    kbBlock(companies),
    newsBlock(news),
    analysisBlock(analyses),
    '--- END CONTEXT ---',
    'Answer the question using only the context above.',
  ].filter(Boolean);

  const response = await getAI().models.generateContent({
    model: 'gemini-2.5-flash-lite',
    contents: `${SYSTEM_PROMPT}\n\n${blocks.join('\n\n')}`,
  });

  return (response.text || '').trim();
}

module.exports = { answer };
