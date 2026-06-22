const express = require('express');

const authRoutes = require('../modules/auth/auth.routes');
const newsRoutes = require('../modules/news/news.routes');

const router = express.Router();

router.get('/ping', (req, res) => {
  res.json({ pong: true });
});

router.use('/auth', authRoutes);
router.use('/news', newsRoutes);

module.exports = router;
