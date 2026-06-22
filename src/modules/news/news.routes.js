const express = require('express');

const controller = require('./news.controller');
const { requireApiKey } = require('../../middleware/requireApiKey');

const router = express.Router();

// GET /api/news/top — scrape top page, insert new articles only.
// Protected by an API key (NEWS_API_KEY) for the scheduled Upstash cron call.
router.get('/top', requireApiKey(), controller.scrapeTop);

module.exports = router;
