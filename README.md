# core

Core backend API (Express + Supabase) for StockSense.

- **Live app:** https://stocksense.project.chamathkaushalya.com
- **Frontend:** https://github.com/KaushalyaBLC/stock-sense-frontend

## Setup.

```bash
npm install
cp .env.example .env   # fill in Supabase credentials
```

## Run locally

```bash
npm run dev     # http://localhost:5000
npm test        # node:test suite, no credentials or network needed
```

## Endpoints

### General
- `GET /` - service info
- `GET /health` - health check
- `GET /api/ping` - example route

### News (`/api/news`)

| Method | Path   | Auth        | Description                                                      |
|--------|--------|-------------|--------------------------------------------------------------------|
| GET    | `/top` | API key     | Scrape the Adaderana top-news page; insert **only new** articles |

`GET /api/news/top` fetches the top-news listing, batch-checks existing URLs in
one query, scrapes only the URLs not yet in `news_articles`, and inserts them.
Existing articles are ignored (never re-fetched or updated).

**Auth:** requires the `NEWS_API_KEY` secret, sent as either header:
- `x-api-key: <NEWS_API_KEY>`, or
- `Authorization: Bearer <NEWS_API_KEY>`

Missing/invalid key → `401 invalid_api_key`. Intended for a scheduled caller
(e.g. Upstash QStash running hourly).

**Upstash QStash schedule (hourly) - ACTIVE**

A QStash schedule is configured to call this endpoint every hour:

- Schedule ID: `scd_6PhSZZ78VozJ462vjYQDmBau9kQ7`
- Region endpoint: `https://qstash-us-east-1.upstash.io`
- Cron: `0 * * * *` (top of every hour)
- Destination: `https://core-stocksense-backend.vercel.app/api/news/top`
- Method: `GET`, forwards `x-api-key` (= `NEWS_API_KEY`), 2 retries

Recreate / change it with:
```bash
curl -X POST "https://qstash-us-east-1.upstash.io/v2/schedules/https://core-stocksense-backend.vercel.app/api/news/top" \
  -H "Authorization: Bearer $QSTASH_TOKEN" \
  -H "Upstash-Cron: 0 * * * *" \
  -H "Upstash-Method: GET" \
  -H "Upstash-Forward-x-api-key: $NEWS_API_KEY"
```
The `Upstash-Forward-*` prefix tells QStash to forward `x-api-key` to the
endpoint. Use the region endpoint (`qstash-us-east-1`) - the account lives in
`us-east-1`, not the default region. (Plain Upstash Redis has no scheduler -
QStash is the cron service.)

### Daily digest email (`POST /api/digest/send`)

Sends the CSE daily market digest (mood/summary + top signals + latest news,
same content as the dashboard overview) as an HTML email to every active
`digest_subscriptions` row. Users opt in via `POST /api/digest/subscribe`
(Bearer-auth) and can unsubscribe either in-app (`POST /api/digest/unsubscribe`)
or via the one-click link in the email itself (`GET /api/digest/unsubscribe-link`,
no login required).

**Auth:** requires `NEWS_API_KEY` (same machine-to-machine key as above), sent
the same way (`x-api-key` or `Authorization: Bearer`).

**Upstash QStash schedule (daily, 8am Asia/Colombo = 02:30 UTC) - set up once deployed:**

```bash
curl -X POST "https://qstash-us-east-1.upstash.io/v2/schedules/https://core-stocksense-backend.vercel.app/api/digest/send" \
  -H "Authorization: Bearer $QSTASH_TOKEN" \
  -H "Upstash-Cron: 30 2 * * *" \
  -H "Upstash-Method: POST" \
  -H "Upstash-Forward-x-api-key: $NEWS_API_KEY"
```

Requires `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS` (and optionally `SMTP_FROM`,
`DIGEST_UNSUBSCRIBE_SECRET`) set in the environment — see `.env.example`.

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

### Prices (`/api/prices`)

| Method | Path      | Auth    | Description                                              |
|--------|-----------|---------|-----------------------------------------------------------|
| POST   | `/update` | API key | Fetch & store latest daily OHLCV for all tracked tickers |

`POST /api/prices/update` updates `price_history` for the 22 tracked CSE tickers
from the atradsolutions chart API. **Incremental by default** - per ticker it
fetches only rows newer than the latest stored date; tickers with no data are
backfilled from the start of history. Per-ticker failures are reported, never
abort the run.

- Auth: same `NEWS_API_KEY` (`x-api-key` or Bearer).
- Query: `?full=true` re-fetches the entire history for every ticker.

**Response:**
```json
{
  "success": true,
  "mode": "incremental",
  "totalRows": 88,
  "tickersProcessed": 22,
  "tickersWithErrors": 0,
  "tickers": [{ "ticker": "JKH", "cseSymbol": "JKH.N0000", "status": "incremental", "rows": 4 }]
}
```
Per-ticker `status`: `incremental` | `backfill` | `up_to_date` | `error`.

