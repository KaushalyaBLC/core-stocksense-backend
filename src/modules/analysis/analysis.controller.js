const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const { getArticleById, getAnalysisByArticle } = require('./analysis.db');
const { runAnalysis } = require('./analysis.orchestrator');

/**
 * POST /api/analysis/:id
 * Run the full multi-agent pipeline on a single article (by news_articles id).
 * Body (optional): { skip_novelty_check?: boolean }  (default true for single re-analysis)
 */
const analyzeOne = asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) {
    throw ApiError.badRequest('invalid_id', 'Invalid article id');
  }

  const article = await getArticleById(id);
  if (!article) {
    throw new ApiError(404, 'article_not_found', `Article ${id} not found`);
  }

  // Default to skipping novelty on an explicit single re-analysis (matches research).
  const skipNoveltyCheck = req.body?.skip_novelty_check !== false;

  const result = await runAnalysis(article, { skipNoveltyCheck });
  res.status(200).json({ success: true, data: result });
});

/**
 * GET /api/analysis/:articleId
 * Retrieve saved analysis records for an article.
 */
const getArticleAnalysis = asyncHandler(async (req, res) => {
  const articleId = parseInt(req.params.articleId, 10);
  if (Number.isNaN(articleId)) {
    throw ApiError.badRequest('invalid_id', 'Invalid article id');
  }

  const records = await getAnalysisByArticle(articleId);
  if (!records || records.length === 0) {
    throw new ApiError(404, 'analysis_not_found', 'No analysis found for this article');
  }

  const first = records[0];
  const companies = records
    .filter((r) => r.ticker !== null)
    .map((r) => ({
      company: r.company,
      ticker: r.ticker,
      industry: r.industry,
      similarity_score: r.similarity_score,
      sentiment: r.sentiment,
      magnitude: r.magnitude,
      time_horizon: r.time_horizon,
      impact_mechanism: r.impact_mechanism,
      affected_metrics: r.affected_metrics,
      summary: r.summary,
      confidence_score: r.confidence_score,
      risk_level: r.risk_level,
      bull_case: r.bull_case,
      bear_case: r.bear_case,
      key_assumptions: r.key_assumptions,
    }));

  res.status(200).json({
    success: true,
    data: {
      article_id: first.article_id,
      article_title: first.article_title,
      affects_cse: first.affects_cse,
      affected_sectors: first.affected_sectors,
      classification_reasoning: first.classification_reasoning,
      macro_context: first.macro_context,
      novelty_score: first.novelty_score,
      analyzed_at: first.analyzed_at,
      decision_trail: first.decision_trail ?? null,
      ml_features: records.filter((r) => r.ml_features).map((r) => r.ml_features),
      companies,
    },
  });
});

module.exports = { analyzeOne, getArticleAnalysis };
