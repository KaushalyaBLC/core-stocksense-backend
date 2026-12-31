const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const { getClient } = require('../lib/redis');

const RATE_LIMITED = { error: { code: 'rate_limited', message: 'Too many requests, please try again later' } };

// INCR the key, set its expiry on the first hit, and return [hits, ms until reset].
const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return {hits, ttl}
`;

/**
 * express-rate-limit store backed by Upstash Redis, so limits hold across
 * serverless instances. Only used when Redis is configured.
 */
class UpstashStore {
  constructor(client, prefix) {
    this.client = client;
    this.prefix = prefix;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  key(k) {
    return `${this.prefix}${k}`;
  }

  async increment(k) {
    const [totalHits, ttl] = await this.client.eval(INCREMENT_SCRIPT, [this.key(k)], [String(this.windowMs)]);
    return { totalHits: Number(totalHits), resetTime: new Date(Date.now() + Number(ttl)) };
  }

  async decrement(k) {
    await this.client.decr(this.key(k));
  }

  async resetKey(k) {
    await this.client.del(this.key(k));
  }
}

/** Builds a limiter that uses Redis when available and memory otherwise. */
function createLimiter({ name, windowMs, limit, keyGenerator }) {
  const client = getClient();
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: RATE_LIMITED,
    // If Redis is down, let the request through rather than failing it.
    passOnStoreError: true,
    ...(keyGenerator ? { keyGenerator } : {}),
    ...(client ? { store: new UpstashStore(client, `rl:${name}:`) } : {}),
  });
}

/** Key by signed-in user when known, else by client IP. */
const userOrIpKey = (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${ipKeyGenerator(req.ip)}`);

/**
 * Stricter limiter for auth endpoints to slow credential-stuffing / brute force.
 * 10 requests per 15 minutes per IP.
 */
const authLimiter = createLimiter({ name: 'auth', windowMs: 15 * 60 * 1000, limit: 10 });

/**
 * Chat calls hit paid LLM and vector APIs, so cap them per user:
 * a short burst window plus a daily ceiling. Must run after requireAuth.
 */
const chatBurstLimiter = createLimiter({
  name: 'chat-burst',
  windowMs: 10 * 60 * 1000,
  limit: Number(process.env.CHAT_BURST_LIMIT) || 20,
  keyGenerator: userOrIpKey,
});

const chatDailyLimiter = createLimiter({
  name: 'chat-daily',
  windowMs: 24 * 60 * 60 * 1000,
  limit: Number(process.env.CHAT_DAILY_LIMIT) || 100,
  keyGenerator: userOrIpKey,
});

module.exports = { authLimiter, chatBurstLimiter, chatDailyLimiter, UpstashStore, createLimiter };
