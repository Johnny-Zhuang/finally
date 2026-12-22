import {
  DEFAULT_TICKERS,
  addToWatchlist,
  apiTrade,
  expect,
  expectMoney,
  expectTextToChange,
  getPortfolio,
  openApp,
  parseMoney,
  positionRows,
  readStream,
  removeFromWatchlist,
  test,
  trade,
  watchlistRows,
} from './helpers';
import { startProxy } from './proxy';

test('fresh start shows the default watchlist, $10k and streaming prices', async ({ page }) => {
  await openApp(page);

  await expect(watchlistRows(page)).toHaveCount(10);
  for (const ticker of DEFAULT_TICKERS) {
    await expect(page.getByTestId(`watchlist-row-${ticker}`)).toContainText(ticker);
    await expect(page.getByTestId(`watchlist-price-${ticker}`)).toHaveText(/\d+\.\d{2}/);
    await expect(page.getByTestId(`watchlist-change-${ticker}`)).toHaveText(/\d+\.\d+\s*%/);
  }
  await expect(page.getByTestId('cash-balance')).toContainText('$10,000.00');
  await expect(page.getByTestId('total-value')).toContainText('$10,000.00');
  await expect(positionRows(page)).toHaveCount(0);
  await expect(page.getByTestId('trade-row')).toHaveCount(0);
  await expect(page.getByTestId('chat-input')).toBeVisible();
  await expect(page.getByTestId('chat-message-user')).toHaveCount(0);

  await expectTextToChange(page.getByTestId('watchlist-price-AAPL'));
  await expectTextToChange(page.getByTestId('watchlist-price-TSLA'));
});

test('a price change flashes the background', async ({ page }) => {
  await openApp(page);

  // Watches every frame until the price cell (or something in it) has had two different backgrounds.
  await page.getByTestId('watchlist-price-TSLA').evaluate(
    (cell) =>
      new Promise<void>((resolve, reject) => {
        const seen = new Set<string>();
        const deadline = performance.now() + 15_000;
        const check = () => {
          const elements = [cell, ...cell.querySelectorAll('*')];
          seen.add(elements.map((element) => getComputedStyle(element).backgroundColor).join('|'));
          if (seen.size > 1) resolve();
          else if (performance.now() > deadline) reject(new Error('The price cell never flashed'));
          else requestAnimationFrame(check);
        };
        check();
      }),
  );
});

test('sparklines fill in from the live stream', async ({ page }) => {
  await openApp(page);
  const sparkline = page.getByTestId('watchlist-sparkline-TSLA');
  await expect(sparkline).toBeVisible();

  const before = await sparkline.screenshot();
  await expect.poll(async () => before.equals(await sparkline.screenshot())).toBe(false);
});

test('clicking a ticker shows it in the main chart', async ({ page }) => {
  await openApp(page);

  for (const ticker of ['TSLA', 'JPM']) {
    await page.getByTestId(`watchlist-row-${ticker}`).click();
    await expect(page.getByTestId('main-chart-ticker')).toContainText(ticker);
    await expect(page.getByTestId('main-chart').locator('canvas, svg').first()).toBeVisible();
  }
});

test('adds and removes a watchlist ticker', async ({ page, baseURL }) => {
  await openApp(page);

  await addToWatchlist(page, 'pypl');
  await expect(page.getByTestId('watchlist-row-PYPL')).toBeVisible();
  await expect(watchlistRows(page)).toHaveCount(11);
  await expect(page.getByTestId('watchlist-price-PYPL')).toHaveText(/\d+\.\d{2}/);
  await expectTextToChange(page.getByTestId('watchlist-price-PYPL'));

  await removeFromWatchlist(page, 'PYPL');
  await expect(watchlistRows(page)).toHaveCount(10);
  expect(Object.keys((await readStream(baseURL!)).prices).sort()).toEqual([...DEFAULT_TICKERS].sort());

  await page.reload();
  await expect(watchlistRows(page)).toHaveCount(10);
  await expect(page.getByTestId('watchlist-row-PYPL')).toHaveCount(0);
});

test('shows an error for unknown and duplicate watchlist tickers', async ({ page }) => {
  await openApp(page);

  await addToWatchlist(page, 'XYZQ');
  await expect(page.getByTestId('watchlist-error')).toContainText('Unknown ticker: XYZQ');

  await addToWatchlist(page, 'AAPL');
  await expect(page.getByTestId('watchlist-error')).toContainText('AAPL is already on the watchlist');

  await expect(watchlistRows(page)).toHaveCount(10);
});

test('a held ticker stays priced after it leaves the watchlist, until it is sold', async ({
  page,
  request,
  baseURL,
}) => {
  await openApp(page);
  await trade(page, 'buy', 'NFLX', 2);
  await expect(page.getByTestId('position-row-NFLX')).toBeVisible();

  await removeFromWatchlist(page, 'NFLX');
  const heldPrice = async () => (await getPortfolio(request)).positions[0].current_price;
  const priceAtRemoval = await heldPrice();
  await expect.poll(heldPrice).not.toBe(priceAtRemoval);
  await expectTextToChange(page.getByTestId('position-row-NFLX'));
  expect((await readStream(baseURL!)).prices).toHaveProperty('NFLX');

  await trade(page, 'sell', 'NFLX', 2);
  await expect(page.getByTestId('position-row-NFLX')).toHaveCount(0);
  expect((await readStream(baseURL!)).prices).not.toHaveProperty('NFLX');
});

test('the total value follows live prices between trades', async ({ page, request }) => {
  const { cash_balance } = await apiTrade(request, 'buy', 'TSLA', 10);
  await openApp(page);
  await expectMoney(page.getByTestId('cash-balance'), cash_balance);

  const total = page.getByTestId('total-value');
  await expectTextToChange(total);

  // Total and price are read in one go, so both come from the same rendered tick.
  await expect
    .poll(async () => {
      const [totalText, priceText] = await page.evaluate(() =>
        ['total-value', 'watchlist-price-TSLA'].map(
          (id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.innerText,
        ),
      );
      return Math.abs(parseMoney(totalText) - (cash_balance + 10 * parseMoney(priceText)));
    })
    .toBeLessThan(0.011);
});

test('recovers after the connection drops', async ({ page, baseURL }) => {
  const proxy = await startProxy(baseURL!);
  await page.goto(proxy.url);
  const status = page.getByTestId('connection-status');
  const price = page.getByTestId('watchlist-price-AAPL');
  await expect(status).toHaveAttribute('data-status', 'connected');
  await expectTextToChange(price);

  await proxy.cut();
  await expect(status).toHaveAttribute('data-status', /^(reconnecting|disconnected)$/);

  await proxy.restore();
  await expect(status).toHaveAttribute('data-status', 'connected', { timeout: 20_000 });
  await expectTextToChange(price);
  await expectTextToChange(price);

  await page.close();
  await proxy.cut();
});

test('connects on its own when the stream is unreachable at first', async ({ page }) => {
  await page.route('**/api/stream/prices', (route) => route.abort('connectionrefused'));
  await page.goto('/');
  const status = page.getByTestId('connection-status');
  await expect(status).toHaveAttribute('data-status', /^(reconnecting|disconnected)$/);

  await page.unroute('**/api/stream/prices');
  await expect(status).toHaveAttribute('data-status', 'connected', { timeout: 20_000 });
  await expectTextToChange(page.getByTestId('watchlist-price-AAPL'));
});
