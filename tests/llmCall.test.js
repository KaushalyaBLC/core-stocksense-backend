// Tests for the shared LLM wrapper: JSON parsing/repair and retry behaviour.
// The Google GenAI SDK is replaced, so no credentials or network are needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { stubModule } = require('./helpers');

let replies;
let calls;

class FakeGoogleGenAI {
  constructor() {
    this.models = {
      generateContent: async (req) => {
        calls.push(req);
        const next = replies.shift();
        if (next instanceof Error) throw next;
        return { text: next };
      },
    };
  }
}

stubModule('@google/genai', { GoogleGenAI: FakeGoogleGenAI });
delete process.env.GOOGLE_SERVICE_ACCOUNT_B64;

const { callLLMWithRetry } = require(path.join(__dirname, '..', 'src', 'modules', 'analysis', 'utils', 'llmCall'));

const realWarn = console.warn;
test.before(() => {
  console.warn = () => {};
});
test.after(() => {
  console.warn = realWarn;
});

test.beforeEach(() => {
  replies = [];
  calls = [];
});

const call = (opts = {}) =>
  callLLMWithRetry({ systemPrompt: 'SYSTEM', userContent: 'USER', baseDelayMs: 1, ...opts });

test('parses plain JSON and asks the model for JSON output', async () => {
  replies.push('{"affects_cse": true, "affected_sectors": ["Banks"]}');
  assert.deepEqual(await call(), { affects_cse: true, affected_sectors: ['Banks'] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].config.responseMimeType, 'application/json');
  assert.equal(calls[0].contents, 'SYSTEM\n\nUSER');
});

test('repairs JSON wrapped in a markdown fence', async () => {
  replies.push('Here you go:\n```json\n{"sentiment": "positive"}\n```');
  assert.deepEqual(await call(), { sentiment: 'positive' });
});

test('retries after malformed output and returns the next valid reply', async () => {
  replies.push('not json at all', '{"novelty_score": 0.4}');
  assert.deepEqual(await call(), { novelty_score: 0.4 });
  assert.equal(calls.length, 2);
});

test('retries transient API errors', async () => {
  replies.push(new Error('503 Service Unavailable'), '{"ok": true}');
  assert.deepEqual(await call(), { ok: true });
});

test('gives up after maxRetries with a clear error', async () => {
  replies.push('bad', 'still bad', 'bad again');
  await assert.rejects(call({ maxRetries: 2 }), /LLM call failed after 2 retries: Failed to parse LLM Response as JSON/);
  assert.equal(calls.length, 3, 'one attempt plus two retries');
});
