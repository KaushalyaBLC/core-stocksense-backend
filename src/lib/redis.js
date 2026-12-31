const { Redis } = require('@upstash/redis');

/**
 * Upstash Redis client (REST — serverless-friendly). Optional: if the env vars
 * aren't set, all helpers no-op so the app keeps working without a cache.
 *
 * Env: UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN
 */
let client = null;
const url = process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN;

if (url && token) {
  client = new Redis({ url, token });
} else {
  console.warn('[redis] UPSTASH_REDIS_REST_* not set — caching disabled');
}

const isEnabled = () => client !== null;

/** Get a JSON value by key, or null on miss/error/disabled. */
async function getJson(key) {
  if (!client) return null;
  try {
    return await client.get(key); // @upstash/redis auto-deserializes JSON
  } catch (err) {
    console.warn(`[redis] get failed for ${key}: ${err.message}`);
    return null;
  }
}

/** Set a JSON value with TTL (seconds). Silently ignores errors. */
async function setJson(key, value, ttlSeconds) {
  if (!client) return;
  try {
    await client.set(key, value, { ex: ttlSeconds });
  } catch (err) {
    console.warn(`[redis] set failed for ${key}: ${err.message}`);
  }
}

/** Raw client (null when disabled), for callers that need other commands. */
const getClient = () => client;

module.exports = { isEnabled, getClient, getJson, setJson };
