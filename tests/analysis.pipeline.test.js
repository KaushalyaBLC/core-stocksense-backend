// End-to-end tests for the multi-agent analysis pipeline.
//
// The real orchestrator, agents, feature engineering, decision trail and
// predictor client all run. Only the outside world is faked: the LLM call,
// embeddings, the Pinecone knowledge base, Supabase reads and writes, the news
// vector index and the HTTP call to the predictor service.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { stubModule } = require('./helpers');

const ANALYSIS = path.join(__dirname, '..', 'src', 'modules', 'analysis');
const BEST_COLS = require('./fixtures/predictor-best-cols.json');
const PRICES = require('./fixtures/price-features-pandas.json');

// Interaction terms the predictor computes itself from the base columns.
const PREDICTOR_DERIVED = new Set([
  'magnitude_x_vol', 'novelty_x_volume', 'impact_x_mom20', 'impact_x_mom5',
  'sentiment_x_mom5', 'confidence_x_volume', 'risk_x_vol',
]);
const PRICE_COLS = new Set(['mom_5d', 'mom_20d', 'vol_20d', 'volume_zscore']);
const BASE_COLS = BEST_COLS.filter((c) => !PREDICTOR_DERIVED.has(c));
const NEWS_COLS = BASE_COLS.filter((c) => !PRICE_COLS.has(c));

// ── Fakes ────────────────────────────────────────────────────────────────────

let scenario;
let llmCalls;
let db;
let vectorUpserts;
let predictorRequests;
let priceQueries;

function agentFor(userContent) {
  if (userContent.includes('<incoming_article>')) return 'novelty';
  if (userContent.includes('four-gate filter')) return 'classify';
  if (userContent.includes('Extract the macroeconomic context')) return 'macro';
  if (userContent.includes('<company_knowledge_base>')) return 'impact';
  if (userContent.includes('<company_impact_analysis>')) return 'risk';
  throw new Error(`Unrecognised LLM prompt: ${userContent.slice(0, 80)}`);
}

function tickerIn(userContent) {
  return /\(([A-Z]{2,6})\)/.exec(userContent)?.[1];
}

async function fakeLLM({ userContent }) {
  const agent = agentFor(userContent);
  const ticker = agent === 'impact' || agent === 'risk' ? tickerIn(userContent) : undefined;
  llmCalls.push(ticker ? `${agent}:${ticker}` : agent);
  const response = scenario[agent];
  const value = typeof response === 'function' ? response(ticker) : response;
  if (value instanceof Error) throw value;
  return structuredClone(value);
}

stubModule(path.join(ANALYSIS, 'utils', 'llmCall'), { callLLMWithRetry: fakeLLM, getAI: () => null });
stubModule(path.join(ANALYSIS, 'utils', 'embed'), { embedText: async () => new Array(8).fill(0.1) });
stubModule(path.join(ANALYSIS, 'utils', 'pinecone'), {
  getPineconeIndex: () => null,
  queryKB: async () => structuredClone(scenario.kbMatches),
});
stubModule(path.join(ANALYSIS, 'analysis.db'), {
  getArticleById: async () => null,
  getAnalysisByArticle: async () => null,
  getRecentAnalyzedTitles: async () => ['CBSL holds policy rates', 'Tea exports rise in March'],
  markArticleProcessed: async (id) => db.processed.push(id),
  saveAnalysisRecords: async (...args) => db.saved.push(args),
});
stubModule(path.join(ANALYSIS, 'utils', 'newsVector'), {
  upsertArticleVector: async (article, companies) => {
    vectorUpserts.push({ id: article.id, tickers: companies.map((c) => c.ticker) });
    return { upserted: true, id: `news-${article.id}` };
  },
});

