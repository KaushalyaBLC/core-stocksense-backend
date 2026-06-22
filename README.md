# core

Core backend API (Express + Supabase).

## Setup

```bash
npm install
cp .env.example .env   # fill in Supabase credentials
```

## Run locally

```bash
npm run dev     # http://localhost:3000
```

## Endpoints

### General
- `GET /` — service info
- `GET /health` — health check
- `GET /api/ping` — example route

### News (`/api/news`)

| Method | Path   | Auth        | Description                                                      |
|--------|--------|-------------|------------------------------------------------------------------|
| GET    | `/top` | API key     | Scrape the Adaderana top-news page; insert **only new** articles |

`GET /api/news/top` fetches the top-news listing, batch-checks existing URLs in
one query, scrapes only the URLs not yet in `news_articles`, and inserts them.
Existing articles are ignored (never re-fetched or updated).

**Auth:** requires the `NEWS_API_KEY` secret, sent as either header:
- `x-api-key: <NEWS_API_KEY>`, or
- `Authorization: Bearer <NEWS_API_KEY>`

Missing/invalid key → `401 invalid_api_key`. Intended for a scheduled caller
(e.g. Upstash QStash running hourly).

**Upstash QStash setup (hourly):**
```bash
curl -X POST "https://qstash.upstash.io/v2/schedules/https://<your-app>/api/news/top" \
  -H "Authorization: Bearer <QSTASH_TOKEN>" \
  -H "Upstash-Cron: 0 * * * *" \
  -H "Upstash-Method: GET" \
  -H "Upstash-Forward-x-api-key: <NEWS_API_KEY>"
```
The `Upstash-Forward-*` prefix tells QStash to forward `x-api-key` to your
endpoint. (Plain Upstash Redis has no scheduler — use QStash for cron.)

**Response:**
```json
{
  "success": true,
  "totalLinks": 16,        // article links found on the page
  "new": 12,               // newly inserted
  "skippedExisting": 2,    // already in DB, ignored
  "invalid": 2,            // unscrapeable / too short (e.g. social links)
  "inserted": [{ "url": "...", "title": "..." }]
}
```

### Auth (`/api/auth`) — Supabase Auth, tokens returned in JSON body

| Method | Path        | Auth          | Body                              | Description                          |
|--------|-------------|---------------|-----------------------------------|--------------------------------------|
| POST   | `/signup`   | —             | `{ email, password, name? }`      | Register a new user                  |
| POST   | `/login`    | —             | `{ email, password }`             | Sign in, returns session tokens      |
| POST   | `/refresh`  | —             | `{ refresh_token }`               | Exchange refresh token for new tokens|
| POST   | `/logout`   | Bearer access | —                                 | Revoke the user's sessions (global)  |
| GET    | `/me`       | Bearer access | —                                 | Current user profile                 |

**Auth header for protected routes:** `Authorization: Bearer <access_token>`

**Session shape** (returned by signup/login/refresh):
```json
{
  "user": { "id": "...", "email": "...", "name": "...", "created_at": "..." },
  "session": {
    "access_token": "...",
    "refresh_token": "...",
    "token_type": "bearer",
    "expires_in": 3600,
    "expires_at": 1782163545
  }
}
```

**Error shape** (all errors):
```json
{ "error": { "code": "invalid_credentials", "message": "Invalid email or password" } }
```

> **Note:** If email confirmation is enabled in the Supabase project, `signup`
> returns `session: null` and `email_confirmation_required: true` — the user
> must confirm their email before `login` succeeds.

#### Best practices applied
- Input validation with **zod** (`400 validation_error` with field details)
- **Rate limiting** on all auth routes (10 req / 15 min / IP)
- Centralized `ApiError` + error middleware (no internal leakage)
- Access-token verification middleware (`requireAuth`) for protected routes
- Per-request anon client for auth; service-role admin client kept server-side only
- `trust proxy` set for correct client IPs behind Vercel

## Structure

```
api/index.js                     # entry point (local server + Vercel handler)
src/app.js                       # Express app config + error handling
src/supabase.js                  # Supabase admin + per-request auth clients
src/routes/index.js              # mounts feature routers under /api
src/middleware/
  validate.js                    # zod body validation
  requireAuth.js                 # Bearer access-token guard
  rateLimit.js                   # auth rate limiter
src/utils/
  ApiError.js                    # typed HTTP errors
  asyncHandler.js                # async route error forwarding
src/modules/auth/
  auth.routes.js                 # route definitions
  auth.controller.js             # request/response handling
  auth.service.js                # Supabase Auth logic
  auth.schemas.js                # zod schemas
```
