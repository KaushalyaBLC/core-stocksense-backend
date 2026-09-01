const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/ApiError');
const service = require('./digest.service');
const { verifyUnsubscribeToken } = require('./digest.token');

const subscribe = asyncHandler(async (req, res) => {
  const data = await service.subscribe(req.user);
  res.json({ data });
});

const unsubscribe = asyncHandler(async (req, res) => {
  const data = await service.unsubscribe(req.user.id);
  res.json({ data });
});

const getStatus = asyncHandler(async (req, res) => {
  const data = await service.getStatus(req.user.id);
  res.json({ data });
});

const unsubscribeByLink = asyncHandler(async (req, res) => {
  const userId = verifyUnsubscribeToken(req.query.token);
  if (!userId) throw ApiError.badRequest('invalid_token', 'Invalid or expired unsubscribe link');

  await service.unsubscribeByToken(userId);
  res.send('<p style="font-family:sans-serif;">You have been unsubscribed from the StockSense AI daily digest.</p>');
});

const sendDigest = asyncHandler(async (req, res) => {
  const result = await service.sendDailyDigest();
  res.json({ data: result });
});

module.exports = { subscribe, unsubscribe, getStatus, unsubscribeByLink, sendDigest };
