const express = require('express');

const controller = require('./digest.controller');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireApiKey } = require('../../middleware/requireApiKey');

const router = express.Router();

// One-click unsubscribe from the email itself - no login required.
router.get('/unsubscribe-link', controller.unsubscribeByLink);
// Cron-triggered send (Upstash QStash, 8am daily).
router.post('/send', requireApiKey(), controller.sendDigest);

// User-facing opt-in/opt-out (Bearer-auth).
router.post('/subscribe', requireAuth, controller.subscribe);
router.post('/unsubscribe', requireAuth, controller.unsubscribe);
router.get('/status', requireAuth, controller.getStatus);

module.exports = router;