stubModule(path.join(ANALYSIS, '..', 'prices', 'prices.db'), {
  getPriceHistoryUpTo: async (ticker, asOf, limit) => {
    priceQueries.push({ ticker, asOf, limit });
    const series = scenario.prices[ticker];
    if (series instanceof Error) throw series;
    return (series ?? []).filter((r) => r.date <= asOf).slice(-limit);
  },
});

const realFetch = global.fetch;
global.fetch = async (url, init) => {
  const body = init?.body ? JSON.parse(init.body) : null;
  predictorRequests.push({ url: String(url), body });
  if (scenario.predictor instanceof Error) throw scenario.predictor;
  if (typeof scenario.predictor === 'number') {
    return new Response('predictor error', { status: scenario.predictor });
  }
  const predictions = body.items.map((item) => ({
    ticker: item.ticker,
    direction: item.sentiment_encoded >= 0 ? 'UP' : 'DOWN',
    probability: 0.61,
    confidence: 0.22,
    confidence_band: 'medium',
  }));
  return Response.json({ predictions });
};
test.after(() => {
  global.fetch = realFetch;
});

// Quiet the pipeline's progress logging during tests.
const realLog = console.log;
const realWarn = console.warn;
test.before(() => {
  console.log = () => {};
  console.warn = () => {};
});
test.after(() => {
  console.log = realLog;
  console.warn = realWarn;
});

const { runAnalysis } = require(path.join(ANALYSIS, 'analysis.orchestrator'));

// ── Fixture ──────────────────────────────────────────────────────────────────

const ARTICLE = {
  id: 4242,
  title: 'CBSL cuts policy rates by 50 bps to support credit growth',
  content:
    'The Central Bank of Sri Lanka reduced the Standing Deposit Facility Rate by 50 bps to 8.0%. ' +
    'Banks are expected to pass on lower lending rates, with private credit forecast to grow LKR 400 billion.',
  url: 'https://bizenglish.adaderana.lk/cbsl-cuts-policy-rates/',
  published_date: new Date(Date.now() - 6 * 3600 * 1000).toISOString(),
};

function kbMatch(ticker, company, score, extra = {}) {
  return {
    score,
    metadata: { company, ticker, industry: 'Banks', topic: 'Lending book', text: `${company} profile`, ...extra },
  };
}

function baseScenario() {
  return {
    novelty: { is_novel: true, novelty_score: 0.9, reasoning: 'New rate decision.' },
    classify: {
      affects_cse: true,
      affected_sectors: ['Banks, Finance & Insurance'],
      reasoning: 'Rate cut lowers funding costs for banks.',
      gate_results: { materiality: 'pass' },
    },
    macro: {
      macro_regime: 'Easing',
      market_phase: 'Risk-On',
      confidence: 0.8,
      transmission_channels: ['interest rates', 'credit'],
      tailwinds: ['Lower funding costs', 'Credit growth'],
      headwinds: ['Margin compression'],
    },
    kbMatches: [
      kbMatch('HNB', 'Hatton National Bank', 0.83),
      kbMatch('HNB', 'Hatton National Bank', 0.71), // duplicate chunk, lower score
      kbMatch('COMB', 'Commercial Bank', 0.78),
      kbMatch('EXPO', 'Expolanka', 0.95), // excluded ticker
      kbMatch('JKH', 'John Keells', 0.55), // below 0.7 threshold
    ],
    impact: (ticker) => ({
      sentiment: ticker === 'COMB' ? 'negative' : 'positive',
      magnitude: ticker === 'COMB' ? 'Low' : 'High',
      time_horizon: 'Short-term',
      impact_mechanism: `Rate cut changes ${ticker} net interest margin.`,
      affected_metrics: ['NIM', 'loan growth'],
      summary: `${ticker} summary`,
    }),
    risk: (ticker) => ({
      signal_confidence: ticker === 'HNB' ? 0.8 : 0.5,
      impact_probability: 0.7,
      magnitude_score: ticker === 'HNB' ? 0.9 : 0.3,
      risk_level: ticker === 'HNB' ? 'Medium' : 'High',
      bull_case: 'Credit growth',
      bear_case: 'Margin squeeze',
      key_assumptions: ['Pass-through within a quarter'],
    }),
    // HNB has a long price history, COMB a short one (pandas reference fixture).
    prices: { HNB: PRICES.tickers.LONG, COMB: PRICES.tickers.MID },
    predictor: 'ok',
  };
}

