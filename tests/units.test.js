const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const { requireApiKey } = require(path.join(SRC, 'middleware', 'requireApiKey'));
const { normalizeUrl } = require(path.join(SRC, 'modules', 'news', 'news.scraper'));
const { signUnsubscribeToken, verifyUnsubscribeToken } = require(path.join(SRC, 'modules', 'digest', 'digest.token'));
const features = require(path.join(SRC, 'modules', 'analysis', 'agents', 'featureEngineerAgent'));
const { UpstashStore } = require(path.join(SRC, 'middleware', 'rateLimit'));

/** Runs a middleware against a fake request and returns what it passed to next(). */
function runMiddleware(mw, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { get: (name) => lower[name.toLowerCase()] };
  let result;
  mw(req, {}, (err) => {
    result = err ?? 'ok';
  });
  return result;
}

test('requireApiKey accepts the key from x-api-key or Bearer', () => {
  process.env.TEST_API_KEY = 'secret-123';
  const mw = requireApiKey('TEST_API_KEY');
  assert.equal(runMiddleware(mw, { 'x-api-key': 'secret-123' }), 'ok');
  assert.equal(runMiddleware(mw, { authorization: 'Bearer secret-123' }), 'ok');
});

test('requireApiKey rejects a missing or wrong key', () => {
  process.env.TEST_API_KEY = 'secret-123';
  const mw = requireApiKey('TEST_API_KEY');
  for (const headers of [{}, { 'x-api-key': 'wrong' }, { 'x-api-key': 'secret-1234' }, { authorization: 'Basic secret-123' }]) {
    const err = runMiddleware(mw, headers);
    assert.equal(err.status, 401);
    assert.equal(err.code, 'invalid_api_key');
  }
});

test('requireApiKey fails closed when the key is not configured', () => {
  delete process.env.UNSET_API_KEY;
  const err = runMiddleware(requireApiKey('UNSET_API_KEY'), { 'x-api-key': 'anything' });
  assert.equal(err.status, 500);
});

test('normalizeUrl strips query, hash and trailing slash', () => {
  assert.equal(normalizeUrl('https://site.lk/a/b/?utm=1#top'), 'https://site.lk/a/b');
  assert.equal(normalizeUrl('https://site.lk/a/b/'), 'https://site.lk/a/b');
  assert.equal(normalizeUrl('https://site.lk/a/b'), 'https://site.lk/a/b');
});

test('unsubscribe tokens round-trip and reject tampering', () => {
  process.env.DIGEST_UNSUBSCRIBE_SECRET = 'test-secret';
  const userId = '5f0c1d2e-aaaa-bbbb-cccc-1234567890ab';
  const token = signUnsubscribeToken(userId);
  assert.equal(verifyUnsubscribeToken(token), userId);

  const [encoded, sig] = token.split('.');
  const otherId = Buffer.from('someone-else', 'utf8').toString('base64url');
  assert.equal(verifyUnsubscribeToken(`${otherId}.${sig}`), null);
  assert.equal(verifyUnsubscribeToken(`${encoded}.${sig.slice(0, -1)}x`), null);
  assert.equal(verifyUnsubscribeToken('no-dot'), null);
  assert.equal(verifyUnsubscribeToken(''), null);
  assert.equal(verifyUnsubscribeToken(null), null);

  process.env.DIGEST_UNSUBSCRIBE_SECRET = 'rotated-secret';
  assert.equal(verifyUnsubscribeToken(token), null);
});

test('feature maps keep their ordering', () => {
  assert.ok(features.MAGNITUDE_MAP.High > features.MAGNITUDE_MAP.Medium);
  assert.ok(features.MAGNITUDE_MAP.Medium > features.MAGNITUDE_MAP.Low);
  assert.ok(features.RISK_LEVEL_MAP.Critical > features.RISK_LEVEL_MAP.Low);
  assert.ok(features.MARKET_PHASE_MAP['Risk-On'] > features.MARKET_PHASE_MAP['Risk-Off']);
});

test('extractAllFeatures returns one article-level row when no companies matched', () => {
  const rows = features.extractAllFeatures({
    article: { id: 'a1', published_date: '2026-01-02' },
    classification: {},
    macroContext: null,
    novelty: {},
    scoredAnalyses: [],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._article_id, 'a1');
  assert.equal(rows[0]._ticker, null);
  assert.equal(rows[0]._published_date, '2026-01-02');
  for (const key of ['composite_impact_score', 'novelty_weighted_signal', 'macro_adjusted_magnitude']) {
    assert.equal(typeof rows[0][key], 'number', key);
    assert.ok(Number.isFinite(rows[0][key]), key);
  }
});

test('UpstashStore increments through a Lua script and resets keys', async () => {
  const seen = [];
  const fakeClient = {
    eval: async (script, keys, args) => {
      seen.push({ script, keys, args });
      return [2, 5000];
    },
    decr: async (key) => seen.push({ decr: key }),
    del: async (key) => seen.push({ del: key }),
  };
  const store = new UpstashStore(fakeClient, 'rl:test:');
  store.init({ windowMs: 60000 });

  const before = Date.now();
  const { totalHits, resetTime } = await store.increment('user:1');
  assert.equal(totalHits, 2);
  assert.ok(resetTime.getTime() >= before + 5000);
  assert.deepEqual(seen[0].keys, ['rl:test:user:1']);
  assert.deepEqual(seen[0].args, ['60000']);
  assert.match(seen[0].script, /INCR/);

  await store.decrement('user:1');
  await store.resetKey('user:1');
  assert.deepEqual(seen.slice(1), [{ decr: 'rl:test:user:1' }, { del: 'rl:test:user:1' }]);
});
