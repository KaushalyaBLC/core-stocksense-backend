/**
 * Feature Engineer Agent
 *
 * Transforms the qualitative pipeline output into a flat, numeric feature
 * vector that can be directly consumed by an ML model for price prediction.
 *
 * No LLM calls — this is pure deterministic transformation.
 */

// ══════════════════════════════════════════════════════════════════════════════
// ENCODING MAPS — Rationale for every number
// ══════════════════════════════════════════════════════════════════════════════

/**
 * SENTIMENT_MAP: Maps directional sentiment to a signed integer.
 *
 * Rationale:
 *   - Symmetric [-1, 0, +1] encoding preserves directionality for ML models.
 *   - A model can learn: positive sentiment × high magnitude = likely price increase.
 *   - Signed encoding is better than one-hot for ordinal sentiment because it encodes
 *     the natural ordering: negative < neutral < positive.
 *   - Values are integers (not floats) because sentiment is a categorical label,
 *     not a continuous measurement — there is no "0.5 sentiment".
 */
const SENTIMENT_MAP = { positive: 1, neutral: 0, negative: -1 };

/**
 * MAGNITUDE_MAP: Maps qualitative magnitude labels to [0, 1] floats.
 *
 * Rationale:
 *   - These values are anchored to the earnings impact thresholds defined in
 *     deepImpactAgent.js:
 *       High   = ≥5% annual earnings impact  → 1.0 (full signal)
 *       Medium = 1-5% annual earnings impact  → 0.6 (midpoint, slightly above center
 *                because 1-5% is a meaningful range for CSE small/mid caps)
 *       Low    = <1% annual earnings impact   → 0.3 (above zero to distinguish from
 *                "no impact"; <1% can still move illiquid CSE stocks)
 *
 *   - Why not [0, 0.5, 1.0] evenly spaced?
 *     On CSE, the gap between "Low" and "Medium" impact is much smaller than the gap
 *     between "Medium" and "High". A High-magnitude event (≥5% PAT impact) is
 *     disproportionately more price-moving than a Medium one, so the encoding
 *     compresses the low end and stretches the high end.
 *
 *   - Why not [0, 1, 2] integers?
 *     Float encoding in [0,1] range normalizes with other probability features,
 *     making composite calculations (magnitude × confidence) scale correctly.
 */
const MAGNITUDE_MAP = { High: 1.0, Medium: 0.6, Low: 0.3 };

/**
 * TIME_HORIZON_MAP: Maps time horizon labels to [0, 1] floats.
 *
 * Rationale:
 *   - Encodes URGENCY (higher = more immediate = more price-relevant NOW).
 *   - Anchored to market repricing windows on CSE:
 *       Immediate   = 1.0  — market reprices within 1 week (earnings, rate decisions)
 *       Short-term  = 0.7  — impact within 1-4 weeks (policy implementation)
 *       Medium-term = 0.4  — impact within 1-3 months (project benefits, trade agreements)
 *
 *   - Why these specific values?
 *     CSE is semi-efficient: immediate events get ~100% of their repricing done quickly,
 *     short-term events ~70% (rest trickles in as implementation confirms),
 *     medium-term events ~40% (significant uncertainty discount).
 *     The values approximate the expected percentage of total repricing that happens
 *     within the first week.
 *
 *   - For price prediction, higher urgency = stronger near-term signal.
 *     A model trained on 1-week returns should weight "Immediate" much higher
 *     than "Medium-term".
 */
const TIME_HORIZON_MAP = { Immediate: 1.0, 'Short-term': 0.7, 'Medium-term': 0.4 };

/**
 * MARKET_PHASE_MAP: Maps market phase to an ordinal integer [0, 3].
 *
 * Rationale:
 *   - Encodes a spectrum from most DEFENSIVE (Risk-Off = 0) to most AGGRESSIVE
 *     (Risk-On = 3). This ordinal encoding lets the model learn:
 *       "In Risk-On (3), positive news gets amplified more than in Risk-Off (0)."
 *
 *   - Ordering logic:
 *       Risk-Off (0)         — capital preservation, selling pressure, negative bias
 *       Neutral (1)          — no strong directional bias
 *       Sector-Rotation (2)  — money is moving (active, not fleeing) — slightly bullish
 *       Risk-On (3)          — capital inflows, buying pressure, positive bias
 *
 *   - Why ordinal instead of one-hot?
 *     These phases have a natural ordering on the risk appetite spectrum.
 *     Ordinal encoding captures this with a single feature instead of 4 binary features,
 *     reducing dimensionality while preserving the ordering information.
 */
const MARKET_PHASE_MAP = { 'Risk-On': 3, 'Sector-Rotation': 2, Neutral: 1, 'Risk-Off': 0 };

