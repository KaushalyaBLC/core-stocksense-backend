const asyncHandler = require('../../utils/asyncHandler');
const { updateAllPrices } = require('./prices.service');

/**
 * POST /api/prices/update
 * Fetch & store the latest daily price history for all tracked tickers.
 * Query: ?full=true|1 to re-fetch entire history (default: incremental).
 */
const updatePrices = asyncHandler(async (req, res) => {
  const full = req.query.full === 'true' || req.query.full === '1';
  const result = await updateAllPrices({ full });
  res.status(200).json({ success: true, ...result });
});

module.exports = { updatePrices };
