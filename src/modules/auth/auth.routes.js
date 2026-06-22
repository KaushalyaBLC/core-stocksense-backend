const express = require('express');

const controller = require('./auth.controller');
const { validateBody } = require('../../middleware/validate');
const { requireAuth } = require('../../middleware/requireAuth');
const { authLimiter } = require('../../middleware/rateLimit');
const { signupSchema, loginSchema, refreshSchema } = require('./auth.schemas');

const router = express.Router();

// Throttle all auth endpoints against brute force.
router.use(authLimiter);

router.post('/signup', validateBody(signupSchema), controller.signup);
router.post('/login', validateBody(loginSchema), controller.login);
router.post('/refresh', validateBody(refreshSchema), controller.refresh);

// Protected endpoints — require a valid access token.
router.post('/logout', requireAuth, controller.logout);
router.get('/me', requireAuth, controller.me);

module.exports = router;
