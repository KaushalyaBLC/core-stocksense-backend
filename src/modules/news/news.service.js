const { supabaseAdmin } = require('../../supabase');
const ApiError = require('../../utils/ApiError');
const { fetchTopNewsLinks, scrapeArticle } = require('./news.scraper');

const TABLE = 'news_articles';
const CHUNK_SIZE = 5; // limit concurrent article fetches to avoid being blocked
const MIN_CONTENT_LENGTH = 50;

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
  if (!supabaseAdmin) {
    throw ApiError.internal('Database not configured');
  }

  // 1. Collect candidate article URLs from the top page.
  const links = await fetchTopNewsLinks();
  if (links.length === 0) {
    return { totalLinks: 0, new: 0, skippedExisting: 0, invalid: 0, inserted: [] };
  }

  // 2. Single batch lookup — which of these URLs already exist?
  const { data: existingRows, error: lookupError } = await supabaseAdmin
    .from(TABLE)
    .select('url')
    .in('url', links);

  if (lookupError) {
    throw ApiError.internal(`Lookup failed: ${lookupError.message}`);
  }

  const existing = new Set((existingRows || []).map((r) => r.url));
  const newLinks = links.filter((url) => !existing.has(url));
  const skippedExisting = links.length - newLinks.length;

  if (newLinks.length === 0) {
    return {
      totalLinks: links.length,
      new: 0,
      skippedExisting,
      invalid: 0,
      inserted: [],
    };
  }

  // 3. Scrape only the new URLs (bounded concurrency).
  const scraped = [];
  let invalid = 0;
  for (const group of chunk(newLinks, CHUNK_SIZE)) {
    const articles = await Promise.all(group.map((url) => scrapeArticle(url)));
    for (const a of articles) {
      if (!a || !a.title || !a.content || a.content.length < MIN_CONTENT_LENGTH) {
        invalid += 1;
        continue;
      }
      scraped.push({
        url: a.url,
        title: a.title,
        content: a.content,
        published_date: a.date || null,
        scraped_at: new Date().toISOString(),
      });
    }
  }

  if (scraped.length === 0) {
    return { totalLinks: links.length, new: 0, skippedExisting, invalid, inserted: [] };
  }

  // 4. Insert new rows only. ignoreDuplicates guards against races where a URL
  //    was inserted between our lookup and write — those are silently skipped.
  const { data: insertedRows, error: insertError } = await supabaseAdmin
    .from(TABLE)
    .upsert(scraped, { onConflict: 'url', ignoreDuplicates: true })
    .select('url, title');

  if (insertError) {
    throw ApiError.internal(`Insert failed: ${insertError.message}`);
  }

  const inserted = insertedRows || [];
  return {
    totalLinks: links.length,
    new: inserted.length,
    skippedExisting,
    invalid,
    inserted: inserted.map((r) => ({ url: r.url, title: r.title })),
  };
}

module.exports = { scrapeTopAndInsertNew };