test.beforeEach(() => {
  scenario = baseScenario();
  llmCalls = [];
  db = { saved: [], processed: [] };
  vectorUpserts = [];
  predictorRequests = [];
  priceQueries = [];
});

const stepNames = (trail) => trail.steps.map((s) => s.step);

// ── Tests ────────────────────────────────────────────────────────────────────

test('full pipeline: runs every agent, predicts and persists one signal per matched company', async () => {
  const result = await runAnalysis(ARTICLE);

  // Agents ran in pipeline order; deep impact and risk once per company above 0.7.
  assert.deepEqual(llmCalls.slice(0, 3).sort(), ['classify', 'macro', 'novelty'].sort());
  assert.equal(llmCalls[0], 'novelty');
  assert.equal(llmCalls[1], 'classify');
  assert.deepEqual(llmCalls.filter((c) => c.startsWith('impact')).sort(), ['impact:COMB', 'impact:HNB']);
  assert.deepEqual(llmCalls.filter((c) => c.startsWith('risk')).sort(), ['risk:COMB', 'risk:HNB']);

  // Excluded and low-similarity companies are dropped; duplicates keep the best chunk.
  assert.deepEqual(result.all_retrieved_companies.map((c) => [c.ticker, c.score]), [
    ['HNB', 0.83], ['COMB', 0.78], ['JKH', 0.55],
  ]);
  // Signals are ordered by confidence.
  assert.deepEqual(result.companies.map((c) => c.ticker), ['HNB', 'COMB']);
  assert.equal(result.companies[0].confidence_score, 0.8);
  assert.equal(result.companies[0].risk_level, 'Medium');

  assert.deepEqual(stepNames(result.decision_trail), [
    'novelty_check', 'classification', 'macro_context', 'kb_retrieval',
    'deep_impact_analysis', 'risk_scoring', 'feature_extraction', 'ml_prediction',
  ]);
  assert.equal(result.decision_trail.final_verdict, 'high_confidence_signal');

  // Feature rows carry the LLM outputs through the encodings.
  const hnb = result.ml_features.find((f) => f._ticker === 'HNB');
  assert.equal(hnb.sentiment_encoded, 1);
  assert.equal(hnb.magnitude_encoded, 1.0);
  assert.equal(hnb.risk_level_encoded, 1);
  assert.equal(hnb.market_phase_encoded, 3);
  assert.equal(hnb.has_numeric_data, 1);
  assert.equal(hnb.company_match_count, 3);
  assert.equal(hnb.composite_impact_score, Math.round(0.8 * 0.7 * 0.9 * 1000) / 1000);
  const comb = result.ml_features.find((f) => f._ticker === 'COMB');
  assert.equal(comb.sentiment_encoded, -1);

  // Predictions come back attached to the result.
  assert.equal(predictorRequests.length, 1);
  assert.match(predictorRequests[0].url, /\/predict\/batch$/);
  assert.deepEqual(result.predictions.map((p) => [p.ticker, p.direction]), [['HNB', 'UP'], ['COMB', 'DOWN']]);

  // Persisted exactly once, then marked processed and indexed.
  assert.equal(db.saved.length, 1);
  const [savedArticle, savedClassification, savedCompanies, savedFeatures, savedTrail] = db.saved[0];
  assert.equal(savedArticle.id, ARTICLE.id);
  assert.equal(savedClassification.novelty_score, 0.9);
  assert.match(savedClassification.macro_context, /Regime: Easing/);
  assert.deepEqual(savedCompanies.map((c) => c.ticker), ['HNB', 'COMB']);
  assert.deepEqual(savedCompanies.map((c) => [c.confidence_score, c.risk_level]), [[0.8, 'Medium'], [0.5, 'High']]);
  assert.equal(savedFeatures.length, 2);
  assert.equal(savedTrail.final_verdict, 'high_confidence_signal');
  assert.deepEqual(db.processed, [ARTICLE.id]);
  assert.deepEqual(vectorUpserts, [{ id: ARTICLE.id, tickers: ['HNB', 'COMB'] }]);
});

