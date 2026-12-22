import {
  expect,
  expectMoney,
  getPortfolio,
  getTrades,
  openApp,
  positionRows,
  removeFromWatchlist,
  sendChat,
  test,
} from './helpers';

test('a chat buy is executed and shown inline and in the positions table', async ({ page, request }) => {
  await openApp(page);

  await sendChat(page, 'Please buy some Apple');
  await expect(page.getByTestId('chat-message-user')).toContainText('Please buy some Apple');
  await expect(page.getByTestId('chat-message-assistant')).toContainText('Mock: buying 1 share of AAPL.');

  const action = page.getByTestId('chat-action');
  await expect(action).toHaveCount(1);
  await expect(action).toHaveAttribute('data-status', 'executed');
  await expect(action).toContainText('AAPL');

  await expect(page.getByTestId('position-quantity-AAPL')).toHaveText(/^1(\.0+)?$/);
  await expect(page.getByTestId('trade-row')).toHaveCount(1);
  const [fill] = await getTrades(request);
  await expectMoney(page.getByTestId('cash-balance'), 10_000 - fill.price);
});

test('a failed chat action is shown inline with its error', async ({ page, request }) => {
  await openApp(page);

  await sendChat(page, 'sell');
  await expect(page.getByTestId('chat-message-assistant')).toContainText('Mock: selling 1 share of AAPL.');
  const action = page.getByTestId('chat-action');
  await expect(action).toHaveCount(1);
  await expect(action).toHaveAttribute('data-status', 'failed');
  await expect(action).toContainText('AAPL');
  await expect(action).toContainText('Insufficient shares');

  await expect(positionRows(page)).toHaveCount(0);
  expect(await getTrades(request)).toEqual([]);
  expect((await getPortfolio(request)).cash_balance).toBe(10_000);
});

test('a chat message without actions shows only the reply', async ({ page }) => {
  await openApp(page);

  await sendChat(page, 'How is my portfolio doing?');
  await expect(page.getByTestId('chat-message-assistant')).toContainText('Mock: this is a test response.');
  await expect(page.getByTestId('chat-action')).toHaveCount(0);
});

test('a chat trade puts the ticker back on the watchlist', async ({ page }) => {
  await openApp(page);
  await removeFromWatchlist(page, 'AAPL');

  await sendChat(page, 'buy');
  await expect(page.getByTestId('chat-action')).toHaveAttribute('data-status', 'executed');
  await expect(page.getByTestId('watchlist-row-AAPL')).toBeVisible();
});

test('shows a loading indicator while waiting for the reply', async ({ page }) => {
  await openApp(page);
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/chat', async (route) => {
    await released;
    await route.continue();
  });

  await sendChat(page, 'hello');
  await expect(page.getByTestId('chat-loading')).toBeVisible();
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(0);

  release();
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(1);
  await expect(page.getByTestId('chat-loading')).toBeHidden();
});

test('the chat panel collapses, and starts empty on each page load', async ({ page }) => {
  await openApp(page);
  await sendChat(page, 'hello');
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(1);

  await page.getByTestId('chat-toggle').click();
  await expect(page.getByTestId('chat-input')).toBeHidden();
  await page.getByTestId('chat-toggle').click();
  await expect(page.getByTestId('chat-input')).toBeVisible();
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(1);

  await page.reload();
  await expect(page.getByTestId('chat-input')).toBeVisible();
  await expect(page.getByTestId('chat-message-user')).toHaveCount(0);
  await expect(page.getByTestId('chat-message-assistant')).toHaveCount(0);
});
