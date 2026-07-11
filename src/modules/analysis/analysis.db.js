const { supabaseAdmin } = require('../../supabase');

/** Fetch a single article by ID from news_articles. */
async function getArticleById(id) {
  const { data, error } = await supabaseAdmin
    .from('news_articles')
    .select('id, title, content, url, published_date')
    .eq('id', id)
    .single();

  if (error) throw new Error(`Failed to fetch article ${id}: ${error.message}`);
  return data;
}

/** Mark an article as processed. Tolerates a missing `processed` column. */
async function markArticleProcessed(id) {
  const { error } = await supabaseAdmin
    .from('news_articles')
    .update({ processed: true })
    .eq('id', id);

  if (error) {
    // Non-fatal: the column may not exist on this table; log and continue.
    console.warn(`[analysis][db] Could not mark article ${id} processed: ${error.message}`);
  }
}

/** Fetch the last N analyzed article titles for novelty deduplication context. */
async function getRecentAnalyzedTitles(limit = 30) {
  const { data } = await supabaseAdmin
    .from('news_impact_analysis')
    .select('article_title')
    .order('analyzed_at', { ascending: false })
    .limit(limit);

  if (!data) return [];
  const seen = new Set();
  return data
    .map((r) => r.article_title)
    .filter((t) => {
      if (!t || seen.has(t)) return false;
      seen.add(t);
      return true;
    });
}

/**
 * Upsert analysis records into news_impact_analysis.
 * - affects_cse=false (or no companies): one row with company fields null
 * - affects_cse=true: one row per analyzed company
 */
async function saveAnalysisRecords(article, classification, deepAnalysis = [], mlFeatures = [], decisionTrail = null) {
  const base = {
    article_id: article.id,
    article_title: article.title,
    affects_cse: classification.affects_cse,
    affected_sectors: classification.affected_sectors ?? [],
    classification_reasoning:
      classification.classification_reasoning ?? classification.reasoning ?? null,
    macro_context: classification.macro_context ?? null,
    novelty_score: classification.novelty_score ?? null,
    novelty_reasoning: classification.novelty_reasoning ?? null,
    decision_trail: decisionTrail ?? null,
  };

  let rows;
  if (!classification.affects_cse || deepAnalysis.length === 0) {
    const featureRow = mlFeatures.length > 0 ? mlFeatures[0] : null;
    rows = [{ ...base, company: null, ticker: null, ml_features: featureRow }];
  } else {
    rows = deepAnalysis.map((a, idx) => {
      const matchingFeatures = mlFeatures.find((f) => f._ticker === a.ticker) ?? mlFeatures[idx] ?? null;
      return {
        ...base,
        company: a.company,
        ticker: a.ticker,
        // `industry` column was dropped in migration 001 - no longer persisted.
        similarity_score: a.similarity_score ?? a.score ?? null,
        sentiment: a.sentiment ?? null,
        magnitude: a.magnitude ?? null,
        time_horizon: a.time_horizon ?? null,
        impact_mechanism: a.impact_mechanism ?? null,
        affected_metrics: a.affected_metrics ?? [],
        summary: a.summary ?? null,
        confidence_score: a.confidence_score ?? null,
        risk_level: a.risk_level ?? null,
        bull_case: a.bull_case ?? null,
        bear_case: a.bear_case ?? null,
        key_assumptions: a.key_assumptions ?? [],
        impact_probability: a.impact_probability ?? null,
        magnitude_score: a.magnitude_score ?? null,
        ml_features: matchingFeatures,
      };
    });
  }

  const { error } = await supabaseAdmin
    .from('news_impact_analysis')
    .upsert(rows, { onConflict: 'article_id,ticker' });

  if (error) throw new Error(`Failed to save analysis: ${error.message}`);
}

/** Get all analysis records for an article. */
async function getAnalysisByArticle(articleId) {
  const { data, error } = await supabaseAdmin
    .from('news_impact_analysis')
    .select('*')
    .eq('article_id', articleId)
    .order('confidence_score', { ascending: false });

  if (error) throw new Error(`Failed to fetch analysis: ${error.message}`);
  return data;
}

module.exports = {
  getArticleById,
  markArticleProcessed,
  getRecentAnalyzedTitles,
  saveAnalysisRecords,
  getAnalysisByArticle,
};
