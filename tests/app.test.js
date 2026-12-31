const test = require('node:test');
const assert = require('node:assert/strict');

const { loadApp, startServer } = require('./helpers');

const calls = [];
const app = loadApp({
  chatService: {
    generalChat: async (args) => {
      calls.push(args);
      return { answer: 'stub answer', sources: [] };
    },
    newsChat: async () => ({ answer: 'news' }),
    companyChat: async () => ({ answer: 'company' }),
  },
});

let ctx;
test.before(async () => {
  ctx = await startServer(app);
});
test.after(() => ctx.close());

const postChat = (token, body = { message: 'hello' }) =>
  ctx.request('/api/chat/general', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

test('health endpoints respond', async () => {
  const root = await ctx.request('/');
  assert.equal(root.status, 200);
  assert.deepEqual(await root.json(), { service: 'core', status: 'ok' });

  const health = await ctx.request('/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');

  const ping = await ctx.request('/api/ping');
  assert.deepEqual(await ping.json(), { pong: true });
});

test('unknown routes return the JSON 404 shape', async () => {
  const res = await ctx.request('/api/does-not-exist');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: { code: 'not_found', message: 'Not found' } });
});

test('chat requires a Bearer token', async () => {
  const res = await postChat(null);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, 'missing_token');
});

test('chat rejects an invalid token', async () => {
  const res = await postChat('bad-token');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, 'invalid_token');
});

test('market routes require a Bearer token', async () => {
  const res = await ctx.request('/api/market/sectors');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, 'missing_token');
});

test('chat validates the message', async () => {
  const res = await postChat('good-validator', { message: '   ' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'missing_message');
});

test('chat returns the service answer for a signed-in user', async () => {
  const res = await postChat('good-alice', { message: 'What moved today?' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { data: { answer: 'stub answer', sources: [] } });
  assert.equal(calls.at(-1).message, 'What moved today?');
});

test('chat is rate limited per user', async () => {
  // CHAT_BURST_LIMIT is 3 in the test setup.
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await postChat('good-bob')).status, 200);
  }
  const limited = await postChat('good-bob');
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, 'rate_limited');
  assert.ok(limited.headers.get('ratelimit-policy'));

  // A different user still has their own budget.
  assert.equal((await postChat('good-carol')).status, 200);
});

test('the news cron endpoint refuses calls when no API key is configured', async () => {
  const res = await ctx.request('/api/news/top', { headers: { 'x-api-key': 'anything' } });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.code, 'internal_error');
});
