-- Migration 002: daily digest email subscriptions
-- New table only - no changes to existing tables. Safe to run on production.
-- Apply via Supabase SQL editor (no migration tool wired up in this repo).

CREATE TABLE IF NOT EXISTS digest_subscriptions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz
);

-- sendDailyDigest() only needs active subscribers.
CREATE INDEX IF NOT EXISTS idx_digest_subscriptions_active
  ON digest_subscriptions (user_id)
  WHERE is_active = true;
