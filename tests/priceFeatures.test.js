// The live predictor must see the same price features the model was trained
// on. The expected values in fixtures/price-features-pandas.json come from the
// notebook's own pandas code (pct_change, rolling std, merge_asof backward)
// run on synthetic prices, so these tests compare JS against pandas.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { stubModule } = require('./helpers');
const FIXTURE = require('./fixtures/price-features-pandas.json');

const SRC = path.join(__dirname, '..', 'src');
const { computePriceFeatures, publishedDay, HISTORY_DAYS } = require(path.join(SRC, 'modules', 'prices', 'priceFeatures'));

const FEATURES = ['mom_5d', 'mom_20d', 'vol_20d', 'volume_zscore'];

/** What prices.db.getPriceHistoryUpTo returns: the last `limit` rows on or before the day, oldest first. */
function historyUpTo(ticker, asOf, limit) {
  return FIXTURE.tickers[ticker].filter((r) => r.date <= asOf).slice(-limit);
}

function assertMatchesPandas(actual, expected, label) {
  for (const f of FEATURES) {
    if (expected[f] === null) {
      assert.equal(actual[f], null, `${label} ${f}: pandas gives NaN`);
    } else {
      assert.ok(Math.abs(actual[f] - expected[f]) < 1e-9, `${label} ${f}: ${actual[f]} vs pandas ${expected[f]}`);
    }
  }
}

for (const c of FIXTURE.cases) {
  test(`matches pandas for ${c.ticker} published ${c.published}`, () => {
    const actual = computePriceFeatures(historyUpTo(c.ticker, c.published, HISTORY_DAYS));
    assert.equal(actual.as_of, c.as_of);
    assertMatchesPandas(actual, c, `${c.ticker}@${c.published}`);
  });
}

test('a 60-day window holds enough history for every feature', () => {
  // Same answer from 60 rows as from the whole series.
  const all = FIXTURE.tickers.LONG.filter((r) => r.date <= '2026-07-17');
  const windowed = computePriceFeatures(all.slice(-HISTORY_DAYS));
  const full = computePriceFeatures(all);
  for (const f of FEATURES) assert.ok(Math.abs(windowed[f] - full[f]) < 1e-12, f);
});

test('flat volume or a zero close gives null, not Infinity or NaN', () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ date: `d${i}`, close: i === 54 ? 0 : 10, volume: 500 }));
  const out = computePriceFeatures(rows);
  assert.equal(out.volume_zscore, null);
  assert.equal(out.mom_5d, null);
  assert.equal(out.vol_20d, null);
  assert.equal(computePriceFeatures([]).as_of, null);
});

test('publishedDay reads the formats stored in news_articles', () => {
  assert.equal(publishedDay('October, 26, 2026'), '2026-10-26');
  assert.equal(publishedDay('2026-05-16'), '2026-05-16');
  assert.equal(publishedDay('2026-05-16T23:30:00+05:30'), '2026-05-16');
  assert.equal(publishedDay(new Date('2026-05-16T10:00:00Z')), '2026-05-16');
  assert.equal(publishedDay('not a date'), null);
  assert.equal(publishedDay(null), null);
});

test('getPriceContexts looks up each ticker once as of the publish day and survives a failing ticker', async () => {
  const calls = [];
  stubModule(path.join(SRC, 'modules', 'prices', 'prices.db'), {
    getPriceHistoryUpTo: async (ticker, asOf, limit) => {
      calls.push([ticker, asOf, limit]);
      if (ticker === 'BROKEN') throw new Error('timeout');
      return historyUpTo(ticker, asOf, limit);
    },
  });
  const { getPriceContexts } = require(path.join(SRC, 'modules', 'analysis', 'utils', 'priceContext'));

  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const ctx = await getPriceContexts(['LONG', 'LONG', 'MID', 'BROKEN', null], 'May, 16, 2026');
    assert.deepEqual(calls.map((c) => c[0]).sort(), ['BROKEN', 'LONG', 'MID']);
    assert.ok(calls.every(([, asOf, limit]) => asOf === '2026-05-16' && limit === HISTORY_DAYS));
    assert.equal(ctx.BROKEN, null);
    assertMatchesPandas(ctx.LONG, FIXTURE.cases.find((c) => c.ticker === 'LONG' && c.published === '2026-05-16'), 'LONG');

    calls.length = 0;
    await getPriceContexts(['LONG'], null, new Date('2026-07-20T12:00:00Z'));
    assert.equal(calls[0][1], '2026-07-20', 'no publish date falls back to today');
  } finally {
    console.warn = realWarn;
  }
});
