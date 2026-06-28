const BASE_URL = 'https://charts.atradsolutions.com/atsweb/twchart';

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Fetch daily OHLCV history for a CSE symbol from the atradsolutions chart API.
 * The API requires both `from` and `to` (unix seconds).
 *
 * @param {string} cseSymbol e.g. "HAYL.N0000"
 * @param {Object} [options]
 * @param {number} [options.from] unix seconds (defaults to `to` - countBack days)
 * @param {number} [options.to] unix seconds (defaults to now)
 * @param {string} [options.resolution='1D']
 * @param {number} [options.countBack=330] used to derive `from` when not given
 * @returns {Promise<Array<{ ticker, date, open, high, low, close, volume }>>}
 */
async function fetchPriceHistory(cseSymbol, options = {}) {
  const { to = Math.floor(Date.now() / 1000), resolution = '1D', countBack = 330 } = options;
  const from = options.from ?? to - countBack * DAY_SECONDS;

  const params = new URLSearchParams({
    action: 'history',
    format: 'json',
    symbol: cseSymbol,
    from: String(from),
    to: String(to),
    resolution,
    firstDataRequest: 'true',
  });

  const response = await fetch(`${BASE_URL}?${params.toString()}`, {
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    throw new Error(`Price API request failed for ${cseSymbol}: HTTP ${response.status}`);
  }

  const data = await response.json();

  if (data.s === 'no_data') return [];
  if (data.s !== 'ok') {
    throw new Error(`Price API returned status "${data.s}" for ${cseSymbol}`);
  }

  const baseTicker = cseSymbol.split('.')[0];
  const rows = [];
  for (let i = 0; i < data.t.length; i++) {
    rows.push({
      ticker: baseTicker,
      date: new Date(data.t[i] * 1000).toISOString().slice(0, 10),
      open: data.o[i],
      high: data.h[i],
      low: data.l[i],
      close: data.c[i],
      volume: data.v[i],
    });
  }

  return rows;
}

module.exports = { fetchPriceHistory };
