const { supabaseAdmin } = require('../supabase');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');

/** Extracts a Bearer token from the Authorization header. */
function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  return token.trim();
}

/**
 * Verifies the access token with Supabase and attaches `req.user` and
 * `req.accessToken`. Rejects with 401 if missing/invalid/expired.
 */
const requireAuth = asyncHandler(async (req, res, next) => {
  const token = getBearerToken(req);
  if (!token) {
    throw ApiError.unauthorized('Missing Bearer token', 'missing_token');
  }
  if (!supabaseAdmin) {
    throw ApiError.internal('Auth not configured');
  }

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) {
    throw ApiError.unauthorized('Invalid or expired token', 'invalid_token');
  }

  req.user = data.user;
  req.accessToken = token;
  next();
});

module.exports = { requireAuth, getBearerToken };
