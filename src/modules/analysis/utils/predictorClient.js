/**
 * Calls the FastAPI ML predictor service.
 * PREDICTOR_URL defaults to http://localhost:8001; set via env in production.
 * All failures are non-fatal - the pipeline proceeds without predictions.
 */

const PREDICTOR_URL = process.env.PREDICTOR_URL || 'http://localhost:8001';

/**
 * @param {Object} mlFeatures one vector from featureEngineerAgent
 * @param {Object|null} priceCtx this ticker's price features (see prices/priceFeatures.js).
 *   Missing values are sent as null; the predictor treats them as missing.
 */
function buildPayload(mlFeatures, priceCtx = null) {
  return {
    sector_count: mlFeatures.sector_count ?? 0,
    novelty_score: mlFeatures.novelty_score ?? 0,
    content_length: mlFeatures.content_length ?? 0,
    headwind_count: mlFeatures.headwind_count ?? 0,
    tailwind_count: mlFeatures.tailwind_count ?? 0,
    has_numeric_data: mlFeatures.has_numeric_data ?? 0,
    article_age_hours: mlFeatures.article_age_hours ?? 0,
    company_match_count: mlFeatures.company_match_count ?? 0,
    transmission_channel_count: mlFeatures.transmission_channel_count ?? 0,
    macro_confidence: mlFeatures.macro_confidence ?? 0,
    market_phase_encoded: mlFeatures.market_phase_encoded ?? 1,
    similarity_score: mlFeatures.similarity_score ?? 0,
    sentiment_encoded: mlFeatures.sentiment_encoded ?? 0,
    magnitude_encoded: mlFeatures.magnitude_encoded ?? 0,
    time_horizon_encoded: mlFeatures.time_horizon_encoded ?? 0,
    affected_metrics_count: mlFeatures.affected_metrics_count ?? 0,
    signal_confidence: mlFeatures.signal_confidence ?? 0,
    impact_probability: mlFeatures.impact_probability ?? 0,
    magnitude_score: mlFeatures.magnitude_score ?? 0,
    risk_level_encoded: mlFeatures.risk_level_encoded ?? 0,
    composite_impact_score: mlFeatures.composite_impact_score ?? 0,
    novelty_weighted_signal: mlFeatures.novelty_weighted_signal ?? 0,
    macro_adjusted_magnitude: mlFeatures.macro_adjusted_magnitude ?? 0,
    mom_5d: priceCtx?.mom_5d ?? null,
    mom_20d: priceCtx?.mom_20d ?? null,
    vol_20d: priceCtx?.vol_20d ?? null,
    volume_zscore: priceCtx?.volume_zscore ?? null,
    ticker: mlFeatures._ticker ?? null,
    article_id: String(mlFeatures._article_id ?? ''),
  };
}

/**
 * Predict direction for a batch of ml_features vectors.
 * @param {Object[]} featureVectors
 * @param {Record<string, Object|null>} [priceByTicker] price features keyed by ticker
 * Returns [] if the predictor is unavailable (non-fatal).
 */
async function predictBatch(featureVectors, priceByTicker = {}) {
  if (!featureVectors || featureVectors.length === 0) return [];

  const items = featureVectors.map((f) => buildPayload(f, priceByTicker[f._ticker] ?? null));

  let res;
  try {
    res = await fetch(`${PREDICTOR_URL}/predict/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    console.warn(`[analysis][predictor] unreachable: ${err.message}. Skipping predictions.`);
    return [];
  }

  if (!res.ok) {
    const text = await res.text();
    console.warn(`[analysis][predictor] returned ${res.status}: ${text.slice(0, 200)}`);
    return [];
  }

  const json = await res.json();
  return json.predictions ?? [];
}

async function isPredictorHealthy() {
  try {
    const res = await fetch(`${PREDICTOR_URL}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = { predictBatch, isPredictorHealthy, buildPayload };
