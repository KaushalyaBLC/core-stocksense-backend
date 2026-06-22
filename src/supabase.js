const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl) {
  console.warn('[supabase] SUPABASE_URL not set');
}

// Admin client — bypasses RLS. Use only on the server for privileged operations.
const supabaseAdmin =
  supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

if (!supabaseAdmin) {
  console.warn('[supabase] admin client not initialized — SUPABASE_SERVICE_ROLE_KEY missing');
}

/**
 * Creates a fresh anon-key client per request. Auth (GoTrue) calls run against
 * the anon key and must not share/persist session state across requests, so we
 * never reuse a single mutable client for sign-in/refresh flows.
 */
function createAuthClient() {
  if (!supabaseUrl || !anonKey) {
    throw new Error('Supabase auth client not configured (SUPABASE_URL / SUPABASE_ANON_KEY missing)');
  }
  return createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

module.exports = { supabaseAdmin, createAuthClient };
