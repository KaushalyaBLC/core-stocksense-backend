const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const service = require('./chat.service');

function requireMessage(body) {
  const message = (body?.message || '').trim();
  if (!message) throw ApiError.badRequest('missing_message', 'A message is required.');
  return message;
}

const general = asyncHandler(async (req, res) => {
  const message = requireMessage(req.body);
  const data = await service.generalChat({ message, history: req.body?.history || [] });
  res.json({ data });
});

const news = asyncHandler(async (req, res) => {
  const message = requireMessage(req.body);
  const articleId = parseInt(req.params.id, 10);
  if (Number.isNaN(articleId)) throw ApiError.badRequest('invalid_id', 'Invalid article id.');
  const data = await service.newsChat({ articleId, message, history: req.body?.history || [] });
  if (!data) throw new ApiError(404, 'not_found', 'Article not found.');
  res.json({ data });
});

const company = asyncHandler(async (req, res) => {
  const message = requireMessage(req.body);
  const ticker = req.params.ticker;
  if (!ticker) throw ApiError.badRequest('missing_ticker', 'A ticker is required.');
  const data = await service.companyChat({ ticker, message, history: req.body?.history || [] });
  if (!data) throw new ApiError(404, 'not_found', `No knowledge base entry for ${ticker}.`);
  res.json({ data });
});

module.exports = { general, news, company };
