const express = require('express');

const controller = require('./chat.controller');
const { requireAuth } = require('../../middleware/requireAuth');

const router = express.Router();

// All chat endpoints require a signed-in user.
router.use(requireAuth);

// 1. General chat — retrieves from both company KB and news indexes.
router.post('/general', controller.general);

// 2. News chat — news fixed by article id; uses that article + related companies.
router.post('/news/:id', controller.news);

// 3. Company chat — company selected by ticker; KB + vector-related news.
router.post('/company/:ticker', controller.company);

module.exports = router;
