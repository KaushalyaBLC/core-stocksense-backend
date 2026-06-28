const express = require('express');

const controller = require('./prices.controller');
const { requireApiKey } = require('../../middleware/requireApiKey');

const router = express.Router();

// Update all tracked tickers' price history — expensive external calls, API-key protected.
router.post('/update', requireApiKey(), controller.updatePrices);

module.exports = router;
