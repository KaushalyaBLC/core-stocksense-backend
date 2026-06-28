/**
 * Tracked CSE tickers and their full board symbols for the atradsolutions
 * chart API (e.g. "HAYL" -> "HAYL.N0000"). Defaults to `${ticker}.N0000`.
 */
const TRACKED_TICKERS = [
  'JKH', 'HAYL', 'SHL', 'SUN',
  'COMB', 'SAMP', 'HNB', 'NTB', 'LFIN',
  'ASIR',
  'DIAL', 'SLTL',
  'CTC', 'LION', 'CARG',
  'AEL', 'TKYO',
  'DIMO',
  'LGAZ', 'LIOC',
  'HSIG',
  'TJL',
];

// Overrides for tickers whose CSE board symbol isn't `${ticker}.N0000`
const SYMBOL_OVERRIDES = {
  LGAZ: 'LGL.N0000', // Laugfs Gas PLC
};

function getCseSymbol(ticker) {
  return SYMBOL_OVERRIDES[ticker] ?? `${ticker}.N0000`;
}

module.exports = { TRACKED_TICKERS, getCseSymbol };
