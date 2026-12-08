import { expect, test, type Page } from '@playwright/test';

const product = {
  id: 'product-1',
  seller_id: 'seller-1',
  name: 'Blue jacket',
  description: '',
  price_cents: 2500,
  price: '25.00',
  original_price_cents: 3500,
  original_price: '35.00',
  stock: 1,
  gender: 'unisex',
  brand: '',
  model_code: '',
  condition: 'good',
  material: '',
  color: '',
  size: '',
  status: 'active',
  image_url: '',
  images: [],
  category_id: null,
  created_at: '2026-10-07T12:00:00Z',
};

const order = {
  id: 'order-1',
  buyer_id: 'buyer-1',
  status: 'pending',
  total_cents: 2500,
  items: [{ product_id: product.id, quantity: 1, price_cents: 2500 }],
  created_at: '2026-10-07T12:00:00Z',
};

function sseEvent(name: string, payload: unknown) {
  return `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
}

async function mockApi(page: Page) {
  let placed = false;
  let orderReads = 0;
  let checkouts = 0;
  const claims = {
    sub: 'buyer-1',
    email: 'buyer@example.com',
    role: 'buyer',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const token = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  await page.route('http://127.0.0.1:8080/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/login') {
      if (request.postDataJSON().password !== 'correct-password') {
        return route.fulfill({
          status: 401,
          json: { error: 'Invalid credentials' },
        });
      }
      return route.fulfill({ json: { token } });
    }
    if (path === '/products')
      return route.fulfill({
        json: { products: [product], total: 1, page: 1, limit: 12 },
      });
    if (path === '/products/product-1') return route.fulfill({ json: product });
    if (path === '/products/search')
      return route.fulfill({
        json: [{ ...product, seller_name: 'Alex Rivera' }],
      });
    if (path === '/users/search')
      return route.fulfill({
        json: [
          {
            id: 'seller-1',
            name: 'Alex Rivera',
            avatar_url: '',
            bio: 'Vintage clothing seller',
            created_at: '2026-10-07T12:00:00Z',
          },
        ],
      });
    if (path === '/users/buyer-1/profile')
      return route.fulfill({
        json: {
          id: 'buyer-1',
          name: 'Buyer',
          avatar_url: '',
          bio: '',
          created_at: '2026-10-07T12:00:00Z',
        },
      });
    if (path === '/assistant/conversations')
      return route.fulfill({ json: { conversations: [] } });
    if (path === '/categories' || path === '/favorites')
      return route.fulfill({ json: [] });
    if (path === '/cart')
      return route.fulfill({
        json: { buyer_id: 'buyer-1', items: placed ? [] : order.items },
      });
    if (path === '/cart/checkout') {
      expect(request.headers().authorization).toBe(`Bearer ${token}`);
      placed = true;
      checkouts += 1;
      return route.fulfill({ json: order });
    }
    if (path === '/orders') {
      const status = orderReads++ === 0 ? 'pending' : 'paid';
      return route.fulfill({ json: placed ? [{ ...order, status }] : [] });
    }
    throw new Error(`Unexpected API request: ${request.method()} ${path}`);
  });
  return { checkoutCount: () => checkouts };
}

test('guests browse without redirecting and invalid login stays recoverable', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByText('Blue jacket')).toBeVisible();
  await expect(page.getByText('€35.00')).toBeVisible();
  await expect(page.getByText('€35.00')).toHaveCSS(
    'text-decoration-line',
    'line-through',
  );
  await expect(page).toHaveURL('/');
  await page.getByRole('link', { name: 'Log in', exact: true }).click();
  await page
    .getByPlaceholder('Email', { exact: true })
    .fill('buyer@example.com');
  await page
    .getByPlaceholder('Password', { exact: true })
    .fill('wrong-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByText('Invalid credentials')).toBeVisible();
  await expect(page).toHaveURL('/login');
  await page
    .getByPlaceholder('Password', { exact: true })
    .fill('correct-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
});

test('search dropdown switches between catalogue and members', async ({
  page,
}, testInfo) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByText('Blue jacket')).toBeVisible();
  const catalogue = page.getByRole('button', {
    name: 'Catalogue',
    exact: true,
  });
  await catalogue.click();
  await expect(
    page.getByRole('option', { name: 'Members', exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath('search-dropdown.png'),
    fullPage: true,
  });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Members', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Blue jacket')).not.toBeVisible();
  await page
    .getByRole('searchbox', { name: 'Search for members' })
    .fill('Alex');
  const member = page.getByRole('link', { name: /Alex Rivera/ });
  await expect(member).toBeVisible();
  await expect(member).toHaveAttribute('href', '/sellers/seller-1');
  expect(
    await page.evaluate(
      'document.documentElement.scrollWidth <= window.innerWidth',
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('member-results.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Members', exact: true }).click();
  await page.getByRole('option', { name: 'Catalogue', exact: true }).click();
  await expect(page.getByText('Blue jacket')).toBeVisible();
  await expect(
    page.getByRole('searchbox', { name: 'Search for items' }),
  ).toHaveValue('Alex');
});

test('login returns to cart and checkout progresses to paid', async ({
  page,
}) => {
  const api = await mockApi(page);
  await page.goto('/cart');
  await expect(
    page.getByRole('heading', { name: 'Log in', exact: true }),
  ).toBeVisible();
  await page
    .getByPlaceholder('Email', { exact: true })
    .fill('buyer@example.com');
  await page
    .getByPlaceholder('Password', { exact: true })
    .fill('correct-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL('/cart');
  await expect(page.getByText('Blue jacket')).toBeVisible();
  await expect(page.getByText('€35.00')).toBeVisible();
  await expect(page.getByText('€35.00')).toHaveCSS(
    'text-decoration-line',
    'line-through',
  );
  expect(
    await page.evaluate(
      'document.documentElement.scrollWidth <= window.innerWidth',
    ),
  ).toBe(true);
  await page.getByRole('button', { name: /checkout/i }).click();
  await expect(
    page.getByRole('heading', { name: /order placed/i }),
  ).toBeVisible();
  expect(api.checkoutCount()).toBe(1);
  await page.getByRole('link', { name: /view orders/i }).click();
  await expect(page.getByText('pending', { exact: true })).toBeVisible();
  await expect(page.getByText('paid', { exact: true })).toBeVisible();
});

test('assistant answers an order question and hands off to support', async ({
  page,
}) => {
  await mockApi(page);
  const chatMessages: string[] = [];
  const conversationId = '11111111-1111-4111-8111-111111111111';

  await page.route(
    'http://127.0.0.1:8080/assistant/chat',
    async (route) => {
      const { message } = route.request().postDataJSON() as {
        message: string;
      };
      chatMessages.push(message);

      const meta = {
        conversationId,
        messageId:
          message === 'Where is my order?'
            ? '22222222-2222-4222-8222-222222222222'
            : '33333333-3333-4333-8333-333333333333',
        promptVersion: 'e2e',
        schemaVersion: 1,
      };
      const events =
        message === 'Where is my order?'
          ? [
              sseEvent('meta', meta),
              sseEvent('token', { text: 'Here is the latest order update.' }),
              sseEvent('card', {
                card: {
                  type: 'order_timeline',
                  data: {
                    id: 'order-12345678',
                    timeline: [
                      { step: 'placed', label: 'Order placed', state: 'done' },
                      {
                        step: 'payment',
                        label: 'Payment confirmed',
                        state: 'current',
                      },
                    ],
                  },
                },
              }),
              sseEvent('done', {
                finishReason: 'answered',
                intent: 'order_status',
                models: [],
                usage: { promptTokens: 0, completionTokens: 6 },
                steps: [],
                latencyMs: 1,
                ttftMs: 1,
                cached: false,
              }),
            ].join('')
          : message === 'I would like to speak with a human support agent.'
            ? [
                sseEvent('meta', meta),
                sseEvent('token', {
                  text: 'I am connecting you with our support team.',
                }),
                sseEvent('handoff', {
                  ticketId: 'support-123',
                  reason: 'user_requested',
                }),
                sseEvent('done', {
                  finishReason: 'handoff',
                  intent: null,
                  models: [],
                  usage: { promptTokens: 0, completionTokens: 8 },
                  steps: [],
                  latencyMs: 1,
                  ttftMs: 1,
                  cached: false,
                }),
              ].join('')
            : (() => {
                throw new Error(`Unexpected assistant message: ${message}`);
              })();

      return route.fulfill({
        contentType: 'text/event-stream',
        body: events,
      });
    },
  );

  await page.goto('/assistant');
  await page
    .getByPlaceholder('Email', { exact: true })
    .fill('buyer@example.com');
  await page
    .getByPlaceholder('Password', { exact: true })
    .fill('correct-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();

  await expect(page).toHaveURL('/assistant');
  await expect(
    page.getByRole('heading', { name: 'Marketplace assistant' }),
  ).toBeVisible();
  await page
    .getByRole('textbox', { name: 'Message the assistant' })
    .fill('Where is my order?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(
    page.getByRole('heading', { name: 'Order status · order-12' }),
  ).toBeVisible();
  await expect(page.getByText('Payment confirmed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Talk to a human' }).click();
  await expect(
    page.getByText('Support request submitted · Reference support-123'),
  ).toBeVisible();
  expect(chatMessages).toEqual([
    'Where is my order?',
    'I would like to speak with a human support agent.',
  ]);
});
