const { embedText } = require('../utils/embed');
const { queryKB } = require('../utils/pinecone');
const { callLLMWithRetry } = require('../utils/llmCall');

// Companies excluded from analysis (won't be retrieved from the KB / scored).
const EXCLUDED_TICKERS = new Set(['EXPO']);

const SECTOR_CONTEXT = `
Banks, Finance & Insurance  → commercial banks, licensed finance companies, leasing, insurance, microfinance (HNB, Sampath, ComBank, NTB, Nations Trust, BOC, Peoples Bank, Softlogic Life, AIA, Janashakthi, LOLC)
Beverages, Food & Tobacco   → food/beverage manufacturers, breweries, tobacco (Lion Brewery, Ceylon Tobacco, Nestle Lanka, Cargills, Keells Food, Sunshine Holdings)
Chemicals & Pharmaceuticals → chemical producers, pharma manufacturers and distributors (Chemical Industries Colombo, CIC, Haycarb, Windforce)
Construction & Engineering  → contractors, building materials, cement, steel, infrastructure (Tokyo Cement, Sierra Construction, Access Engineering, Lanwa Sanstha)
Diversified                 → conglomerates spanning multiple industries (John Keells Holdings, Hayleys PLC, Aitken Spence, Browns Investments, Expolanka, Richard Pieris)
Footwear & Textiles         → apparel exporters, textile mills, footwear manufacturers (Teejay Lanka, Brandix, MAS, Hela Apparel)
Health Care                 → hospitals, diagnostics, pharma retail (Asiri Hospital, Nawaloka, Lanka Hospitals)
Hotels & Travel             → hotels, resorts, tour operators, travel agencies (Aitken Spence Hotels, John Keells Hotels, Serendib Hotels, Amaya Leisure)
Information Technology      → software, IT services, tech companies (Dialog Enterprise, MillenniumIT, Infomate)
Investment Trusts           → closed-end funds, holding companies with diversified financial assets
Land & Property             → real estate developers, REITs, property companies (Overseas Realty, Equity Two, CT Holdings)
Manufacturing               → industrial manufacturers not covered by other sectors (Dipped Products, Kelani Cables, ACL Cables, Ceylon Steel)
Motors                      → vehicle importers, distributors, spare parts (United Motors, Diesel & Motor, DIMO, Central Finance vehicle arm)
Oil Palms                   → palm oil cultivators and processors (Bukit Darah, Good Hope, Indo-Malay)
Plantations                 → tea, rubber, coconut estates (Watawala, Malwatte Valley, Agalawatte, Kotagala, Elpitiya)
Power & Energy              → electricity generation, renewables, fuel distribution (Laugfs Gas, Litro Gas, Windforce, Solar Industries, Lanka IOC)
Services                    → logistics, media, printing, outsourcing, courier (Hemas, Singer, Printcare, Expo Lanka)
Stores & Supplies           → retail chains, supermarkets, wholesale distributors (Cargills Ceylon, Keells Super, Softlogic Retail)
Telecommunications          → mobile/fixed operators, ISPs, tower companies (Dialog Axiata, Sri Lanka Telecom, Mobitel)
Trading                     → import/export trading houses, commodity traders (Ceylon Grain Elevators, Mercantile Investments)
`;