test('predictor payload matches the columns the trained model expects', async () => {
  await runAnalysis(ARTICLE);
  const { items } = predictorRequests[0].body;
  assert.equal(items.length, 2);

  for (const item of items) {
    const sent = Object.keys(item).filter((k) => k !== 'ticker' && k !== 'article_id').sort();
    assert.deepEqual(sent, [...BASE_COLS].sort(), 'payload columns drifted from best_cols.json');
    for (const col of BASE_COLS) {
      // Price features may be null (not enough history); everything else is a number.
      if (PRICE_COLS.has(col) && item[col] === null) continue;
      assert.equal(typeof item[col], 'number', `${col} should be numeric`);
      assert.ok(Number.isFinite(item[col]), `${col} should be finite`);
    }
    assert.equal(item.article_id, String(ARTICLE.id));
  }
});

test('each company is sent its own price features as of the publish day', async () => {
  const article = { ...ARTICLE, published_date: 'May, 16, 2026' }; // a Saturday
  const result = await runAnalysis(article);
  const { items } = predictorRequests[0].body;
  const byTicker = Object.fromEntries(items.map((i) => [i.ticker, i]));

  assert.deepEqual(priceQueries.map((q) => [q.ticker, q.asOf]).sort(), [['COMB', '2026-05-16'], ['HNB', '2026-05-16']]);

  // Friday's close, values equal to pandas.
  const hnbRef = PRICES.cases.find((c) => c.ticker === 'LONG' && c.published === '2026-05-16');
  for (const col of PRICE_COLS) {
    assert.ok(Math.abs(byTicker.HNB[col] - hnbRef[col]) < 1e-9, `HNB ${col}`);
  }
  // COMB's history is too short for the 60-day volume window: sent as missing, not 0.
  assert.equal(byTicker.COMB.volume_zscore, null);
  assert.notEqual(byTicker.HNB.mom_5d, byTicker.COMB.mom_5d);

  const step = result.decision_trail.steps.find((s) => s.step === 'ml_prediction');
  assert.equal(step.details.price_context.HNB.as_of, '2026-05-15');
});

test('a price lookup failure leaves that company\'s price features empty and still predicts', async () => {
  scenario.prices.COMB = new Error('supabase timeout');
  const result = await runAnalysis(ARTICLE);
  const comb = predictorRequests[0].body.items.find((i) => i.ticker === 'COMB');
  for (const col of PRICE_COLS) assert.equal(comb[col], null, col);
  assert.equal(result.predictions.length, 2);
});

test('feature extraction produces every news-derived model column', async () => {
  // If an agent or the feature engineer renames a field, the predictor client
  // silently sends 0 for it. This catches that drift.
  const result = await runAnalysis(ARTICLE);
  for (const row of result.ml_features) {
    for (const col of NEWS_COLS) {
      assert.ok(col in row, `feature row is missing ${col}`);
      assert.notEqual(row[col], null, `${col} is null for ${row._ticker}`);
    }
  }
});

