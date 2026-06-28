const express = require('express');

const authRoutes = require('../modules/auth/auth.routes');
const newsRoutes = require('../modules/news/news.routes');
const analysisRoutes = require('../modules/analysis/analysis.routes');
const pricesRoutes = require('../modules/prices/prices.routes');

const router = express.Router();

router.get('/ping', (req, res) => {
  res.json({ pong: true });
});

router.use('/auth', authRoutes);
router.use('/news', newsRoutes);
router.use('/analysis', analysisRoutes);
router.use('/prices', pricesRoutes);

module.exports = router;
