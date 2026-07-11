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
  if (!supabaseAdmin) {
    throw ApiError.internal('Auth admin client not configured');
  }

  // Create the user already email-confirmed (no confirmation step), then sign
  // them in immediately so signup returns a usable session. This is independent
  // of the project's "Confirm email" dashboard setting.
  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: name ? { name } : undefined,
  });

  if (createError) {
    // Admin API returns 422 (and a duplicate-ish message) for existing emails.
    if (
      createError.status === 422 ||
      /already.*(registered|exists)|duplicate/i.test(createError.message)
    ) {
      throw ApiError.conflict('Email is already registered', 'email_taken');
    }
    throw new ApiError(createError.status || 400, 'signup_failed', createError.message);
  }

  // Immediately sign in to mint a session for the new user.
  const client = createAuthClient();
  const { data: signin, error: signinError } = await client.auth.signInWithPassword({
    email,
    password,
  });

  if (signinError || !signin.session) {
    // User was created but sign-in failed — surface user without a session
    // rather than failing the whole signup.
    return {
      user: created.user ? toPublicUser(created.user) : null,
      session: null,
      email_confirmation_required: false,
    };
  }

  return {
    user: toPublicUser(signin.user),
    session: toSession(signin.session),
    email_confirmation_required: false,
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