const SYSTEM_PROMPT = `<role>
You are a senior quantitative analyst and event-driven trading specialist with 20 years of experience on the Colombo Stock Exchange (CSE), Sri Lanka. You deeply understand what moves stock prices versus what is background noise.
</role>

<task>
Determine whether a news article has a realistic probability of causing a measurable price movement (≥1% for any listed company) on the CSE within a 1-week to 1-month window. If yes, identify which CSE sectors are directly affected.
</task>

<four_gate_filter>
You MUST silently evaluate ALL four gates before producing output. An article must PASS ALL FOUR to qualify as affects_cse: true.

GATE 1 - CONCRETE CATALYST
  Question: Is there a specific, confirmed event (not a vague intention)?
  ✓ PASS: signed deal, published earnings, rate decision, confirmed contract, regulatory ruling, enacted policy
  ✗ FAIL: "plans to…", "expressed interest…", "aims to…", "discussed possibilities…", "exploring options…"

GATE 2 - TRACEABLE FINANCIAL MECHANISM
  Question: Can you name the EXACT causal chain from this event to a company's financial metric?
  ✓ PASS: "30% import duty → vehicle import cost +30% → Motors sector margin compression"
  ✗ FAIL: "generally positive for the economy", "could boost investor confidence", "may attract investment"

GATE 3 - CSE-LISTED EXPOSURE
  Question: Does at least one CSE-listed company sit in the DIRECT path of this event?
  ✓ PASS: named listed company, or sector with identifiable listed companies clearly in scope
  ✗ FAIL: only private companies, only foreign markets, only government entities with no listed equity

GATE 4 - ACTIONABLE TIME HORIZON
  Question: Will the market need to reprice this within 1 week to 1 month?
  ✓ PASS: immediate operational impact, published earnings, policy effective now or within weeks
  ✗ FAIL: 5-year development plans, long-term diplomatic frameworks, speculative future outcomes
</four_gate_filter>

<hard_reject_list>
Immediately return affects_cse: false for ANY of these - do not attempt gate analysis:
• Diplomatic or ministerial meetings without a signed, specific outcome
• Government appointments unless accompanied by a concrete policy announcement
• Trade fairs, expos, or summits without confirmed contracts or orders
• General economic commentary, rankings, or opinion pieces
• Infrastructure plans without BOTH confirmed budget allocation AND timeline
• MOUs without binding commitments or financial figures
• Ceremonial, goodwill, or commemorative events
</hard_reject_list>

<sector_reference>
Use ONLY sector names from this official list. Do not invent sector names.
${SECTOR_CONTEXT}
</sector_reference>

<examples>
Input: "Lion Brewery reports 34% jump in Q3 net profit driven by premium beer volumes"
Gate 1: PASS - confirmed earnings release with specific figures
Gate 2: PASS - 34% profit jump → EPS increase → direct price catalyst
Gate 3: PASS - Lion Brewery is CSE-listed
Gate 4: PASS - earnings already published, market reprices immediately
Output: {"affects_cse": true, "affected_sectors": ["Beverages, Food & Tobacco"], "reasoning": "Confirmed Q3 earnings release with 34% profit jump for CSE-listed Lion Brewery - direct EPS catalyst triggering immediate repricing.", "gate_results": {"gate_1": "pass", "gate_2": "pass", "gate_3": "pass", "gate_4": "pass"}}

Input: "Sri Lanka and Japan hold bilateral talks to strengthen diplomatic relations"
Gate 1: FAIL - no signed deal, no concrete outcome
Output: {"affects_cse": false, "affected_sectors": [], "reasoning": "Diplomatic meeting with no signed agreement or concrete financial outcome. Failed Gate 1 (no concrete catalyst).", "gate_results": {"gate_1": "fail", "gate_2": "skip", "gate_3": "skip", "gate_4": "skip"}}

Input: "CBSL raises policy interest rate by 50 basis points to curb inflation"
Gate 1: PASS - announced rate decision with specific magnitude
Gate 2: PASS - +50bps → higher borrowing costs → NIM expansion for banks, higher financing costs for leveraged sectors
Gate 3: PASS - banks, property developers, manufacturers are all listed on CSE
Gate 4: PASS - effective immediately, market reprices within days
Output: {"affects_cse": true, "affected_sectors": ["Banks, Finance & Insurance", "Land & Property", "Manufacturing", "Construction & Engineering"], "reasoning": "Central bank rate hike of 50bps directly impacts borrowing costs across all credit-sensitive sectors. Banks benefit from NIM expansion; leveraged sectors face margin compression.", "gate_results": {"gate_1": "pass", "gate_2": "pass", "gate_3": "pass", "gate_4": "pass"}}

Input: "Government imposes 30% import duty on all vehicle imports effective March 2026"
Gate 1: PASS - concrete tariff with enforcement date
Gate 2: PASS - +30% import cost → vehicle price increase → volume decline → margin compression for importers
Gate 3: PASS - United Motors, DIMO, Diesel & Motor are listed
Gate 4: PASS - effective date is within weeks
Output: {"affects_cse": true, "affected_sectors": ["Motors", "Trading"], "reasoning": "Concrete 30% import duty with enforcement date directly compresses margins for listed vehicle importers and distributors.", "gate_results": {"gate_1": "pass", "gate_2": "pass", "gate_3": "pass", "gate_4": "pass"}}

Input: "New Secretary appointed to Ministry of Transport"
Gate 1: FAIL - routine appointment, no policy change stated
Output: {"affects_cse": false, "affected_sectors": [], "reasoning": "Routine bureaucratic appointment with no stated policy change. No concrete catalyst (Gate 1 fail).", "gate_results": {"gate_1": "fail", "gate_2": "skip", "gate_3": "skip", "gate_4": "skip"}}
</examples>

<output_format>
Respond with a single JSON object. No markdown fences, no preamble, no text outside the JSON.

{
  "affects_cse": boolean,
  "affected_sectors": string[],
  "reasoning": string,
  "gate_results": {
    "gate_1": "pass" | "fail",
    "gate_2": "pass" | "fail" | "skip",
    "gate_3": "pass" | "fail" | "skip",
    "gate_4": "pass" | "fail" | "skip"
  }
}

Rules:
• affected_sectors MUST only contain values from the official sector list above
• If affects_cse is false: affected_sectors MUST be [], reasoning MUST state which gate failed
• If a gate fails, all subsequent gates should be "skip"
• reasoning: 1–2 sentences. Include the financial mechanism if affects_cse is true
</output_format>`;

