const { supabaseAdmin } = require('../../supabase');

const TABLE = 'digest_subscriptions';

/** Creates or reactivates a subscription for a user. */
async function upsertSubscription(userId, email) {
  const { error } = await supabaseAdmin
    .from(TABLE)
    .upsert(
      { user_id: userId, email, is_active: true, updated_at: new Date().toISOString() },
      { onConflict: 'user_id' },
    );

  if (error) throw new Error(`Failed to subscribe: ${error.message}`);
}

/** Deactivates a subscription (soft opt-out, row kept for history). */
async function deactivateSubscription(userId) {
  const { error } = await supabaseAdmin
    .from(TABLE)
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('user_id', userId);

  if (error) throw new Error(`Failed to unsubscribe: ${error.message}`);
}

async function getSubscription(userId) {
  const { data, error } = await supabaseAdmin.from(TABLE).select('*').eq('user_id', userId).maybeSingle();

  if (error) throw new Error(`Failed to fetch subscription: ${error.message}`);
  return data || null;
}

/** All active subscribers, paginated (for the daily send job). */
async function getActiveSubscribers({ pageSize = 500 } = {}) {
  const all = [];
  let from = 0;

  for (;;) {
    const { data, error } = await supabaseAdmin
      .from(TABLE)
      .select('user_id, email')
      .eq('is_active', true)
      .range(from, from + pageSize - 1);

    if (error) throw new Error(`Failed to fetch subscribers: ${error.message}`);
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }

  return all;
}

async function markSent(userId, timestampIso) {
  const { error } = await supabaseAdmin
    .from(TABLE)
    .update({ last_sent_at: timestampIso })
    .eq('user_id', userId);

  if (error) throw new Error(`Failed to update last_sent_at: ${error.message}`);
}

module.exports = { upsertSubscription, deactivateSubscription, getSubscription, getActiveSubscribers, markSent };
