const { getPriceHistoryUpTo } = require('../../prices/prices.db');
const { computePriceFeatures, publishedDay, HISTORY_DAYS } = require('../../prices/priceFeatures');

/**
 * Price features for each ticker as of the article's publish day, keyed by
 * ticker. A ticker whose prices cannot be read maps to null; the predictor
 * then treats its price features as missing. Never throws.
 *
 * @param {string[]} tickers
 * @param {string|Date|null} published article.published_date
 * @param {Date} [now] used when the article has no readable publish date
 * @returns {Promise<Record<string, ReturnType<typeof computePriceFeatures>|null>>}
 */
async function getPriceContexts(tickers, published, now = new Date()) {
  const asOf = publishedDay(published) ?? now.toISOString().slice(0, 10);
  const unique = [...new Set(tickers.filter(Boolean))];

  const entries = await Promise.all(
    unique.map(async (ticker) => {
      try {
        const rows = await getPriceHistoryUpTo(ticker, asOf, HISTORY_DAYS);
        return [ticker, computePriceFeatures(rows)];
      } catch (err) {
        console.warn(`[analysis][prices] ${ticker}: ${err.message}. Price features left empty.`);
        return [ticker, null];
      }
    })
  );

  return Object.fromEntries(entries);
}

module.exports = { getPriceContexts };
