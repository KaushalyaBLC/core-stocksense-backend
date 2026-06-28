const { TRACKED_TICKERS, getCseSymbol } = require('./cseTickers');
const { fetchPriceHistory } = require('./prices.fetcher');
const { upsertPriceHistory, getLatestPriceDate } = require('./prices.db');

const DAY_SECONDS = 24 * 60 * 60;
const DEFAULT_DELAY_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...args) => console.log(`[prices] ${new Date().toISOString()} -`, ...args);

/**
 * Update daily price history (up to now) for all tracked tickers.
 *
 * Incremental by default: for each ticker, fetch only rows after the latest
 * stored date. Tickers with no data are backfilled from the start of history.
 * `full=true` re-fetches the entire history for every ticker. Per-ticker
 * failures are captured and reported, never aborting the whole run.
 *
 * @param {{ full?: boolean, delayMs?: number }} [options]
 * @returns {Promise<{ mode, totalRows, tickersProcessed, tickersWithErrors, tickers }>}
 */
async function updateAllPrices(options = {}) {
  const { full = false, delayMs = DEFAULT_DELAY_MS } = options;
  const startedAt = Date.now();
  log(`Starting price update (${full ? 'full' : 'incremental'}) for ${TRACKED_TICKERS.length} ticker(s)`);

  let totalRows = 0;
  const results = [];

  for (const ticker of TRACKED_TICKERS) {
    const cseSymbol = getCseSymbol(ticker);

    try {
      const latestDate = full ? null : await getLatestPriceDate(ticker);

      let rows;
      let status;

      if (latestDate) {
        const from = Math.floor(new Date(latestDate).getTime() / 1000) + DAY_SECONDS;
        const to = Math.floor(Date.now() / 1000);

        if (from > to) {
          log(`${ticker} (${cseSymbol}) — up to date (latest: ${latestDate})`);
          results.push({ ticker, cseSymbol, status: 'up_to_date', rows: 0, latestDate });
          await sleep(delayMs);
          continue;
        }

        rows = await fetchPriceHistory(cseSymbol, { from, to });
        status = 'incremental';
        log(`${ticker} (${cseSymbol}) — incremental: ${rows.length} new row(s) since ${latestDate}`);
      } else {
        rows = await fetchPriceHistory(cseSymbol, { from: 0, to: Math.floor(Date.now() / 1000) });
        status = 'backfill';
        log(`${ticker} (${cseSymbol}) — backfill: ${rows.length} row(s)`);
      }

      // The fetcher derives its ticker from the CSE symbol (e.g. "LGL.N0000"
      // -> "LGL"), which can differ from our tracked ticker (e.g. "LGAZ").
      // Normalize to the tracked ticker so storage and lookups stay consistent
      // (otherwise such tickers backfill on every run and never converge).
      if (rows.length > 0) {
        const normalized = rows.map((r) => ({ ...r, ticker }));
        await upsertPriceHistory(normalized);
        totalRows += rows.length;
      }

      results.push({ ticker, cseSymbol, status, rows: rows.length });
    } catch (err) {
      log(`${ticker} (${cseSymbol}) — ERROR: ${err.message}`);
      results.push({ ticker, cseSymbol, status: 'error', rows: 0, error: err.message });
    }

    await sleep(delayMs);
  }

  const errors = results.filter((r) => r.status === 'error');
  log(
    `Done in ${Date.now() - startedAt}ms — ${totalRows} row(s) upserted across ` +
      `${results.length} ticker(s), ${errors.length} error(s)`
  );

  return {
    mode: full ? 'full' : 'incremental',
    totalRows,
    tickersProcessed: results.length,
    tickersWithErrors: errors.length,
    tickers: results,
  };
}

module.exports = { updateAllPrices };
