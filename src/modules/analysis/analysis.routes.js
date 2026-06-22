const express = require('express');

const controller = require('./analysis.controller');
const { requireApiKey } = require('../../middleware/requireApiKey');

const router = express.Router();

// Run the full pipeline on one article — expensive LLM work, API-key protected.
router.post('/:id', requireApiKey(), controller.analyzeOne);

// Retrieve saved analysis for an article.
router.get('/:articleId', controller.getArticleAnalysis);

module.exports = router;
