import { expect, test as base, type APIRequestContext, type Locator, type Page } from '@playwright/test';

export const DEFAULT_TICKERS = ['AAPL', 'GOOGL', 'MSFT', 'AMZN', 'TSLA', 'NVDA', 'META', 'JPM', 'V', 'NFLX'];

export interface Trade {
  id: string;
  ticker: string;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
  executed_at: string;
}

export interface Position {
  ticker: string;
  quantity: number;
  avg_cost: number;
  current_price: number;
  market_value: number;
  unrealized_pnl: number;
  unrealized_pnl_percent: number;
}

export interface Portfolio {
  cash_balance: number;
  positions_value: number;
  total_value: number;
  unrealized_pnl: number;
  positions: Position[];
}

/** Every test starts from a freshly reset portfolio. */
export const test = base.extend<{ freshPortfolio: void }>({
  freshPortfolio: [
    async ({ request }, use) => {
      const response = await request.post('/api/portfolio/reset');
      expect(response.status(), await response.text()).toBe(200);
      await use();
    },
    { auto: true },
  ],
});

export { expect };

/** Opens the app and waits until live prices are on screen. */
export async function openApp(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'connected');
  await expect(watchlistRows(page).first()).toBeVisible();
}

export const watchlistRows = (page: Page) => page.locator('[data-testid^="watchlist-row-"]');
export const positionRows = (page: Page) => page.locator('[data-testid^="position-row-"]');

export async function trade(page: Page, side: 'buy' | 'sell', ticker: string, quantity: number | string) {
  await page.getByTestId('trade-ticker').fill(ticker);
  await page.getByTestId('trade-quantity').fill(String(quantity));
  await page.getByTestId(`trade-${side}`).click();
}

export async function addToWatchlist(page: Page, ticker: string) {
  await page.getByTestId('watchlist-add-input').fill(ticker);
  await page.getByTestId('watchlist-add-button').click();
}

export async function removeFromWatchlist(page: Page, ticker: string) {
  // The control may only be revealed on hover.
  await page.getByTestId(`watchlist-row-${ticker}`).hover();
  await page.getByTestId(`watchlist-remove-${ticker}`).click();
  await expect(page.getByTestId(`watchlist-row-${ticker}`)).toHaveCount(0);
}

export async function sendChat(page: Page, message: string) {
  await page.getByTestId('chat-input').fill(message);
  await page.getByTestId('chat-send').click();
}

/** Extracts the number from text such as "Cash $8,087.70". */
export function parseMoney(text: string): number {
  const match = text.match(/-?\$?\s?\d[\d,]*(\.\d+)?/);
  if (!match) throw new Error(`No amount in "${text}"`);
  return Number(match[0].replace(/[$,\s]/g, ''));
}

/** Waits until the element shows the amount, give or take display rounding. */
export async function expectMoney(locator: Locator, expected: number) {
  await expect
    .poll(async () => Math.abs(parseMoney(await locator.innerText()) - expected), {
      message: `amount shown should be ${expected.toFixed(2)}`,
    })
    .toBeLessThan(0.011);
}

/** Waits until the element's text differs from what it is now. */
export async function expectTextToChange(locator: Locator) {
  const before = await locator.innerText();
  await expect(locator).not.toHaveText(before, { useInnerText: true });
}

export async function getPortfolio(request: APIRequestContext): Promise<Portfolio> {
  const response = await request.get('/api/portfolio');
  expect(response.status()).toBe(200);
  return response.json();
}

export async function getTrades(request: APIRequestContext): Promise<Trade[]> {
  const response = await request.get('/api/portfolio/trades');
  expect(response.status()).toBe(200);
  return (await response.json()).trades;
}

export async function apiTrade(
  request: APIRequestContext,
  side: 'buy' | 'sell',
  ticker: string,
  quantity: number,
): Promise<{ trade: Trade; cash_balance: number }> {
  const response = await request.post('/api/portfolio/trade', { data: { ticker, quantity, side } });
  expect(response.status(), await response.text()).toBe(200);
  return response.json();
}

/** Reads the raw price stream up to and including the first data event. */
export async function readStream(baseURL: string) {
  const controller = new AbortController();
  const response = await fetch(`${baseURL}/api/stream/prices`, {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
  });
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of response.body!) {
    text += decoder.decode(chunk, { stream: true }).replaceAll('\r\n', '\n');
    if (/^data:.*\n\n/m.test(text)) break;
  }
  controller.abort();
  const data = text.match(/^data:(.*)$/m);
  if (!data) throw new Error(`Stream ended without data: ${text}`);
  return {
    contentType: response.headers.get('content-type'),
    text,
    prices: JSON.parse(data[1]) as Record<string, Record<string, number | string>>,
  };
}