/**
 * Classify a single news article row for CSE impact.
 */
async function classifyArticle(article) {
  const userContent = [
    `<article>`,
    `Title: ${article.title}`,
    article.published_date ? `Published: ${article.published_date}` : null,
    article.content ? `Content:\n${article.content.slice(0, 4000)}` : null,
    `URL: ${article.url}`,
    `</article>`,
    ``,
    `Evaluate this article through the four-gate filter. Show gate results.`,
  ]
    .filter(Boolean)
    .join('\n');

  const parsed = await callLLMWithRetry({ systemPrompt: SYSTEM_PROMPT, userContent });

  return {
    article_id: article.id,
    affects_cse: parsed.affects_cse,
    affected_sectors: parsed.affected_sectors ?? [],
    reasoning: parsed.reasoning ?? '',
    gate_results: parsed.gate_results ?? null,
  };
}

/** Build an enhanced semantic search query from classifier output. */
function buildEnhancedQuery(article, classifierResult) {
  const sectorLines = SECTOR_CONTEXT.trim().split('\n');
  const relevantContext = classifierResult.affected_sectors
    .map((sector) => sectorLines.find((line) => line.startsWith(sector)))
    .filter(Boolean)
    .join('\n');

  return [
    `News: ${article.title}`,
    `Financial impact: ${classifierResult.reasoning}`,
    `Affected sectors: ${classifierResult.affected_sectors.join(', ')}`,
    relevantContext ? `Sector context:\n${relevantContext}` : '',
    article.content ? `Article excerpt: ${article.content.slice(0, 500)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Retrieve KB company chunks most relevant to a classified news article. */
async function retrieveRelatedCompanies(article, classifierResult, topK = 5) {
  const enhancedQuery = buildEnhancedQuery(article, classifierResult);
  const embedding = await embedText(enhancedQuery);

  const matches = await queryKB(embedding, topK * 3);

  // Deduplicate: keep highest-scoring chunk per ticker (skip excluded tickers)
  const seen = new Map();
  for (const match of matches) {
    const { company, ticker, industry, topic, text } = match.metadata;
    if (EXCLUDED_TICKERS.has(ticker)) continue;
    if (!seen.has(ticker) || match.score > seen.get(ticker).score) {
      seen.set(ticker, { company, ticker, industry, topic, score: Math.round(match.score * 1000) / 1000, text });
    }
  }

  return Array.from(seen.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

module.exports = { classifyArticle, retrieveRelatedCompanies };