test('low novelty exits after the first agent and only marks the article processed', async () => {
  scenario.novelty = { is_novel: false, novelty_score: 0.2, reasoning: 'Same story as yesterday.' };
  const result = await runAnalysis(ARTICLE);

  assert.equal(result.skipped, true);
  assert.equal(result.skip_reason, 'low_novelty');
  assert.deepEqual(llmCalls, ['novelty']);
  assert.deepEqual(stepNames(result.decision_trail), ['novelty_check']);
  assert.equal(result.decision_trail.final_verdict, 'rejected_low_novelty');
  assert.equal(db.saved.length, 0);
  assert.deepEqual(db.processed, [ARTICLE.id]);
  assert.equal(predictorRequests.length, 0);
  assert.equal(vectorUpserts.length, 0);
});

test('articles with no CSE impact skip macro, retrieval and company analysis', async () => {
  scenario.classify = { affects_cse: false, affected_sectors: [], reasoning: 'Foreign sports news.' };
  const result = await runAnalysis(ARTICLE);

  assert.deepEqual(llmCalls, ['novelty', 'classify']);
  assert.equal(result.decision_trail.final_verdict, 'rejected_no_cse_impact');
  assert.equal(result.ml_features.length, 1);
  assert.equal(result.ml_features[0]._ticker, null);
  assert.equal(db.saved.length, 1);
  assert.deepEqual(db.saved[0][2], []);
  assert.deepEqual(db.processed, [ARTICLE.id]);
  assert.equal(predictorRequests.length, 0);
  assert.equal(vectorUpserts.length, 0, 'non-CSE news is not indexed');
});

test('no company above the similarity threshold saves macro-level features and still indexes the news', async () => {
  scenario.kbMatches = [kbMatch('JKH', 'John Keells', 0.62), kbMatch('EXPO', 'Expolanka', 0.9)];
  const result = await runAnalysis(ARTICLE);

  assert.ok(!llmCalls.some((c) => c.startsWith('impact') || c.startsWith('risk')));
  assert.equal(result.decision_trail.final_verdict, 'no_company_matches');
  const kbStep = result.decision_trail.steps.find((s) => s.step === 'kb_retrieval');
  assert.equal(kbStep.decision, 'no_matches');
  assert.equal(result.ml_features.length, 1);
  assert.equal(result.ml_features[0].macro_confidence, 0.8);
  assert.equal(predictorRequests.length, 0);
  assert.deepEqual(vectorUpserts, [{ id: ARTICLE.id, tickers: [] }]);
});

for (const [label, failure] of [
  ['unreachable', new TypeError('fetch failed')],
  ['returning 500', 500],
]) {
  test(`a predictor ${label} does not stop the pipeline`, async () => {
    scenario.predictor = failure;
    const result = await runAnalysis(ARTICLE);

    assert.deepEqual(result.predictions, []);
    const predStep = result.decision_trail.steps.find((s) => s.step === 'ml_prediction');
    assert.equal(predStep.decision, 'skipped');
    assert.equal(db.saved.length, 1, 'signals are still saved without predictions');
    assert.deepEqual(db.processed, [ARTICLE.id]);
  });
}

test('an LLM failure mid-pipeline leaves no partial writes', async () => {
  scenario.impact = (ticker) => (ticker === 'COMB' ? new Error('LLM call failed after 3 retries') : baseScenario().impact(ticker));
  await assert.rejects(runAnalysis(ARTICLE), /LLM call failed/);

  assert.equal(db.saved.length, 0);
  assert.equal(db.processed.length, 0, 'article stays unprocessed so it can be retried');
  assert.equal(vectorUpserts.length, 0);
  assert.equal(predictorRequests.length, 0);
});

test('skipPersist and skipNoveltyCheck run the analysis without touching storage', async () => {
  const result = await runAnalysis(ARTICLE, { skipPersist: true, skipNoveltyCheck: true });

  assert.ok(!llmCalls.includes('novelty'));
  assert.equal(result.decision_trail.steps[0].decision, 'skipped');
  assert.equal(result.novelty_score, 1.0);
  assert.equal(result.companies.length, 2);
  assert.equal(db.saved.length, 0);
  assert.equal(db.processed.length, 0);
  assert.equal(vectorUpserts.length, 0);
});
