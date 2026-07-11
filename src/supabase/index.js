/**
 * Supabase namespace - single import surface for the clients.
 *
 *   const { supabaseAdmin, createAuthClient } = require('../supabase');
 */
const { supabaseAdmin, createAuthClient } = require('./client');

module.exports = { supabaseAdmin, createAuthClient };