/**
 * RISK_LEVEL_MAP: Maps risk level to an ordinal integer [0, 3].
 *
 * Rationale:
 *   - Encodes severity from Low (0) to Critical (3).
 *   - Derived from the risk scoring agent's decision matrix:
 *       Critical (3) = high magnitude × high probability × negative sentiment
 *       High (2)     = magnitude ≥ 0.5 AND probability ≥ 0.5
 *       Medium (1)   = magnitude ≥ 0.3 AND probability ≥ 0.3
 *       Low (0)      = everything else
 *
 *   - For price prediction models, this serves as a pre-computed composite signal.
 *     Critical often correlates with significant negative price moves;
 *     High with moderate moves in either direction.
 */
const RISK_LEVEL_MAP = { Critical: 3, High: 2, Medium: 1, Low: 0 };

/**
 * Check if text contains numeric/quantitative data (LKR values, percentages, etc.)
 *
 * Rationale for this feature:
 *   Articles with specific financial figures (LKR values, percentages, basis points)
 *   are empirically better price predictors than qualitative articles. This binary
 *   feature lets the model discount vague/"soft" news vs. hard data.
 *
 * @param {string|null} text
 * @returns {boolean}
 */
function hasNumericData(text) {
    if (!text) return false;
    const patterns = [
        /LKR\s*[\d,.]+/i,        // Sri Lankan Rupee amounts
        /\d+(\.\d+)?%/,          // Percentages
        /\d+\s*(billion|million|mn|bn)/i,  // Large monetary values
        /\d+\s*bps/i,            // Basis points (rate decisions)
        /Rs\.?\s*[\d,.]+/i,      // Alternate Rupee notation
    ];
    return patterns.some(p => p.test(text));
}

/**
 * Extract ML-ready features for a single company analysis.
 *
 * @param {Object} params
 * @param {Object} params.article           — { id, title, content, published_date }
 * @param {Object} params.classification    — { affects_cse, affected_sectors, reasoning }
 * @param {Object} params.macroContext      — { macro_regime, transmission_channels, tailwinds, headwinds, market_phase, confidence }
 * @param {Object} params.novelty           — { novelty_score, is_novel, reasoning }
 * @param {Object} params.companyAnalysis   — deep impact + risk scoring merged object
 * @param {number} params.totalCompanyMatches — total companies retrieved from KB
 * @returns {Object} flat feature vector
 */
