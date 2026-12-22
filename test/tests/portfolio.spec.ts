import {
  DEFAULT_TICKERS,
  addToWatchlist,
  apiTrade,
  expect,
  expectMoney,
  getPortfolio,
  getTrades,
  openApp,
  positionRows,
  removeFromWatchlist,
  sendChat,
  test,
  trade,
  watchlistRows,
} from './helpers';

test('buying reduces cash by quantity x fill price and shows the position and trade', async ({ page, request }) => {
  await openApp(page);

  await trade(page, 'buy', 'AAPL', 5);
  await expect(page.getByTestId('position-row-AAPL')).toBeVisible();
  await expect(page.getByTestId('position-quantity-AAPL')).toHaveText(/^5(\.0+)?$/);

  const [fill] = await getTrades(request);
  expect(fill).toMatchObject({ ticker: 'AAPL', side: 'buy', quantity: 5 });
  const expectedCash = 10_000 - 5 * fill.price;
  expect((await getPortfolio(request)).cash_balance).toBeCloseTo(expectedCash, 2);
  await expectMoney(page.getByTestId('cash-balance'), expectedCash);

  const row = page.getByTestId('trade-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('AAPL');
  await expect(row).toContainText(/buy/i);
  await expect(row).toContainText(fill.price.toFixed(2));
});

test('selling increases cash, then removes the position when it is sold out', async ({ page, request }) => {
  await openApp(page);
  await trade(page, 'buy', 'MSFT', 4);
  await expect(page.getByTestId('position-quantity-MSFT')).toHaveText(/^4(\.0+)?$/);
  const cashAfterBuy = (await getPortfolio(request)).cash_balance;

  await trade(page, 'sell', 'MSFT', 1);
  await expect(page.getByTestId('position-quantity-MSFT')).toHaveText(/^3(\.0+)?$/);
  const [firstSell] = await getTrades(request);
  await expectMoney(page.getByTestId('cash-balance'), cashAfterBuy + firstSell.price);

  await trade(page, 'sell', 'MSFT', 3);
  await expect(page.getByTestId('position-row-MSFT')).toHaveCount(0);
  const [secondSell] = await getTrades(request);
  await expectMoney(page.getByTestId('cash-balance'), cashAfterBuy + firstSell.price + 3 * secondSell.price);

  // Newest first.
  const rows = page.getByTestId('trade-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(/sell/i);
  await expect(rows.nth(0)).toContainText(secondSell.price.toFixed(2));
  await expect(rows.nth(2)).toContainText(/buy/i);
});

test('trades fractional quantities and leaves no float dust', async ({ page, request }) => {
  await openApp(page);

  await trade(page, 'buy', 'NVDA', 0.1);
  await expect(page.getByTestId('position-quantity-NVDA')).toHaveText(/^0?\.10*$/);
  await trade(page, 'buy', 'NVDA', 0.2);
  await expect(page.getByTestId('position-quantity-NVDA')).toHaveText(/^0?\.30*$/);

  const [second, first] = await getTrades(request);
  await expectMoney(page.getByTestId('cash-balance'), 10_000 - 0.1 * first.price - 0.2 * second.price);

  // 0.1 + 0.2 - 0.3 is not exactly zero in floating point.
  await trade(page, 'sell', 'NVDA', 0.3);
  await expect(page.getByTestId('position-row-NVDA')).toHaveCount(0);
  expect((await getPortfolio(request)).positions).toEqual([]);
});

test('average cost is the weighted average of buys and does not change on a sell', async ({ request }) => {
  const first = (await apiTrade(request, 'buy', 'TSLA', 1)).trade;
  // Wait for a new price, otherwise any average would look right.
  await expect
    .poll(async () => (await getPortfolio(request)).positions[0].current_price)
    .not.toBe(first.price);
  const second = (await apiTrade(request, 'buy', 'TSLA', 3)).trade;
  const average = (first.price + 3 * second.price) / 4;
  expect((await getPortfolio(request)).positions[0].avg_cost).toBeCloseTo(average, 2);

  await apiTrade(request, 'sell', 'TSLA', 2);
  const [position] = (await getPortfolio(request)).positions;
  expect(position.quantity).toBe(2);
  expect(position.avg_cost).toBeCloseTo(average, 2);
});

test('rejected trades show an error and change nothing', async ({ page }) => {
  await openApp(page);
  const error = page.getByTestId('trade-error');

  await trade(page, 'buy', 'AAPL', 1000);
  await expect(error).toContainText('Insufficient cash');

  await trade(page, 'sell', 'AAPL', 1);
  await expect(error).toContainText('Insufficient shares');

  await trade(page, 'buy', 'XYZQ', 1);
  await expect(error).toContainText('Unknown ticker: XYZQ');

  await expect(page.getByTestId('cash-balance')).toContainText('$10,000.00');
  await expect(positionRows(page)).toHaveCount(0);
  await expect(page.getByTestId('trade-row')).toHaveCount(0);
});

test('selling more than owned is rejected and keeps the position', async ({ page }) => {
  await openApp(page);
  await trade(page, 'buy', 'AAPL', 1);
  await expect(page.getByTestId('position-row-AAPL')).toBeVisible();

  await trade(page, 'sell', 'AAPL', 1.5);
  await expect(page.getByTestId('trade-error')).toContainText('Insufficient shares');
  await expect(page.getByTestId('position-quantity-AAPL')).toHaveText(/^1(\.0+)?$/);
  await expect(page.getByTestId('trade-row')).toHaveCount(1);
});

test('heatmap colours positions by P&L', async ({ page, request }) => {
  // Several sectors, so that soon at least one position is up and one is down.
  const tickers = ['TSLA', 'NVDA', 'NFLX', 'JPM', 'AMZN', 'XOM'];
  for (const ticker of tickers) await apiTrade(request, 'buy', ticker, 1);
  await openApp(page);
  await expect(page.locator('[data-testid^="heatmap-cell-"]')).toHaveCount(tickers.length);

  const readCells = () =>
    page.locator('[data-testid^="heatmap-cell-"]').evaluateAll((cells) =>
      cells.map((cell) => {
        // Let a canvas turn any CSS colour syntax into plain RGB.
        const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const colours = [cell, ...cell.querySelectorAll('*')].flatMap((element) => {
          const style = getComputedStyle(element);
          const value = element instanceof SVGElement ? style.fill : style.backgroundColor;
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = value === 'none' ? 'transparent' : value;
          context.fillRect(0, 0, 1, 1);
          const [red, green, , alpha] = context.getImageData(0, 0, 1, 1).data;
          return alpha > 0 && red !== green ? [red > green ? 'red' : 'green'] : [];
        });
        return {
          ticker: cell.getAttribute('data-testid')!.replace('heatmap-cell-', ''),
          pnl: cell.getAttribute('data-pnl'),
          colour: colours[0],
        };
      }),
    );

  await expect(async () => {
    const cells = await readCells();
    const { positions } = await getPortfolio(request);
    for (const cell of cells) {
      const pnl = positions.find((position) => position.ticker === cell.ticker)!.unrealized_pnl;
      expect(cell.pnl, cell.ticker).toBe(pnl > 0 ? 'profit' : pnl < 0 ? 'loss' : 'flat');
      if (cell.pnl === 'profit') expect(cell.colour, cell.ticker).toBe('green');
      if (cell.pnl === 'loss') expect(cell.colour, cell.ticker).toBe('red');
    }
    expect(cells.map((cell) => cell.pnl)).toEqual(expect.arrayContaining(['profit', 'loss']));
  }).toPass({ timeout: 45_000 });
});

test('heatmap sizes positions by portfolio weight', async ({ page, request }) => {
  await apiTrade(request, 'buy', 'AAPL', 20);
  await apiTrade(request, 'buy', 'JPM', 4);
  await openApp(page);

  const area = async (ticker: string) => {
    const box = await page.getByTestId(`heatmap-cell-${ticker}`).boundingBox();
    return box ? box.width * box.height : 0;
  };
  const { positions } = await getPortfolio(request);
  const value = (ticker: string) => positions.find((position) => position.ticker === ticker)!.market_value;
  const expected = value('AAPL') / value('JPM');

  // Gaps and borders take up some room, so allow the ratio to be off by a quarter.
  await expect
    .poll(async () => Math.abs((await area('AAPL')) / (await area('JPM')) / expected - 1))
    .toBeLessThan(0.25);
});

test('P&L chart has data from the start and gains a point per trade', async ({ page }) => {
  await openApp(page);
  const chart = page.getByTestId('pnl-chart');
  await expect(chart).toBeVisible();
  const points = async () => Number(await chart.getAttribute('data-points'));
  await expect.poll(points).toBeGreaterThanOrEqual(1);

  const before = await points();
  await trade(page, 'buy', 'AAPL', 1);
  await expect.poll(points).toBeGreaterThan(before);
});

test('positions, cash and history survive a page reload', async ({ page, request }) => {
  await openApp(page);
  await trade(page, 'buy', 'V', 3);
  await expect(page.getByTestId('position-row-V')).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('position-quantity-V')).toHaveText(/^3(\.0+)?$/);
  await expect(page.getByTestId('trade-row')).toHaveCount(1);
  await expectMoney(page.getByTestId('cash-balance'), (await getPortfolio(request)).cash_balance);
});

test('reset asks first, then restores a completely fresh state', async ({ page, request }) => {
  await openApp(page);
  await trade(page, 'buy', 'AAPL', 5);
  await expect(page.getByTestId('position-row-AAPL')).toBeVisible();
  await addToWatchlist(page, 'PYPL');
  await expect(page.getByTestId('watchlist-row-PYPL')).toBeVisible();
  await removeFromWatchlist(page, 'JPM');
  await sendChat(page, 'hello');
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(1);

  await page.getByTestId('reset-button').click();
  await page.getByTestId('reset-cancel').click();
  await expect(page.getByTestId('reset-confirm')).toBeHidden();
  await expect(page.getByTestId('position-row-AAPL')).toBeVisible();
  expect(await getTrades(request)).toHaveLength(1);

  await page.getByTestId('reset-button').click();
  await page.getByTestId('reset-confirm').click();
  await expect(page.getByTestId('reset-confirm')).toBeHidden();
  await expect(page.getByTestId('cash-balance')).toContainText('$10,000.00');
  await expect(page.getByTestId('total-value')).toContainText('$10,000.00');
  await expect(positionRows(page)).toHaveCount(0);
  await expect(page.getByTestId('trade-row')).toHaveCount(0);
  await expect(page.locator('[data-testid^="heatmap-cell-"]')).toHaveCount(0);
  await expect(page.getByTestId('chat-message-user')).toHaveCount(0);
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(0);
  await expect(watchlistRows(page)).toHaveCount(10);
  for (const ticker of DEFAULT_TICKERS) {
    await expect(page.getByTestId(`watchlist-row-${ticker}`)).toBeVisible();
  }
});