### Analysis (`/api/analysis`) - full multi-agent CSE impact pipeline

Ported from the `research` service (same agent architecture). Runs a 7-agent
reasoning pipeline that turns a news article into ML-ready numeric features +
a human-readable decision trail, persisted to `news_impact_analysis`.

| Method | Path           | Auth    | Description                                                |
|--------|----------------|---------|-------------------------------------------------------------|
| POST   | `/:id`         | API key | Run the full pipeline on a `news_articles` row by id      |
| GET    | `/:articleId`  | -       | Retrieve saved analysis records for an article            |

`POST /api/analysis/:id` auth: same `NEWS_API_KEY` (`x-api-key` or Bearer) as
the scrape endpoint - it's expensive LLM work.
Body (optional): `{ "skip_novelty_check": boolean }` (defaults to `true` for a
single explicit re-analysis).

**Pipeline steps** (orchestrated in `analysis.orchestrator.js`):
1. Novelty check - skip duplicates early (exits if not novel)
2. Classification - 4-gate filter: does it affect the CSE? which sectors? (exits if not)
3. Macro context + Pinecone KB retrieval (parallel)
4. Deep impact - per-company chain-of-thought analysis, macro-enriched
5. Risk scoring - confidence, probability, risk level per company
6. Feature extraction - deterministic numeric ML vector (no LLM)
7. ML prediction - optional external predictor (non-fatal if unreachable)
8. Persist + mark article processed

**Dependencies / config:** Google Gemini (`GOOGLE_API_KEY` for embeddings) +
Vertex AI (LLM, via the `gen-lang-client-*.json` service-account key at the
project root - gitignored) + Pinecone (`PINECONE_API_KEY`, `PINECONE_INDEX`).
Optional `PREDICTOR_URL` for the ML predictor.

> The pipeline writes to the same shared Supabase `news_impact_analysis` table
> as the `research` service (upsert keyed on `article_id,ticker`).

#### RAG architecture (Company Knowledge Base retrieval)

Quick reference for where the retrieval-augmented generation logic lives (step 3
of the pipeline above) - corresponds to Section 3.3 ("Company Knowledge Base
and RAG Design") and Section 3.10 ("Vector Database Construction") of the
thesis:

| File | Role |
|------|------|
| `scripts/ingestNewsIndex.js` | Offline ingestion: chunks company research profiles and upserts their embeddings into the Pinecone index |
| `src/modules/analysis/utils/embed.js` | Generates embeddings (Google Gemini) for both KB profiles and incoming articles |
| `src/modules/analysis/utils/pinecone.js` | Pinecone client - `queryKB()` runs the top-K cosine similarity search |
| `src/modules/analysis/agents/newsClassifierAgent.js` | `retrieveRelatedCompanies()` - builds the query, queries the KB, dedupes matches per ticker |
| `src/modules/analysis/analysis.orchestrator.js` | Applies `SIMILARITY_THRESHOLD = 0.7` (cosine) to decide which KB matches count as reliable company attributions |
| `src/modules/analysis/utils/newsVector.js` | Upserts each processed article's own vector back into the index |

### Auth (`/api/auth`) - Supabase Auth, tokens returned in JSON body

| Method | Path        | Auth          | Body                              | Description                          |
|--------|-------------|---------------|-------------------------------------|---------------------------------------|
| POST   | `/signup`   | -             | `{ email, password, name? }`      | Register a new user                  |
| POST   | `/login`    | -             | `{ email, password }`             | Sign in, returns session tokens      |
| POST   | `/refresh`  | -             | `{ refresh_token }`               | Exchange refresh token for new tokens|
| POST   | `/logout`   | Bearer access | -                                 | Revoke the user's sessions (global)  |
| GET    | `/me`       | Bearer access | -                                 | Current user profile                 |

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
> returns `session: null` and `email_confirmation_required: true` - the user
> must confirm their email before `login` succeeds.

#### Best practices applied
- Input validation with **zod** (`400 validation_error` with field details)
- **Rate limiting** on all auth routes (10 req / 15 min / IP)
- Per-user **chat rate limits** (20 req / 10 min and 100 req / day, overridable with `CHAT_BURST_LIMIT` / `CHAT_DAILY_LIMIT`), stored in Upstash Redis so limits hold across serverless instances, with an in-memory fallback
- Automated tests (`npm test`) run in GitHub Actions on every push and PR, including end-to-end runs of the multi-agent analysis pipeline (real agents and feature engineering, with the LLM, vector store, database and predictor faked) and a contract check that the features sent to the predictor match the trained model's columns, and a check that the live price features (momentum, volatility, volume z-score) equal the training notebook's pandas output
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
