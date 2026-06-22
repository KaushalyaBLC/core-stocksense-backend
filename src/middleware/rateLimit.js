const rateLimit = require('express-rate-limit');

/**
 * Stricter limiter for auth endpoints to slow credential-stuffing / brute force.
 * 10 requests per 15 minutes per IP.
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'rate_limited', message: 'Too many attempts, please try again later' } },
});

module.exports = { authLimiter };
