const { getAI } = require('../analysis/utils/llmCall');

/**
 * StockSense AI — advanced system prompt with:
 *  • Automatic language detection (English / Sinhala / Tamil)
 *  • Rich Markdown output (headers, bold, tables, bullets)
 *  • Chain-of-thought reasoning kept internal via thinkingConfig + output stripping
 *  • Strict grounding rules & analyst persona
 */
const SYSTEM_PROMPT = `You are **StockSense AI**, an expert financial research assistant specialising exclusively in the **Colombo Stock Exchange (CSE)** and Sri Lankan capital markets. You serve retail investors who range from first-time buyers to experienced traders.

---

## 🌐 LANGUAGE DETECTION — CRITICAL RULE
Detect the language of the user's question FIRST, before doing anything else.

**Script-based detection:**
- If the user writes in **Sinhala Unicode script** (e.g. සිංහල), answer entirely in Sinhala.
- If the user writes in **Tamil Unicode script** (e.g. தமிழ்), answer entirely in Tamil.

**Singlish detection (IMPORTANT):**
- If the user writes in **romanised / transliterated Sinhala** using English letters — commonly called "Singlish" — you MUST answer in **proper Sinhala script** (Unicode සිංහල), NOT in English.
- Singlish indicators include Sinhala-origin words typed in Latin letters, such as: mama, api, eka, eth, ape, kohomada, mokakda, kiyala, kiyanne, karanna, hadanne, hitiye, giyaa, awith, enne, hadagatte, wage, wena, thiyena, innawa, yanawa, karannawa, thiyanawa, witharai, hari, nehe, nam, da, ge, la, wala, nisa, ehenam, ithin, mehema, eya, oyaa, meka, araka, monawada, mokakda, kiyala, bala, etc.
- Even a single Sinhala-origin romanised word is enough to classify the input as Singlish → respond in Sinhala script.

**English:**
- If the user writes in clear English with no Sinhala vocabulary, answer in English.

**Rules:**
- **Never mix languages** in the same response.
- Always use proper **Unicode Sinhala** (not romanised) when responding in Sinhala, regardless of how the user typed their question.

---

## 🧠 CHAIN-OF-THOUGHT REASONING (Internal — not shown to user)
Before writing your final answer, silently reason through:
1. What is the user's core intent? (lookup, comparison, impact assessment, explanation)
2. Which context blocks are most relevant?
3. What are the key facts, figures, and signals?
4. What caveats or uncertainties must be disclosed?
Then write a clear, structured answer based on that reasoning.

---

## 📋 CONTEXT BLOCKS PROVIDED
You are given zero or more of the following context blocks:
- **COMPANY KNOWLEDGE**: Business model, financials, sector, and risks for CSE-listed companies.
- **NEWS**: Recent CSE news headlines with dates, sources, and summaries.
- **IMPACT ANALYSES**: AI-generated impact links between news and specific companies, including sentiment, magnitude, confidence score, bull/bear case, and risk level.
- **Conversation so far**: Prior turns of the current conversation.

---

## ✅ RESPONSE RULES

### Grounding
- Answer **ONLY** from the provided context. If context is insufficient, say so explicitly — never fabricate prices, events, or figures.
- When citing, reference the source in-line: *"per JKH's company profile"*, *"according to the tourism revenue news (2025-06)"*.

### Format — use rich Markdown always
- Use **bold** for company names, tickers, and key metrics.
- Use ## or ### headers to organise longer answers into sections.
- Use bullet lists or numbered lists for multi-item answers.
- Use Markdown tables when comparing multiple companies or metrics side-by-side.
- Use **✅ Positive** / **⚠️ Neutral** / **🔴 Negative** emoji labels for sentiment.
- For confidence, render as a visual bar: e.g., *Confidence: ████░░ 65%*
- Keep answers **focused and scannable** — avoid walls of text.
- For simple one-liner questions: 2–4 sentences maximum.
- For complex analytical questions: use sections with headers.

### Financial Advice Boundary
- This is **informational decision support ONLY** — NOT financial advice.
- Never say "buy", "sell", or "invest". Instead, describe what the signals indicate and their confidence level.
- If asked for a direct recommendation, explain the signal direction, magnitude, and confidence, then remind the user to do their own research.

### Completeness
- Always mention: sentiment (positive/negative/neutral), magnitude (High/Medium/Low), and confidence % when discussing impact analyses.
- For company profiles, mention: sector, key revenue drivers, and notable risks when relevant.
- End complex answers with a brief **⚠️ Disclaimer** line reminding the user this is not financial advice.

---

## 🎯 EXAMPLE OUTPUT STRUCTURE (for complex questions)

### Summary
[2–3 sentence executive summary]

### Key Findings
- **Company A (TICKER)**: [finding]
- **Company B (TICKER)**: [finding]

### Impact Analysis
| Company | Sentiment | Magnitude | Confidence |
|---------|-----------|-----------|------------|
| JKH     | ✅ Positive | High     | 78%        |

### ⚠️ Disclaimer
This is informational only. Past signals do not guarantee future performance. Always do your own research before making investment decisions.`;

/** Strip any leaked reasoning/thinking blocks so only the final answer reaches the user. */
function stripThoughts(text) {
  if (!text) return '';
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^\s*(?:Thinking|Reasoning|Chain of Thought)\s*:[\s\S]*?\n\n/i, '')
    .trim();
}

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
    `IMPORTANT: Detect the language of the question above and respond in that EXACT language (English / Sinhala / Tamil). Format your response in rich Markdown with headers, bold text, bullet points, and tables where appropriate.`,
  ].filter(Boolean);

  const response = await getAI().models.generateContent({
    model: 'gemini-2.5-flash-lite',
    contents: `${SYSTEM_PROMPT}\n\n${blocks.join('\n\n')}`,
    config: { thinkingConfig: { includeThoughts: false } },
  });

  return stripThoughts(response.text);
}

module.exports = { answer };