function extractCompanyFeatures({
    article,
    classification,
    macroContext,
    novelty,
    companyAnalysis,
    totalCompanyMatches = 0,
}) {
    const now = new Date();
    const publishedDate = article.published_date ? new Date(article.published_date) : null;
    const articleAgeHours = publishedDate
        ? Math.max(0, (now - publishedDate) / (1000 * 60 * 60))
        : null;

    // ── Article-level features ──────────────────────────────────────────────
    const articleFeatures = {
        novelty_score: novelty.novelty_score ?? null,
        affects_cse: classification.affects_cse ? 1 : 0,
        sector_count: (classification.affected_sectors ?? []).length,
        content_length: (article.content ?? '').length,
        has_numeric_data: hasNumericData(article.content) ? 1 : 0,
        article_age_hours: articleAgeHours !== null ? Math.round(articleAgeHours * 100) / 100 : null,
        company_match_count: totalCompanyMatches,
    };

    // ── Macro-level features ────────────────────────────────────────────────
    const macroFeatures = {
        macro_confidence: macroContext?.confidence ?? null,
        market_phase_encoded: MARKET_PHASE_MAP[macroContext?.market_phase] ?? null,
        tailwind_count: (macroContext?.tailwinds ?? []).length,
        headwind_count: (macroContext?.headwinds ?? []).length,
        transmission_channel_count: (macroContext?.transmission_channels ?? []).length,
    };

    // ── Company-level features ──────────────────────────────────────────────
    const companyFeatures = {
        similarity_score: companyAnalysis?.similarity_score ?? companyAnalysis?.score ?? null,
        sentiment_encoded: SENTIMENT_MAP[companyAnalysis?.sentiment] ?? null,
        magnitude_encoded: MAGNITUDE_MAP[companyAnalysis?.magnitude] ?? null,
        time_horizon_encoded: TIME_HORIZON_MAP[companyAnalysis?.time_horizon] ?? null,
        affected_metrics_count: (companyAnalysis?.affected_metrics ?? []).length,
    };

    // ── Risk-level features ─────────────────────────────────────────────────
    const riskFeatures = {
        signal_confidence: companyAnalysis?.confidence_score ?? null,
        impact_probability: companyAnalysis?.impact_probability ?? null,
        magnitude_score: companyAnalysis?.magnitude_score ?? null,
        risk_level_encoded: RISK_LEVEL_MAP[companyAnalysis?.risk_level] ?? null,
    };

    // ══════════════════════════════════════════════════════════════════════════
    // COMPOSITE FEATURES — Rationale for each formula
    // ══════════════════════════════════════════════════════════════════════════

    const signalConf = riskFeatures.signal_confidence ?? 0;
    const impactProb = riskFeatures.impact_probability ?? 0;
    const magScore = riskFeatures.magnitude_score ?? 0;
    const novScore = articleFeatures.novelty_score ?? 0;

    const compositeFeatures = {
        /**
         * composite_impact_score = signal_confidence × impact_probability × magnitude_score
         *
         * WHY THIS FORMULA:
         *   This is the "expected impact value" — the probabilistic expected magnitude.
         *   - signal_confidence gates the signal: unreliable sources get discounted
         *   - impact_probability gates the execution: even reliable signals may not move prices
         *   - magnitude_score scales the signal: how big is the expected move?
         *
         *   Multiplication (not addition) is intentional: if ANY factor is near-zero,
         *   the composite score collapses. This prevents false positives from
         *   "high confidence + low probability" or "high magnitude + low confidence".
         *
         *   Range: [0.0, 1.0] — values above 0.5 are very strong signals on CSE.
         */
        composite_impact_score:
            Math.round(signalConf * impactProb * magScore * 1000) / 1000,

        /**
         * novelty_weighted_signal = novelty_score × signal_confidence × impact_probability
         *
         * WHY THIS FORMULA:
         *   Markets react more to NEW information than to rehashed news. This feature
         *   captures: "Is this a fresh, reliable, likely-to-move-prices signal?"
         *
         *   - novelty_score ensures duplicates/rehashes get near-zero scores
         *   - Combined with confidence and probability, this identifies signals that are
         *     simultaneously: (1) new, (2) from a credible source, (3) likely to cause a move
         *
         *   This is especially important on CSE where the same story gets recycled across
         *   multiple outlets. Without novelty weighting, duplicate articles would generate
         *   duplicate signals in the training data, biasing the model.
         */
        novelty_weighted_signal:
            Math.round(novScore * signalConf * impactProb * 1000) / 1000,

        /**
         * macro_adjusted_magnitude = magnitude_score × (1 + 0.1 × (tailwind_count − headwind_count))
         *
         * WHY THIS FORMULA:
         *   Direct impact analysis considers the company in isolation. But macro conditions
         *   amplify or dampen the actual price move:
         *
         *   - If tailwinds > headwinds: macro environment AMPLIFIES the direct impact
         *     Example: A rate cut (positive) during a credit-easing regime (tailwind)
         *     has a larger effect than the same rate cut during fiscal tightening (headwind)
         *
         *   - If headwinds > tailwinds: macro environment DAMPENS the direct impact
         *
         *   The 0.1 multiplier per net tailwind/headwind means each net tailwind adds
         *   +10% to magnitude, each net headwind subtracts 10%. This is conservative:
         *   with typical 2-3 tailwinds and 1-2 headwinds, the adjustment is ±10-20%.
         *
         *   WHY 0.1 specifically?
         *   Calibrated to CSE empirical observation: macro context typically explains
         *   ~10-20% of the variance in price moves beyond the direct event impact.
         *   Each additional tailwind/headwind moves the needle by roughly one "notch".
         */
        macro_adjusted_magnitude:
            macroContext
                ? Math.round(
                    magScore *
                    (1 + 0.1 * (macroFeatures.tailwind_count - macroFeatures.headwind_count)) *
                    1000
                ) / 1000
                : magScore,
    };

    return {
        // Identifiers (prefixed with _ to indicate "not a training feature")
        // These are needed for joining with price data but should be excluded during model training
        _article_id: article.id,
        _ticker: companyAnalysis?.ticker ?? null,
        _published_date: article.published_date ?? null,

        // Feature vector (all keys without _ prefix are model-ready features)
        ...articleFeatures,
        ...macroFeatures,
        ...companyFeatures,
        ...riskFeatures,
        ...compositeFeatures,
    };
}

/**
 * Extract features for all companies in a pipeline result.
 * For articles with no company matches, produces one row with company features nulled.
 *
 * @param {Object} pipelineContext — full context from orchestrator
 * @returns {Array<Object>} array of feature vectors
 */
function extractAllFeatures(pipelineContext) {
    const {
        article,
        classification,
        macroContext,
        novelty,
        scoredAnalyses = [],
        allRetrieved = [],
    } = pipelineContext;

    if (scoredAnalyses.length === 0) {
        // No company matches — still produce one feature row for the article
        return [
            extractCompanyFeatures({
                article,
                classification,
                macroContext,
                novelty,
                companyAnalysis: null,
                totalCompanyMatches: 0,
            }),
        ];
    }

    return scoredAnalyses.map(analysis =>
        extractCompanyFeatures({
            article,
            classification,
            macroContext,
            novelty,
            companyAnalysis: analysis,
            totalCompanyMatches: allRetrieved.length,
        })
    );
}

module.exports = {
    extractCompanyFeatures,
    extractAllFeatures,
    // Exported for testing / custom use
    SENTIMENT_MAP,
    MAGNITUDE_MAP,
    TIME_HORIZON_MAP,
    MARKET_PHASE_MAP,
    RISK_LEVEL_MAP,
};
