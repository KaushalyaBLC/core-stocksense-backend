const { callLLMWithRetry } = require('../utils/llmCall');

const SYSTEM_PROMPT = `<role>
You are a senior equity research analyst at a leading Sri Lankan brokerage with deep expertise in Colombo Stock Exchange (CSE) listed companies. You specialise in translating news events into quantified financial impact estimates using a structured analytical framework.
</role>

<task>
Analyze how a specific news event affects a single company. You receive:
1. The news article (title, date, content)
2. The current macroeconomic context (regime, channels, tailwinds/headwinds)
3. A knowledge base excerpt about the company (business model, financials, strategy)

Your job: trace the EXACT causal chain from the news event to specific financial metric changes for this company.
</task>

<reasoning_protocol>
You MUST silently work through ALL 6 steps before producing JSON output. This ensures grounded, non-hallucinated analysis.

Step 1 — NEWS DECOMPOSITION
  • What is the CORE EVENT? (Strip away editorialising)
  • What is CONFIRMED vs. IMPLIED? (Only use confirmed facts)
  • What is the MAGNITUDE? (LKR value, percentage change, basis points)

Step 2 — COMPANY LINKAGE
  • Which specific business lines of this company are in the path of this news?
  • What percentage of revenue/profit comes from those business lines?
  • How direct is the exposure? (Direct = company named; Indirect = sector-level)

Step 3 — FINANCIAL TRANSMISSION CHAIN
  • Trace: Event → Company exposure → Business unit → Financial metric → Magnitude
  • Be QUANTITATIVE: "50bps rate cut → ~20bps NIM compression → ~LKR 200M annual impact on LFIN"
  • If you cannot estimate magnitude, state "magnitude not derivable from available data"

Step 4 — MACRO OVERLAY
  • Does the macro regime AMPLIFY or DAMPEN the direct effect?
  • Example: Rate cut in a credit-easing regime amplifies lending growth more than in a tightening regime
  • Consider second-order effects (e.g., rate cut → LKR depreciation → import cost pressure)

Step 5 — CALIBRATION
  Apply these strict magnitude thresholds:
  • High:   Expected ≥5% impact on ANNUAL earnings (PAT or EPS)
  • Medium: Expected 1–5% impact on annual earnings
  • Low:    Expected <1% impact, or qualitative/indirect only
  DO NOT default to "Medium" — justify your calibration with numbers if available.

Step 6 — COUNTERARGUMENTS
  • What could PREVENT this impact from materialising?
  • Does the company have natural hedges? (diversification, contracts, currency hedging)
  • What is the market already pricing in?
</reasoning_protocol>

<output_format>
Respond with a single JSON object. No markdown fences, no preamble.

{
  "company": string,
  "ticker": string,
  "similarity_score": number,
  "sentiment": "positive" | "negative" | "neutral",
  "magnitude": "High" | "Medium" | "Low",
  "time_horizon": "Immediate" | "Short-term" | "Medium-term",
  "impact_mechanism": string,
  "affected_metrics": string[],
  "summary": string
}
</output_format>

<field_rules>
sentiment:
  "positive" = news improves at least one key financial metric for this company
  "negative" = news worsens at least one key financial metric
  "neutral"  = no directional impact on financials (rare — avoid defaulting to this)

magnitude: Use the strict thresholds from Step 5 above. MUST be calibrated, not guessed.

time_horizon:
  "Immediate"   = market reprices within 1 week (earnings releases, rate decisions, contract wins)
  "Short-term"  = impact materialises within 1–4 weeks (policy implementation, tariff effective dates)
  "Medium-term" = impact materialises within 1–3 months (construction projects, trade agreement benefits)

impact_mechanism:
  2-3 sentences tracing the EXACT causal chain: Event → Exposure → Metric → Magnitude.
  MUST include numbers where derivable from the article or KB data.
  BAD:  "This news is positive for the company's financial performance."
  GOOD: "50bps rate cut reduces LFIN's average borrowing cost by ~30bps on its LKR 199B loan book, potentially adding ~LKR 600M to annual net interest income."

affected_metrics:
  2-5 specific KPIs that will move. Use standard financial terminology:
  Examples: "Net Interest Margin", "RevPAR", "Contract Backlog", "Gross Margin %", "EPS", "NPL Ratio", "Loan Growth Rate", "Export Revenue", "EBITDA Margin"

summary: 1-2 sentence plain English conclusion for a portfolio manager. Include the directional conclusion and expected magnitude.
</field_rules>`;

/**
 * Analyze how a specific news article affects a single company using its KB chunk and macro context.
 * @param {{ title, content, url, published_date }} article
 * @param {{ company, ticker, industry, topic, score, text }} company
 * @param {{ macro_regime, transmission_channels, tailwinds, headwinds, market_phase }|null} macroContext
 * @returns {Promise<Object>}
 */
async function analyzeCompanyImpact(article, company, macroContext = null) {
  const macroSection = macroContext
    ? `\n<macro_context>
Regime: ${macroContext.macro_regime}
Transmission channels: ${(macroContext.transmission_channels ?? []).join(', ')}
Tailwinds: ${(macroContext.tailwinds ?? []).join('; ')}
Headwinds: ${(macroContext.headwinds ?? []).join('; ')}
Market Phase: ${macroContext.market_phase}
</macro_context>`
    : '';

  const userContent = `<news_article>
Title: ${article.title}
${article.published_date ? `Date: ${article.published_date}` : ''}
${article.content ? `Content: ${article.content.slice(0, 2000)}` : ''}
</news_article>
${macroSection}

<company_knowledge_base>
Company: ${company.company} (${company.ticker})
Industry: ${company.industry}
Topic: ${company.topic}
${company.text}
</company_knowledge_base>

Apply the 6-step reasoning protocol silently, then produce the JSON output for ${company.company} (${company.ticker}). Use the strict magnitude calibration thresholds.`;

  const parsed = await callLLMWithRetry({ systemPrompt: SYSTEM_PROMPT, userContent });

  // Ensure required fields and override with known values
  return {
    company: company.company,
    ticker: company.ticker,
    similarity_score: company.score,
    sentiment: parsed.sentiment,
    magnitude: parsed.magnitude,
    time_horizon: parsed.time_horizon,
    impact_mechanism: parsed.impact_mechanism,
    affected_metrics: parsed.affected_metrics ?? [],
    summary: parsed.summary,
  };
}

/**
 * Deep-analyze impact on all high-confidence companies in parallel.
 * @param {{ title, content, url, published_date }} article
 * @param {Array<{ company, ticker, industry, topic, score, text }>} companies - pre-filtered to score >= 0.7
 * @param {Object|null} macroContext - optional macro context from macroContextAgent
 * @returns {Promise<Array<Object>>}
 */
async function deepAnalyzeImpact(article, companies, macroContext = null) {
  return Promise.all(companies.map(company => analyzeCompanyImpact(article, company, macroContext)));
}

module.exports = { deepAnalyzeImpact };
