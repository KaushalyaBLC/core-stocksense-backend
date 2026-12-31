/**
 * Point-in-time price features for the ML predictor.
 *
 * These must match how the model was trained (research_ml/notebook.ipynb,
 * the "price_feats" cell), or the live model sees different inputs from the
 * ones it was evaluated on:
 *
 *   daily_return  = close.pct_change()
 *   mom_5d        = close.pct_change(5)
 *   mom_20d       = close.pct_change(20)
 *   vol_20d       = daily_return.rolling(20).std()          (sample std, ddof=1)
 *   volume_zscore = (volume - volume.rolling(60).mean()) / volume.rolling(60).std()
 *
 * taken from the last trading day on or before the article's publish date
 * (pd.merge_asof, direction="backward"). Rolling windows need a full window,
 * as pandas does by default, so a ticker with too little history gets null
 * for that feature rather than a value computed from fewer days.
 */

/** Trading days needed for the longest window (the 60-day volume window). */
const HISTORY_DAYS = 60;

function finiteOrNull(x) {
  return Number.isFinite(x) ? x : null;
}

function sampleStd(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  return { mean, std: Math.sqrt(variance) };
}

/**
 * @param {Array<{ date: string, close: number, volume: number }>} rows
 *   Daily rows for one ticker, oldest first, ending at the as-of day.
 * @returns {{ as_of: string|null, mom_5d: number|null, mom_20d: number|null, vol_20d: number|null, volume_zscore: number|null }}
 */
function computePriceFeatures(rows) {
  const n = rows?.length ?? 0;
  const empty = { as_of: null, mom_5d: null, mom_20d: null, vol_20d: null, volume_zscore: null };
  if (n === 0) return empty;

  const last = rows[n - 1];
  const close = rows.map((r) => Number(r.close));
  const pctChange = (i, k) => (i - k >= 0 ? finiteOrNull(close[i] / close[i - k] - 1) : null);

  let vol20d = null;
  if (n >= 21) {
    const returns = [];
    for (let i = n - 20; i < n; i++) returns.push(pctChange(i, 1));
    if (returns.every((r) => r !== null)) vol20d = finiteOrNull(sampleStd(returns).std);
  }

  let volumeZscore = null;
  if (n >= 60) {
    const volumes = rows.slice(-60).map((r) => Number(r.volume));
    if (volumes.every(Number.isFinite)) {
      const { mean, std } = sampleStd(volumes);
      volumeZscore = finiteOrNull((volumes[59] - mean) / std);
    }
  }

  return {
    as_of: last.date,
    mom_5d: pctChange(n - 1, 5),
    mom_20d: pctChange(n - 1, 20),
    vol_20d: vol20d,
    volume_zscore: volumeZscore,
  };
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * The calendar day an article was published, as YYYY-MM-DD.
 * Handles ISO strings (keeps their own date, as pandas does after dropping the
 * timezone) and the scrapers' "October, 26, 2026" style. Returns null when the
 * date is missing or unreadable.
 * @param {string|Date|null|undefined} published
 */
function publishedDay(published) {
  if (!published) return null;
  if (published instanceof Date) {
    return Number.isNaN(published.getTime()) ? null : published.toISOString().slice(0, 10);
  }
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(String(published).trim());
  if (iso) return iso[1];
  const d = new Date(String(published).replace(/,/g, ' '));
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

module.exports = { computePriceFeatures, publishedDay, HISTORY_DAYS };
