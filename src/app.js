require('dotenv').config();

const express = require('express');
const cors = require('cors');

const ApiError = require('./utils/ApiError');

const app = express();

// Behind Vercel/proxies - required for express-rate-limit to read the real client IP.
app.set('trust proxy', 1);

app.use(cors());
app.use(express.json());

// Health check
app.get('/', (req, res) => {
  res.json({ service: 'core', status: 'ok' });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Routes
app.use('/api', require('./routes'));

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
});

// Centralized error handler
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof ApiError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
  }

  // Unexpected error - log it, don't leak internals.
  console.error(err);
  const payload = { error: { code: 'internal_error', message: 'Internal server error' } };
  // Opt-in diagnostics (set DEBUG_ERRORS=1) - surfaces the real cause for debugging.
  if (process.env.DEBUG_ERRORS === '1') {
    payload.error.message = err.message || String(err);
    payload.error.stack = (err.stack || '').split('\n').slice(0, 6);
  }
  res.status(500).json(payload);
});

module.exports = app;
