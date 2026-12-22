import type { APIResponse } from '@playwright/test';
import { DEFAULT_TICKERS, apiTrade, expect, getPortfolio, readStream, test } from './helpers';

async function expectError(response: APIResponse, status: number, error: string | RegExp) {
  expect(response.status()).toBe(status);
  const body = await response.json();
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error).toMatch(error);
}

test('health check', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});

test('price stream sends one batch with every tracked ticker', async ({ baseURL }) => {
  const { contentType, text, prices } = await readStream(baseURL!);
  expect(contentType).toContain('text/event-stream');
  expect(text).toMatch(/^retry: ?1000\n/);
  expect(Object.keys(prices).sort()).toEqual([...DEFAULT_TICKERS].sort());

  for (const [ticker, update] of Object.entries(prices)) {
    expect(update).toEqual({
      ticker,
      price: expect.any(Number),
      previous_price: expect.any(Number),
      open_price: expect.any(Number),
      timestamp: expect.any(Number),
      change: expect.any(Number),
      change_percent: expect.any(Number),
      day_change: expect.any(Number),
      day_change_percent: expect.any(Number),
      direction: expect.stringMatching(/^(up|down|flat)$/),
    });
    const { price, open_price, day_change_percent } = update as Record<string, number>;
    expect(day_change_percent).toBeCloseTo((100 * (price - open_price)) / open_price, 1);
  }
});

test('portfolio totals add up', async ({ request }) => {
  await apiTrade(request, 'buy', 'AAPL', 10);
  await apiTrade(request, 'buy', 'V', 2.5);

  const portfolio = await getPortfolio(request);
  expect(portfolio.positions.map((position) => position.ticker).sort()).toEqual(['AAPL', 'V']);
  let value = 0;
  let pnl = 0;
  for (const position of portfolio.positions) {
    const { quantity, avg_cost, current_price } = position;
    expect(position.market_value).toBeCloseTo(quantity * current_price, 1);
    expect(position.unrealized_pnl).toBeCloseTo(quantity * (current_price - avg_cost), 1);
    expect(position.unrealized_pnl_percent).toBeCloseTo((100 * (current_price - avg_cost)) / avg_cost, 1);
    value += position.market_value;
    pnl += position.unrealized_pnl;
  }
  expect(portfolio.positions_value).toBeCloseTo(value, 1);
  expect(portfolio.unrealized_pnl).toBeCloseTo(pnl, 1);
  expect(portfolio.total_value).toBeCloseTo(portfolio.cash_balance + value, 1);
});

test('invalid trades return 400 with the documented messages', async ({ request }) => {
  const attempt = (data: object) => request.post('/api/portfolio/trade', { data });

  await expectError(await attempt({ ticker: 'AAPL', side: 'buy', quantity: 0 }), 400, 'Quantity must be greater than 0');
  await expectError(await attempt({ ticker: 'AAPL', side: 'buy', quantity: -1 }), 400, 'Quantity must be greater than 0');
  await expectError(await attempt({ ticker: 'AAPL', side: 'buy', quantity: 1000 }), 400, 'Insufficient cash');
  await expectError(await attempt({ ticker: 'AAPL', side: 'sell', quantity: 1 }), 400, 'Insufficient shares');
  await expectError(await attempt({ ticker: 'XYZQ', side: 'buy', quantity: 1 }), 400, 'Unknown ticker: XYZQ');
  await expectError(await attempt({ ticker: 'AAPL', side: 'hold', quantity: 1 }), 400, /./);
  await expectError(await attempt({ ticker: 'AAPL' }), 400, /./);

  expect(await getPortfolio(request)).toMatchObject({ cash_balance: 10_000, positions: [] });
});

test('watchlist endpoints use the documented shapes and errors', async ({ request }) => {
  const entry = {
    ticker: 'PYPL',
    price: expect.any(Number),
    open_price: expect.any(Number),
    day_change_percent: expect.any(Number),
    added_at: expect.any(String),
  };
  const added = await request.post('/api/watchlist', { data: { ticker: 'pypl' } });
  expect(added.status()).toBe(201);
  expect(await added.json()).toEqual(entry);

  const { tickers } = await (await request.get('/api/watchlist')).json();
  expect(tickers).toHaveLength(11);
  expect(tickers).toContainEqual(entry);

  await expectError(
    await request.post('/api/watchlist', { data: { ticker: 'PYPL' } }),
    400,
    'PYPL is already on the watchlist',
  );
  await expectError(await request.post('/api/watchlist', { data: { ticker: 'XYZQ' } }), 400, 'Unknown ticker: XYZQ');

  const removed = await request.delete('/api/watchlist/PYPL');
  expect(removed.status()).toBe(200);
  expect(await removed.json()).toEqual({ ticker: 'PYPL' });
  await expectError(await request.delete('/api/watchlist/PYPL'), 404, /./);
});

test('a known ticker can be traded without joining the watchlist', async ({ request, baseURL }) => {
  await apiTrade(request, 'buy', 'KO', 1);

  const { tickers } = await (await request.get('/api/watchlist')).json();
  expect(tickers.map((entry: { ticker: string }) => entry.ticker).sort()).toEqual([...DEFAULT_TICKERS].sort());
  expect((await readStream(baseURL!)).prices).toHaveProperty('KO');
});

test('history is oldest first and restarts on reset', async ({ request }) => {
  const history = async () => (await (await request.get('/api/portfolio/history')).json()).snapshots;
  expect((await history())[0].total_value).toBe(10_000);

  await apiTrade(request, 'buy', 'AAPL', 1);
  const snapshots = await history();
  expect(snapshots.length).toBeGreaterThanOrEqual(2);
  const times = snapshots.map((snapshot: { recorded_at: string }) => Date.parse(snapshot.recorded_at));
  expect(times).toEqual([...times].sort((a, b) => a - b));
});

test('chat returns the message with a status per action', async ({ request }) => {
  const chat = async (message: string) => {
    const response = await request.post('/api/chat', { data: { message } });
    expect(response.status()).toBe(200);
    return response.json();
  };

  expect(await chat('buy')).toEqual({
    message: 'Mock: buying 1 share of AAPL.',
    trades: [
      { ticker: 'AAPL', side: 'buy', quantity: 1, price: expect.any(Number), status: 'executed', error: null },
    ],
    watchlist_changes: [],
  });
  await chat('sell');
  expect((await chat('SELL')).trades).toEqual([
    { ticker: 'AAPL', side: 'sell', quantity: 1, price: null, status: 'failed', error: 'Insufficient shares' },
  ]);
  expect(await chat('hello')).toEqual({
    message: 'Mock: this is a test response.',
    trades: [],
    watchlist_changes: [],
  });
});
