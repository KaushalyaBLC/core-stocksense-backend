const db = require('./digest.db');
const marketService = require('../market/market.service');
const { sendMail } = require('../../lib/mailer');
const { renderDigestEmail } = require('./digest.email');
const { signUnsubscribeToken } = require('./digest.token');

const SEND_CONCURRENCY = 5;

async function subscribe(user) {
  await db.upsertSubscription(user.id, user.email);
  return { subscribed: true };
}

async function unsubscribe(userId) {
  await db.deactivateSubscription(userId);
  return { subscribed: false };
}

async function unsubscribeByToken(userId) {
  await db.deactivateSubscription(userId);
}

async function getStatus(userId) {
  const sub = await db.getSubscription(userId);
  return { subscribed: Boolean(sub?.is_active) };
}

function unsubscribeUrlFor(userId) {
  const base = process.env.APP_BASE_URL || '';
  return `${base}/api/digest/unsubscribe-link?token=${signUnsubscribeToken(userId)}`;
}

/** Sends the daily digest to every active subscriber. Content is shared across recipients. */
async function sendDailyDigest() {
  const subscribers = await db.getActiveSubscribers();
  if (subscribers.length === 0) return { sent: 0, failed: 0 };

  const overview = await marketService.getOverview();
  const subject = `📈 CSE Daily Digest — ${overview.brief?.mood || 'Market Update'}`;

  let sent = 0;
  let failed = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < subscribers.length; i += SEND_CONCURRENCY) {
    const batch = subscribers.slice(i, i + SEND_CONCURRENCY);
    await Promise.all(
      batch.map(async (sub) => {
        try {
          const html = renderDigestEmail({
            brief: overview.brief,
            top_positive: overview.top_positive,
            top_negative: overview.top_negative,
            latest_news: overview.latest_news,
            unsubscribeUrl: unsubscribeUrlFor(sub.user_id),
          });
          await sendMail({ to: sub.email, subject, html });
          await db.markSent(sub.user_id, now);
          sent++;
        } catch (err) {
          console.error(`[digest] Failed to send to ${sub.email}: ${err.message}`);
          failed++;
        }
      }),
    );
  }

  return { sent, failed };
}

module.exports = { subscribe, unsubscribe, unsubscribeByToken, getStatus, sendDailyDigest };
