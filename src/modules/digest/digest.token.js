const crypto = require('crypto');

/** Secret for signing one-click unsubscribe links. */
function getSecret() {
  const secret = process.env.DIGEST_UNSUBSCRIBE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('DIGEST_UNSUBSCRIBE_SECRET not configured');
  return secret;
}

function sign(userId) {
  return crypto.createHmac('sha256', getSecret()).update(userId).digest('base64url');
}

/** Builds a durable, login-free unsubscribe token for `userId`. */
function signUnsubscribeToken(userId) {
  return `${Buffer.from(userId, 'utf8').toString('base64url')}.${sign(userId)}`;
}

/** Verifies a token from an unsubscribe link and returns the embedded userId, or null. */
function verifyUnsubscribeToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;

  const [encodedId, signature] = token.split('.');
  let userId;
  try {
    userId = Buffer.from(encodedId, 'base64url').toString('utf8');
  } catch {
    return null;
  }

  const expected = sign(userId);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  return userId;
}

module.exports = { signUnsubscribeToken, verifyUnsubscribeToken };
