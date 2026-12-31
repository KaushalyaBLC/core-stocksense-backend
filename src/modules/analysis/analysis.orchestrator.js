const { classifyArticle, retrieveRelatedCompanies } = require('./agents/newsClassifierAgent');
const { deepAnalyzeImpact } = require('./agents/deepImpactAgent');
const { scoreNovelty } = require('./agents/noveltyAgent');
const { extractMacroContext } = require('./agents/macroContextAgent');
const { scoreAllRisks } = require('./agents/riskScoringAgent');
const { extractAllFeatures } = require('./agents/featureEngineerAgent');
const { saveAnalysisRecords, markArticleProcessed } = require('./analysis.db');
const { DecisionTrail, timed } = require('./utils/decisionTrail');
const { predictBatch } = require('./utils/predictorClient');
const { getPriceContexts } = require('./utils/priceContext');
const { upsertArticleVector } = require('./utils/newsVector');

const SIMILARITY_THRESHOLD = 0.7;

const log = (...args) => console.log(`[analysis] ${new Date().toISOString()} -`, ...args);

/**
 * Full agentic pipeline for a single article.
 *
 *   [1] Novelty Check  - skip duplicates early
 *   [2] Classification - affects CSE? which sectors? (EXIT early if not)
 *   [3] Macro + KB Retrieval (parallel)
 *   [4] Deep Impact    - per-company CoT analysis, macro-enriched
 *   [5] Risk Scoring   - confidence, probability, risk level per company
 *   [6] Feature Extract - deterministic ML-ready numeric features
 *   [7] ML Prediction  - non-fatal external predictor call
 *   [8] Persist + mark processed
 *
 * @param {{ id, title, content, url, published_date }} article
 * @param {{ skipNoveltyCheck?: boolean, skipPersist?: boolean }} options
 */
