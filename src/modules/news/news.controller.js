const asyncHandler = require('../../utils/asyncHandler');
const newsService = require('./news.service');

/**
 * GET /api/news/top
 * Scrapes the top-news page and inserts only new articles, ignoring existing ones.
 */
const scrapeTop = asyncHandler(async (req, res) => {
  const result = await newsService.scrapeTopAndInsertNew();
  res.status(200).json({ success: true, ...result });
});

module.exports = { scrapeTop };
