const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');

/** Replaces a module in the require cache before anything loads it. */
function stubModule(request, exports) {
  const resolved = require.resolve(request, { paths: [SRC] });
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

/**
 * Loads the app with no real credentials: .env is not read, Redis is off and
 * Supabase accepts a single fake token.
 */
function loadApp({ chatService } = {}) {
  stubModule('dotenv', { config: () => ({}) });
  for (const key of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'NEWS_API_KEY', 'CHAT_BURST_LIMIT', 'CHAT_DAILY_LIMIT']) {
    delete process.env[key];
  }
  process.env.CHAT_BURST_LIMIT = '3';

  stubModule(path.join(SRC, 'supabase'), {
    supabaseAdmin: {
      auth: {
        getUser: async (token) =>
          token.startsWith('good-')
            ? { data: { user: { id: token.slice(5) } }, error: null }
            : { data: { user: null }, error: new Error('invalid') },
      },
    },
  });

  if (chatService) stubModule(path.join(SRC, 'modules', 'chat', 'chat.service'), chatService);

  return require(path.join(SRC, 'app'));
}

/** Starts the app on a random port and returns a fetch helper. */
async function startServer(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (urlPath, init = {}) => fetch(base + urlPath, init);
  return { server, request, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { loadApp, startServer, stubModule };
