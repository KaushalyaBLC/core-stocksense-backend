const crypto = require('crypto');

const ApiError = require('../utils/ApiError');

/** Constant-time string compare that won't throw on length mismatch. */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Pulls the presented key from `x-api-key` or `Authorization: Bearer <key>`. */
function extractKey(req) {
  const headerKey = req.get('x-api-key');
  if (headerKey) return headerKey.trim();

  const auth = req.get('authorization') || '';
  const [scheme, token] = auth.split(' ');
  if (scheme === 'Bearer' && token) return token.trim();

  return null;
}

/**
 * Guards machine-to-machine endpoints with a shared secret from `envVar`
 * (default NEWS_API_KEY). Used for the Upstash cron -> /api/news/top call.
 */
function requireApiKey(envVar = 'NEWS_API_KEY') {
  return (req, res, next) => {
    const expected = process.env[envVar];
    if (!expected) {
      return next(ApiError.internal('API key not configured'));
    }

    const presented = extractKey(req);
    if (!presented || !safeEqual(presented, expected)) {
      return next(ApiError.unauthorized('Invalid or missing API key', 'invalid_api_key'));
    }

    next();
  };
}

module.exports = { requireApiKey };
