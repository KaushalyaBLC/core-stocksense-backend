const express = require('express');

const controller = require('./market.controller');
const { requireAuth } = require('../../middleware/requireAuth');

const router = express.Router();

// All market reads require a valid user access token.
router.use(requireAuth);

router.get('/dashboard/overview', controller.getOverview);
router.get('/sectors', controller.getSectors);
router.get('/signals', controller.getSignals);
router.get('/signals/:ticker', controller.getTickerSignal);
// Static news subpaths must come before the :id param route.
router.get('/news/feed', controller.getNewsFeed);
router.get('/news', controller.getNews);
router.get('/news/:id', controller.getNewsDetail);
router.get('/prices/:ticker', controller.getPrices);

module.exports = router;
