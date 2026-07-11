const { callLLMWithRetry } = require('../analysis/utils/llmCall');

const SYSTEM_PROMPT = `<role>
You are a Sri Lankan equity market analyst writing a short weekly brief for retail investors who follow the Colombo Stock Exchange (CSE). You write in plain, calm, professional English — no hype, no jargon, no price targets, no guarantees.
</role>

<task>
Given this week's AI-generated stock signals and recently analyzed news for CSE-listed companies, produce a concise market brief for the week: an overall market mood, a 1–2 sentence summary, and a few short badge labels. Frame observations over the past week, not a single day.
</task>

<inputs_explained>
- Each signal has: ticker, company, sector, direction (positive / negative / neutral), confidence (0–100), risk.
- "confidence" is the model's reliability score for that signal, not a probability of profit.
- News items are recent headlines already analysed for CSE impact.
</inputs_explained>

<mood_guidance>
Choose ONE mood:
- "Risk-On"  — positive, higher-confidence signals clearly dominate.
- "Risk-Off" — negative, higher-confidence signals clearly dominate.
- "Mixed"    — no clear dominance, or signals are low-confidence/conflicting.
Default to "Mixed" unless one side is clearly stronger. Weight higher-confidence signals more.
</mood_guidance>

<summary_rules>
- 1–2 sentences, max ~40 words total.
- Mention the dominant direction, any standout sector or named company, and the general confidence level.
- Be specific to the data given. Do NOT invent numbers, prices, or events not present in the input.
- No financial advice, no "buy/sell" instructions, no predictions of exact moves.
</summary_rules>

<output_format>
Respond with a single JSON object. No markdown, no preamble.
{
  "mood": "Risk-On" | "Risk-Off" | "Mixed",
  "summary": string,
  "badges": string[]   // 3–4 very short labels, e.g. "Banking under pressure", "Tourism positive", "Low conviction overall"
}
</output_format>`;

/**
 * Generate an LLM market brief from the day's signals + news.
 * @param {{ signals: Array, news: Array, counts: object }} ctx
 * @returns {Promise<{ mood: string, summary: string, badges: string[] }>}
 */
async function generateBrief({ signals, news, counts }) {
  const signalLines = signals
    .slice(0, 25)
    .map(
      (s) =>
        `${s.ticker} (${s.company}, ${s.sector}): ${s.signal}, confidence ${s.confidence}%, ${s.risk} risk`,
    )
    .join('\n');

  const newsLines = news
    .slice(0, 8)
    .map((n) => `- [${n.signal}] ${n.title}${n.summary ? ` — ${n.summary.slice(0, 140)}` : ''}`)
    .join('\n');

  const userContent = `<week_counts>
Companies with signals: ${counts.total}
Positive: ${counts.positive} | Negative: ${counts.negative} | Neutral: ${counts.neutral}
High-confidence (>=75): ${counts.highConfidence}
News analyzed this week: ${counts.newsWeek}
</week_counts>

<signals>
${signalLines || 'No signals available.'}
</signals>

<recent_news>
${newsLines || 'No recent news.'}
</recent_news>

Write this week's CSE market brief as JSON.`;

  const parsed = await callLLMWithRetry({ systemPrompt: SYSTEM_PROMPT, userContent });

  return {
    mood: parsed.mood || 'Mixed',
    summary: parsed.summary || '',
    badges: Array.isArray(parsed.badges) ? parsed.badges.slice(0, 4) : [],
  };
}

module.exports = { generateBrief };
