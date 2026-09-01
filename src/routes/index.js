const express = require('express');

const authRoutes = require('../modules/auth/auth.routes');
const newsRoutes = require('../modules/news/news.routes');
const analysisRoutes = require('../modules/analysis/analysis.routes');
const pricesRoutes = require('../modules/prices/prices.routes');
const marketRoutes = require('../modules/market/market.routes');
const chatRoutes = require('../modules/chat/chat.routes');
const digestRoutes = require('../modules/digest/digest.routes');

const router = express.Router();

router.get('/ping', (req, res) => {
  res.json({ pong: true });
});

router.use('/auth', authRoutes);
router.use('/news', newsRoutes);
router.use('/analysis', analysisRoutes);
router.use('/prices', pricesRoutes);
// User-facing read API for the dashboard (Bearer-auth).
router.use('/market', marketRoutes);
// RAG chat endpoints (Bearer-auth).
router.use('/chat', chatRoutes);
// Daily digest email subscriptions + cron-triggered send.
router.use('/digest', digestRoutes);

module.exports = router;
