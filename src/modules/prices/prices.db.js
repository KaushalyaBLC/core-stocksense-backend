const { supabaseAdmin } = require('../../supabase');

const TABLE = 'price_history';

/**
 * Upsert daily OHLCV rows into price_history (conflict on ticker,date).
 * @param {Array<{ ticker, date, open, high, low, close, volume }>} rows
 */
async function upsertPriceHistory(rows) {
  if (rows.length === 0) return;

  const { error } = await supabaseAdmin
    .from(TABLE)
    .upsert(rows, { onConflict: 'ticker,date' });

  if (error) throw new Error(`Failed to upsert price history: ${error.message}`);
}

/**
 * Most recent date we have price data for a ticker.
 * @param {string} ticker
 * @returns {Promise<string|null>} ISO date (YYYY-MM-DD) or null
 */
async function getLatestPriceDate(ticker) {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .select('date')
    .eq('ticker', ticker)
    .order('date', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw new Error(`Failed to fetch latest price date for ${ticker}: ${error.message}`);
  return data?.date ?? null;
}

/**
 * The last `limit` trading days for a ticker on or before `asOfDate`,
 * oldest first.
 * @param {string} ticker
 * @param {string} asOfDate ISO date (YYYY-MM-DD)
 * @param {number} limit
 * @returns {Promise<Array<{ date, close, volume }>>}
 */
async function getPriceHistoryUpTo(ticker, asOfDate, limit) {
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .select('date,close,volume')
    .eq('ticker', ticker)
    .lte('date', asOfDate)
    .order('date', { ascending: false })
    .limit(limit);

  if (error) throw new Error(`Failed to fetch price history for ${ticker}: ${error.message}`);
  return (data ?? []).reverse();
}

module.exports = { upsertPriceHistory, getLatestPriceDate, getPriceHistoryUpTo };
