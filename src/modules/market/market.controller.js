const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const service = require('./market.service');

const getOverview = asyncHandler(async (req, res) => {
  const data = await service.getOverview();
  res.json({ data });
});

const getSignals = asyncHandler(async (req, res) => {
  const { tone, sector, min_confidence, limit } = req.query;
  const data = await service.listSignals({
    tone: tone || 'all',
    sector: sector || undefined,
    minConfidence: min_confidence ? parseInt(min_confidence, 10) : 0,
    limit: limit ? parseInt(limit, 10) : 50,
  });
  res.json({ count: data.length, data });
});

const getTickerSignal = asyncHandler(async (req, res) => {
  const data = await service.getTickerSignal(req.params.ticker);
  if (!data) throw new ApiError(404, 'not_found', `No signal for ${req.params.ticker}`);
  res.json({ data });
});

const getNews = asyncHandler(async (req, res) => {
  const { sig, sector, limit } = req.query;
  const data = await service.listNews({
    sig: sig || undefined,
    sector: sector || undefined,
    limit: limit ? parseInt(limit, 10) : 20,
  });
  res.json({ count: data.length, data });
});

const getNewsFeed = asyncHandler(async (req, res) => {
  const { sig, sector, search, range, page, page_size } = req.query;
  const result = await service.listNewsPage({
    page: page ? Math.max(0, parseInt(page, 10)) : 0,
    pageSize: page_size ? Math.min(50, parseInt(page_size, 10)) : 12,
    sig: sig || undefined,
    sector: sector || undefined,
    search: search || undefined,
    range: range || undefined,
  });
  res.json({ data: result.items, page: result.page, hasMore: result.hasMore });
});

const getSectors = asyncHandler(async (req, res) => {
  const data = await service.listSectors();
  res.json({ data });
});

const getNewsDetail = asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) throw ApiError.badRequest('invalid_id', 'Invalid article id');
  const data = await service.getNewsDetail(id);
  if (!data) throw new ApiError(404, 'not_found', 'Article not found');
  res.json({ data });
});

const getPrices = asyncHandler(async (req, res) => {
  const data = await service.getPrices(req.params.ticker, req.query.range || '3M');
  res.json({ data });
});

module.exports = {
  getOverview,
  getSignals,
  getTickerSignal,
  getNews,
  getNewsFeed,
  getSectors,
  getNewsDetail,
  getPrices,
};
