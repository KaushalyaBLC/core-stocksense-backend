const { supabaseAdmin } = require('../../supabase');
const ApiError = require('../../utils/ApiError');
const { fetchTopNewsLinks, scrapeArticle } = require('./news.scraper');
const qstash = require('../../lib/qstash');

const TABLE = 'news_articles';
const CHUNK_SIZE = 5; // limit concurrent article fetches to avoid being blocked
const MIN_CONTENT_LENGTH = 50;

/** Prefixed, timestamped logger so news-scrape lines stand out in the logs. */
const log = (...args) => console.log(`[news] ${new Date().toISOString()} -`, ...args);
const warn = (...args) => console.warn(`[news] ${new Date().toISOString()} -`, ...args);

/** Splits an array into fixed-size chunks. */
function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Scrapes the top-news listing page and inserts ONLY articles whose URL is not
 * already in the database. Existing URLs are ignored (never re-fetched/updated).
 */
async function scrapeTopAndInsertNew() {
  const startedAt = Date.now();
  log('Starting top-news scrape run');

  if (!supabaseAdmin) {
    throw ApiError.internal('Database not configured');
  }

  // 1. Collect candidate article URLs from the top page.
  log('Fetching top-news listing page...');
  const links = await fetchTopNewsLinks();
  log(`Found ${links.length} candidate article link(s) on the top page`);
  if (links.length === 0) {
    warn('No links found on the top page - nothing to do');
    return { totalLinks: 0, new: 0, skippedExisting: 0, invalid: 0, inserted: [] };
  }

  // 2. Single batch lookup - which of these URLs already exist?
  log(`Checking which of the ${links.length} link(s) already exist in "${TABLE}"...`);
  const { data: existingRows, error: lookupError } = await supabaseAdmin
    .from(TABLE)
    .select('url')
    .in('url', links);

  if (lookupError) {
    warn(`Existing-URL lookup failed: ${lookupError.message}`);
    throw ApiError.internal(`Lookup failed: ${lookupError.message}`);
  }

  const existing = new Set((existingRows || []).map((r) => r.url));
  const newLinks = links.filter((url) => !existing.has(url));
  const skippedExisting = links.length - newLinks.length;
  log(`${skippedExisting} already in DB (ignored), ${newLinks.length} new to scrape`);

  if (newLinks.length === 0) {
    log(`Done in ${Date.now() - startedAt}ms - no new articles, nothing inserted`);
    return {
      totalLinks: links.length,
      new: 0,
      skippedExisting,
      invalid: 0,
      inserted: [],
    };
  }

  // 3. Scrape only the new URLs (bounded concurrency).
  const batches = chunk(newLinks, CHUNK_SIZE);
  log(`Scraping ${newLinks.length} new article(s) in ${batches.length} batch(es) of up to ${CHUNK_SIZE}...`);
  const scraped = [];
  let invalid = 0;
  let batchNo = 0;
  for (const group of batches) {
    batchNo += 1;
    log(`Batch ${batchNo}/${batches.length}: fetching ${group.length} article(s)`);
    const articles = await Promise.all(group.map((url) => scrapeArticle(url)));
    for (let i = 0; i < articles.length; i += 1) {
      const a = articles[i];
      const url = group[i];
      if (!a || !a.title || !a.content || a.content.length < MIN_CONTENT_LENGTH) {
        invalid += 1;
        warn(`Skipping invalid/empty article (no title or content < ${MIN_CONTENT_LENGTH} chars): ${url}`);
        continue;
      }
      log(`Scraped OK: "${a.title}"`);
      scraped.push({
        url: a.url,
        title: a.title,
        content: a.content,
        published_date: a.date || null,
        scraped_at: new Date().toISOString(),
      });
    }
  }
  log(`Scraping complete: ${scraped.length} valid, ${invalid} invalid/skipped`);

  if (scraped.length === 0) {
    log(`Done in ${Date.now() - startedAt}ms - no valid new articles to insert`);
    return { totalLinks: links.length, new: 0, skippedExisting, invalid, inserted: [] };
  }

  // 4. Insert new rows only. ignoreDuplicates guards against races where a URL
  //    was inserted between our lookup and write - those are silently skipped.
  log(`Inserting ${scraped.length} new article(s) into "${TABLE}"...`);
  const { data: insertedRows, error: insertError } = await supabaseAdmin
    .from(TABLE)
    .upsert(scraped, { onConflict: 'url', ignoreDuplicates: true })
    .select('id, url, title');

  if (insertError) {
    warn(`Insert failed: ${insertError.message}`);
    throw ApiError.internal(`Insert failed: ${insertError.message}`);
  }

  const inserted = insertedRows || [];
  if (inserted.length < scraped.length) {
    log(`${scraped.length - inserted.length} article(s) were inserted by a concurrent run (race) and skipped`);
  }

  // 5. Enqueue an analysis job per new article (QStash fan-out). Each becomes
  //    its own message so the pipeline processes/stores them asynchronously
  //    with independent retries - keeps this request fast and timeout-safe.
  let queued = { enqueued: 0, failed: 0, messageIds: [] };
  if (inserted.length > 0) {
    if (qstash.isConfigured()) {
      log(`Enqueueing ${inserted.length} article(s) for analysis...`);
      queued = await qstash.enqueueAnalysis(inserted.map((r) => r.id));
      log(`Enqueued ${queued.enqueued} analysis job(s)${queued.failed ? `, ${queued.failed} failed` : ''}`);
    } else {
      warn('QStash not configured (QSTASH_TOKEN / APP_BASE_URL) - skipping analysis enqueue');
    }
  }

  log(
    `Done in ${Date.now() - startedAt}ms - inserted ${inserted.length} new, ` +
      `ignored ${skippedExisting} existing, ${invalid} invalid (of ${links.length} total links)`
  );

  return {
    totalLinks: links.length,
    new: inserted.length,
    skippedExisting,
    invalid,
    queued: queued.enqueued,
    queueFailed: queued.failed,
    inserted: inserted.map((r) => ({ id: r.id, url: r.url, title: r.title })),
  };
}

module.exports = { scrapeTopAndInsertNew };
