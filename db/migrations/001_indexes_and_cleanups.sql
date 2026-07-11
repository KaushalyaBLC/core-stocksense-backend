-- Migration 001: performance indexes + safe cleanups
-- Target tables: news_articles (~25k rows), news_impact_analysis (~16k rows)
-- Applied to production 2026-06-23 via Supabase Management API.
--
-- Safe to run on production: only adds indexes, drops a 100%-null column,
-- and adds a foreign key. No data rewrites. Idempotent (IF NOT EXISTS guards).
--
-- NOTE: news_impact_analysis is SHARED with the `research` service, which had
-- already created these indexes: idx_analysis_article_id, idx_analysis_analyzed_at,
-- idx_analysis_confidence, idx_analysis_ml_features_exists, idx_analysis_ticker,
-- uq_article_ticker (the upsert conflict target). This migration therefore only
-- adds what was actually MISSING and avoids duplicating them.

-- ─────────────────────────────────────────────────────────────────────────────
-- news_articles indexes
-- ─────────────────────────────────────────────────────────────────────────────

-- Dedup lookups: scraper does .in('url', [...]) on every run.
CREATE UNIQUE INDEX IF NOT EXISTS idx_news_articles_url
  ON news_articles (url);

-- getUnprocessedArticles: WHERE processed = false ORDER BY scraped_at ASC.
-- Partial index keeps it tiny (only the unprocessed rows) and covers the sort.
CREATE INDEX IF NOT EXISTS idx_news_articles_unprocessed
  ON news_articles (scraped_at)
  WHERE processed = false;

-- ─────────────────────────────────────────────────────────────────────────────
-- news_impact_analysis indexes (only the one not already covered by `research`)
-- ─────────────────────────────────────────────────────────────────────────────

-- getAnalysisByTicker: WHERE ticker = ? ORDER BY analyzed_at DESC.
-- Composite (ticker, analyzed_at DESC) covers BOTH the filter and the sort,
-- improving on the pre-existing single-column idx_analysis_ticker.
-- Partial (ticker IS NOT NULL) skips the ~7.3k article-level rows with no ticker.
CREATE INDEX IF NOT EXISTS idx_nia_ticker_analyzed
  ON news_impact_analysis (ticker, analyzed_at DESC)
  WHERE ticker IS NOT NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- Safe cleanups
-- ─────────────────────────────────────────────────────────────────────────────

-- `industry` is 100% NULL across all 15,988 rows - never populated. Drop it.
ALTER TABLE news_impact_analysis
  DROP COLUMN IF EXISTS industry;

-- Referential integrity: every analysis row should point to a real article.
-- ON DELETE CASCADE so deleting an article cleans up its analysis rows.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_nia_article'
  ) THEN
    ALTER TABLE news_impact_analysis
      ADD CONSTRAINT fk_nia_article
      FOREIGN KEY (article_id) REFERENCES news_articles (id) ON DELETE CASCADE;
  END IF;
END $$;
