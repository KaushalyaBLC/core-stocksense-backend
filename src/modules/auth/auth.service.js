const { createAuthClient, supabaseAdmin } = require('../../supabase');
const ApiError = require('../../utils/ApiError');

/** Shapes a Supabase session into the token payload we return to clients. */
function toSession(session) {
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    token_type: session.token_type,
    expires_in: session.expires_in,
    expires_at: session.expires_at,
  };
}

/** Strips a Supabase user down to safe public fields. */
function toPublicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.user_metadata?.name ?? null,
    created_at: user.created_at,
  };
}

async function signup({ email, password, name }) {
  const client = createAuthClient();
  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: { data: name ? { name } : undefined },
  });

  if (error) {
    // GoTrue returns 422 for already-registered emails.
    if (error.status === 422 || /already registered/i.test(error.message)) {
      throw ApiError.conflict('Email is already registered', 'email_taken');
    }
    throw new ApiError(error.status || 400, 'signup_failed', error.message);
  }

  // When email confirmation is enabled, session is null until the user confirms.
  return {
    user: data.user ? toPublicUser(data.user) : null,
    session: data.session ? toSession(data.session) : null,
    email_confirmation_required: !data.session,
  };
}

async function login({ email, password }) {
  const client = createAuthClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });

  if (error) {
    throw ApiError.unauthorized('Invalid email or password', 'invalid_credentials');
  }

  return {
    user: toPublicUser(data.user),
    session: toSession(data.session),
  };
}

async function refresh({ refresh_token }) {
  const client = createAuthClient();
  const { data, error } = await client.auth.refreshSession({ refresh_token });

  if (error || !data.session) {
    throw ApiError.unauthorized('Invalid or expired refresh token', 'invalid_refresh_token');
  }

  return {
    user: data.user ? toPublicUser(data.user) : null,
    session: toSession(data.session),
  };
}

/**
 * Revokes the user's sessions. Uses the admin client to sign the user out
 * server-side (invalidating refresh tokens) given their access token.
 */
async function logout({ accessToken }) {
  if (!supabaseAdmin) {
    throw ApiError.internal('Auth admin client not configured');
  }
  // Revoke all refresh tokens for the user behind this access token.
  const { error } = await supabaseAdmin.auth.admin.signOut(accessToken, 'global');
  if (error && error.status !== 404) {
    throw new ApiError(error.status || 400, 'logout_failed', error.message);
  }
  return { success: true };
}

module.exports = { signup, login, refresh, logout, toPublicUser };
