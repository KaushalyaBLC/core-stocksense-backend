/**
 * Minimal Upstash QStash publisher.
 *
 * Used to fan out a processing job per newly-scraped article: the scrape
 * endpoint enqueues each new article id, and QStash delivers it (with retries,
 * concurrency control, and survival across serverless timeouts) to
 * `${APP_BASE_URL}/api/analysis/:id`, which runs the full analysis pipeline.
 */

const QSTASH_URL = process.env.QSTASH_URL || 'https://qstash.upstash.io';
const QSTASH_TOKEN = process.env.QSTASH_TOKEN;
const APP_BASE_URL = process.env.APP_BASE_URL;
const NEWS_API_KEY = process.env.NEWS_API_KEY;

const DEFAULT_RETRIES = 2;

function isConfigured() {
  return Boolean(QSTASH_TOKEN && APP_BASE_URL);
}

/**
 * Publish a single message to QStash that will POST to `destPath` on this app.
 * Forwards the API key so the protected analysis endpoint accepts the call.
 *
 * @param {string} destPath  e.g. `/api/analysis/123`
 * @param {object} [opts]
 * @param {string} [opts.method='POST']
 * @param {object} [opts.body]    JSON body to forward
 * @param {number} [opts.retries]
 * @param {number} [opts.delaySeconds]  optional delay before delivery
 * @returns {Promise<{ messageId: string }>}
 */
async function publishToApp(destPath, opts = {}) {
  if (!isConfigured()) {
    throw new Error('QStash not configured (QSTASH_TOKEN / APP_BASE_URL missing)');
  }

  const { method = 'POST', body, retries = DEFAULT_RETRIES, delaySeconds } = opts;
  const destination = `${APP_BASE_URL.replace(/\/$/, '')}${destPath}`;

  const headers = {
    Authorization: `Bearer ${QSTASH_TOKEN}`,
    'Content-Type': 'application/json',
    'Upstash-Method': method,
    'Upstash-Retries': String(retries),
  };
  // Forward the app's API key to QStash, which relays it as `x-api-key`.
  if (NEWS_API_KEY) headers['Upstash-Forward-x-api-key'] = NEWS_API_KEY;
  if (delaySeconds) headers['Upstash-Delay'] = `${delaySeconds}s`;

  const res = await fetch(`${QSTASH_URL.replace(/\/$/, '')}/v2/publish/${destination}`, {
    method: 'POST',
    headers,
    body: body ? JSON.stringify(body) : '{}',
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`QStash publish failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Enqueue an analysis job for each article id. Each becomes its own QStash
 * message so failures retry independently. Returns per-id results; never throws
 * (enqueue failures are reported, not fatal to the caller).
 *
 * @param {number[]} articleIds
 * @returns {Promise<{ enqueued: number, failed: number, messageIds: string[] }>}
 */
async function enqueueAnalysis(articleIds) {
  const results = await Promise.allSettled(
    articleIds.map((id) =>
      publishToApp(`/api/analysis/${id}`, { body: { skip_novelty_check: false } })
    )
  );

  const messageIds = [];
  let failed = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      messageIds.push(r.value.messageId);
    } else {
      failed += 1;
      console.warn(`[qstash] failed to enqueue analysis for article ${articleIds[i]}: ${r.reason?.message}`);
    }
  });

  return { enqueued: messageIds.length, failed, messageIds };
}

module.exports = { publishToApp, enqueueAnalysis, isConfigured };