async function runAnalysis(article, options = {}) {
  const { skipNoveltyCheck = false, skipPersist = false } = options;
  const trail = new DecisionTrail(article.id, article.title);
  log(`Starting analysis for article #${article.id}: "${article.title}"`);

  // ── STEP 1: Novelty check ──────────────────────────────────────────────────
  let novelty = { is_novel: true, novelty_score: 1.0, reasoning: 'Novelty check skipped.' };
  if (!skipNoveltyCheck) {
    const { result: noveltyResult, elapsedMs } = await timed(() => scoreNovelty(article));
    novelty = noveltyResult;
    log(`Novelty: score=${novelty.novelty_score} novel=${novelty.is_novel} (${elapsedMs}ms)`);

    trail.addStep(
      'novelty_check',
      novelty.is_novel ? 'proceed' : 'reject',
      novelty.reasoning,
      { novelty_score: novelty.novelty_score, threshold: 0.5, passed: novelty.is_novel },
      elapsedMs
    );

    if (!novelty.is_novel) {
      log('Rejected: low novelty - exiting early');
      const finalTrail = trail.finalize('rejected_low_novelty');
      if (!skipPersist) await markArticleProcessed(article.id);
      return {
        article_id: article.id,
        article_title: article.title,
        skipped: true,
        skip_reason: 'low_novelty',
        novelty_score: novelty.novelty_score,
        novelty_reasoning: novelty.reasoning,
        decision_trail: finalTrail,
        ml_features: null,
      };
    }
  } else {
    trail.addStep('novelty_check', 'skipped', 'Novelty check was skipped by caller.', { skipped: true }, 0);
  }

  // ── STEP 2: Classification ─────────────────────────────────────────────────
  const { result: classification, elapsedMs: classifyMs } = await timed(() => classifyArticle(article));
  log(
    `Classification: affects_cse=${classification.affects_cse} sectors=[${(classification.affected_sectors ?? []).join(', ')}] (${classifyMs}ms)`
  );

  trail.addStep(
    'classification',
    classification.affects_cse ? 'affects_cse' : 'no_cse_impact',
    classification.reasoning,
    {
      affects_cse: classification.affects_cse,
      affected_sectors: classification.affected_sectors,
      sector_count: (classification.affected_sectors ?? []).length,
      gate_results: classification.gate_results ?? null,
    },
    classifyMs
  );

  // ── EARLY EXIT: no CSE impact ──────────────────────────────────────────────
  if (!classification.affects_cse) {
    log('No CSE impact - skipping macro/KB/impact, extracting article-level features only');
    const enrichedClassification = {
      ...classification,
      classification_reasoning: classification.reasoning,
      novelty_score: novelty.novelty_score,
      novelty_reasoning: novelty.reasoning,
      macro_context: null,
    };

    const mlFeatures = extractAllFeatures({
      article,
      classification,
      macroContext: null,
      novelty,
      scoredAnalyses: [],
      allRetrieved: [],
    });

    trail.addStep('macro_context', 'skipped', 'Macro context skipped - article does not affect CSE.', { skipped: true, reason: 'no_cse_impact' }, 0);
    trail.addStep('feature_extraction', 'extracted', `Extracted ${mlFeatures.length} feature row(s) (article-level only).`, { feature_count: mlFeatures.length, has_company_features: false }, 0);

    const finalTrail = trail.finalize('rejected_no_cse_impact');

    if (!skipPersist) {
      await saveAnalysisRecords(article, enrichedClassification, [], mlFeatures, finalTrail);
      await markArticleProcessed(article.id);
    }
    log('Done - persisted non-CSE article');
    return buildResult(article, enrichedClassification, null, novelty, [], [], mlFeatures, finalTrail);
  }

  // ── STEP 3: Macro + KB retrieval (parallel) ────────────────────────────────
  log('Running macro context + KB retrieval in parallel...');
  const [macroTimed, retrievalTimed] = await Promise.all([
    timed(() => extractMacroContext(article)),
    timed(() => retrieveRelatedCompanies(article, classification)),
  ]);

  const macroContext = macroTimed.result;
  const relatedCompanies = retrievalTimed.result;
  const highConfidence = relatedCompanies.filter((c) => c.score >= SIMILARITY_THRESHOLD);
  log(
    `Macro: ${macroContext.macro_regime}/${macroContext.market_phase} (${macroTimed.elapsedMs}ms) | ` +
      `KB: ${highConfidence.length}/${relatedCompanies.length} above ${SIMILARITY_THRESHOLD} (${retrievalTimed.elapsedMs}ms)`
  );

  trail.addStep(
    'macro_context',
    'extracted',
    `Regime: ${macroContext.macro_regime} | Phase: ${macroContext.market_phase} | Confidence: ${macroContext.confidence}`,
    {
      macro_regime: macroContext.macro_regime,
      market_phase: macroContext.market_phase,
      confidence: macroContext.confidence,
      transmission_channels: macroContext.transmission_channels,
      tailwinds: macroContext.tailwinds,
      headwinds: macroContext.headwinds,
    },
    macroTimed.elapsedMs
  );

  trail.addStep(
    'kb_retrieval',
    highConfidence.length > 0 ? 'matches_found' : 'no_matches',
    highConfidence.length > 0
      ? `Found ${highConfidence.length} high-confidence company match(es) above ${SIMILARITY_THRESHOLD} from ${relatedCompanies.length} total.`
      : `No companies exceeded ${SIMILARITY_THRESHOLD}. Top score: ${relatedCompanies[0]?.score ?? 'N/A'}.`,
    {
      total_retrieved: relatedCompanies.length,
      high_confidence_count: highConfidence.length,
      threshold: SIMILARITY_THRESHOLD,
      top_matches: relatedCompanies.slice(0, 5).map((c) => ({
        company: c.company,
        ticker: c.ticker,
        score: c.score,
        passed: c.score >= SIMILARITY_THRESHOLD,
      })),
    },
    retrievalTimed.elapsedMs
  );

  const enrichedClassification = {
    ...classification,
    classification_reasoning: classification.reasoning,
    novelty_score: novelty.novelty_score,
    novelty_reasoning: novelty.reasoning,
    macro_context: formatMacroSummary(macroContext),
  };

  if (highConfidence.length === 0) {
    log('No high-confidence company matches - extracting macro-level features only');
    const mlFeatures = extractAllFeatures({
      article,
      classification,
      macroContext,
      novelty,
      scoredAnalyses: [],
      allRetrieved: relatedCompanies,
    });

    trail.addStep('feature_extraction', 'extracted', `Extracted ${mlFeatures.length} feature row(s) - no high-confidence matches.`, { feature_count: mlFeatures.length, has_company_features: false }, 0);

    const finalTrail = trail.finalize('no_company_matches');
    if (!skipPersist) {
      await saveAnalysisRecords(article, enrichedClassification, [], mlFeatures, finalTrail);
      await markArticleProcessed(article.id);
      // Affects CSE (by sector) but no company match — still index it.
      const vec = await upsertArticleVector(article, [], classification);
      if (vec.upserted) log(`Upserted to news index: ${vec.id}`);
    }
    log('Done - persisted (no company matches)');
    return buildResult(article, enrichedClassification, macroContext, novelty, [], relatedCompanies, mlFeatures, finalTrail);
  }

  // ── STEP 4: Deep impact analysis (parallel) ────────────────────────────────
  log(`Running deep impact analysis on ${highConfidence.length} company(ies)...`);
  const { result: impactAnalyses, elapsedMs: impactMs } = await timed(() =>
    deepAnalyzeImpact(article, highConfidence, macroContext)
  );
  log(`Deep impact done (${impactMs}ms): ${impactAnalyses.map((a) => `${a.ticker}(${a.sentiment},${a.magnitude})`).join(', ')}`);

  trail.addStep(
    'deep_impact_analysis',
    'completed',
    `Analyzed impact on ${impactAnalyses.length} company(ies): ${impactAnalyses.map((a) => `${a.ticker} (${a.sentiment}, ${a.magnitude})`).join(', ')}.`,
    {
      companies_analyzed: impactAnalyses.length,
      results: impactAnalyses.map((a) => ({
        ticker: a.ticker,
        sentiment: a.sentiment,
        magnitude: a.magnitude,
        time_horizon: a.time_horizon,
        mechanism_summary: a.impact_mechanism?.slice(0, 120),
      })),
    },
    impactMs
  );

  // ── STEP 5: Risk scoring (parallel) ────────────────────────────────────────
  log('Running risk scoring...');
  const { result: scoredAnalyses, elapsedMs: riskMs } = await timed(() =>
    scoreAllRisks(article, macroContext, impactAnalyses)
  );
  log(`Risk scoring done (${riskMs}ms): ${scoredAnalyses.map((a) => `${a.ticker}(conf=${a.confidence_score},${a.risk_level})`).join(', ')}`);

  trail.addStep(
    'risk_scoring',
    'completed',
    `Scored ${scoredAnalyses.length} company(ies): ${scoredAnalyses.map((a) => `${a.ticker} (conf=${a.confidence_score}, risk=${a.risk_level})`).join(', ')}.`,
    {
      companies_scored: scoredAnalyses.length,
      results: scoredAnalyses.map((a) => ({
        ticker: a.ticker,
        signal_confidence: a.confidence_score,
        impact_probability: a.impact_probability,
        magnitude_score: a.magnitude_score,
        risk_level: a.risk_level,
        bull_case: a.bull_case,
        bear_case: a.bear_case,
        key_assumptions: a.key_assumptions,
      })),
    },
    riskMs
  );

  // ── STEP 6: Feature extraction (deterministic) ─────────────────────────────
  const featureStart = Date.now();
  const mlFeatures = extractAllFeatures({
    article,
    classification,
    macroContext,
    novelty,
    scoredAnalyses,
    allRetrieved: relatedCompanies,
  });
  const featureMs = Date.now() - featureStart;
  log(`Feature extraction done (${featureMs}ms): ${mlFeatures.length} vector(s)`);

  trail.addStep(
    'feature_extraction',
    'extracted',
    `Extracted ${mlFeatures.length} ML feature vector(s) with ${Object.keys(mlFeatures[0] ?? {}).filter((k) => !k.startsWith('_')).length} features each.`,
    {
      feature_count: mlFeatures.length,
      has_company_features: true,
      feature_names: Object.keys(mlFeatures[0] ?? {}).filter((k) => !k.startsWith('_')),
      sample: mlFeatures[0],
    },
    featureMs
  );

  // ── STEP 7: ML Prediction (non-fatal) ──────────────────────────────────────
  const predStart = Date.now();
  let predictions = [];
  let priceByTicker = {};
  try {
    priceByTicker = await getPriceContexts(mlFeatures.map((f) => f._ticker), article.published_date);
    predictions = await predictBatch(mlFeatures, priceByTicker);
  } catch (err) {
    console.warn(`[analysis] Prediction step failed (non-fatal): ${err.message}`);
  }
  const predMs = Date.now() - predStart;
  log(`Prediction step done (${predMs}ms): ${predictions.length} prediction(s)`);

  trail.addStep(
    'ml_prediction',
    predictions.length > 0 ? 'predicted' : 'skipped',
    predictions.length > 0
      ? `Predicted direction for ${predictions.length} company(ies): ${predictions.map((p) => `${p.ticker} → ${p.direction} (conf=${p.confidence_band})`).join(', ')}.`
      : 'Predictor unavailable or returned no results.',
    {
      prediction_count: predictions.length,
      price_context: priceByTicker,
      predictions: predictions.map((p) => ({
        ticker: p.ticker,
        direction: p.direction,
        probability: p.probability,
        confidence: p.confidence,
        confidence_band: p.confidence_band,
      })),
    },
    predMs
  );

  const finalTrail = trail.finalize('high_confidence_signal');

  // ── STEP 8: Persist ────────────────────────────────────────────────────────
  if (!skipPersist) {
    await saveAnalysisRecords(article, enrichedClassification, scoredAnalyses, mlFeatures, finalTrail);
    await markArticleProcessed(article.id);
    // Sync this CSE-affecting article into the news vector index (non-fatal).
    const vec = await upsertArticleVector(article, scoredAnalyses, classification);
    if (vec.upserted) log(`Upserted to news index: ${vec.id}`);
  }
  log(`Done in ${finalTrail.total_elapsed_ms}ms - ${scoredAnalyses.length} company signal(s) persisted`);

  return buildResult(article, enrichedClassification, macroContext, novelty, scoredAnalyses, relatedCompanies, mlFeatures, finalTrail, predictions);
}

/** Format macro context into a short string for DB storage. */
function formatMacroSummary(macroContext) {
  if (!macroContext) return null;
  return [
    `Regime: ${macroContext.macro_regime}`,
    `Phase: ${macroContext.market_phase}`,
    `Channels: ${(macroContext.transmission_channels ?? []).join(', ')}`,
  ].join(' | ');
}

/** Build the standardised result object returned to callers. */
function buildResult(article, classification, macroContext, novelty, companies, allRetrieved = [], mlFeatures = [], decisionTrail = null, predictions = []) {
  return {
    article_id: article.id,
    article_title: article.title,
    skipped: false,
    novelty_score: novelty.novelty_score,
    novelty_reasoning: novelty.reasoning,
    affects_cse: classification.affects_cse,
    affected_sectors: classification.affected_sectors,
    classification_reasoning: classification.classification_reasoning ?? classification.reasoning,
    macro_context: macroContext,
    all_retrieved_companies: allRetrieved,
    companies,
    ml_features: mlFeatures,
    predictions,
    decision_trail: decisionTrail,
  };
}

module.exports = { runAnalysis };
