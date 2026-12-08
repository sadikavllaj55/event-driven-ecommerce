import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import helmet from 'helmet';
import { createProxyMiddleware } from 'http-proxy-middleware';

import { requestLogger } from './middleware/logger.ts';
import { createRateLimiter, rateLimiter } from './middleware/rateLimiter.ts';
import { requireRole } from './middleware/rbac.ts';
import cors from 'cors';
import { stopTracing } from './instrumentation.ts';

// ---------- Config ----------
const PORT = process.env.PORT ?? '8080';
const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-secret-change-me';
const USER_SERVICE_URL =
  process.env.USER_SERVICE_URL ?? 'http://localhost:8082';
const PRODUCT_SERVICE_URL =
  process.env.PRODUCT_SERVICE_URL ?? 'http://localhost:8083';
const CART_SERVICE_URL =
  process.env.CART_SERVICE_URL ?? 'http://localhost:8084';
const ASSISTANT_SERVICE_URL =
  process.env.ASSISTANT_SERVICE_URL ?? 'http://localhost:8086';
const ORDER_SERVICE_URL =
  process.env.ORDER_SERVICE_URL ?? 'http://localhost:8081';

// ---------- Types ----------
interface AuthUser {
  sub: string;
  email: string;
  role: string;
}
interface AuthedRequest extends Request {
  user?: AuthUser;
}

// ---------- App + global middleware ----------
const app = express();
const assistantRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 60_000,
  key: (req) => (req as AuthedRequest).user?.sub,
  onLimit: () => console.warn('assistant rate limit exceeded'),
});
app.use(helmet());
app.use(
  cors({
    origin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    credentials: true,
  }),
);
app.use(requestLogger);
app.use(rateLimiter);

// ---------- Auth middleware ----------
function authenticate(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res
      .status(401)
      .json({ error: 'missing or invalid Authorization header' });
  }
  try {
    const payload = jwt.verify(authHeader.slice(7), JWT_SECRET) as AuthUser;
    (req as AuthedRequest).user = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'invalid or expired token' });
  }
}

// Injects the authenticated user's ID as X-User-ID for downstream services
function injectUserId(req: Request, _res: Response, next: NextFunction) {
  const user = (req as AuthedRequest).user;
  if (user) req.headers['x-user-id'] = user.sub;
  next();
}

// Small helper to build a proxy to a target service
const gateway = (target: string) =>
  createProxyMiddleware({
    target,
    changeOrigin: true,
    // Preserve the original URL path when forwarding (don't strip the mount path)
    pathRewrite: (_path, req) => (req as Request).originalUrl,
  });

// Issues a JWT for a verified user (used by both login steps)
function issueToken(user: { id: string; email: string; role: string }): string {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

// ---------- Health (gateway itself) ----------
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'api-gateway' });
});

// ---------- Login (verifies via User Service, issues JWT) ----------
app.post('/login', express.json(), async (req: Request, res: Response) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }
  try {
    const response = await fetch(`${USER_SERVICE_URL}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });

    // 428 = User Service says this account has 2FA enabled
    if (response.status === 428) {
      return res.status(428).json({
        error: '2fa_required',
        message: 'Provide your 2FA code via POST /login/2fa',
      });
    }

    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      return res
        .status(response.status)
        .json({ error: body.error ?? 'invalid credentials' });
    }

    const user = await response.json();
    return res.json({ token: issueToken(user) });
  } catch (err) {
    console.error('Login failed calling user service:', err);
    return res
      .status(502)
      .json({ error: 'authentication service unavailable' });
  }
});

// Step 2 of login for 2FA-enabled accounts
app.post('/login/2fa', express.json(), async (req: Request, res: Response) => {
  const { email, code } = req.body ?? {};
  if (!email || !code) {
    return res.status(400).json({ error: 'email and code are required' });
  }
  try {
    const response = await fetch(`${USER_SERVICE_URL}/login/2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      return res
        .status(response.status)
        .json({ error: body.error ?? 'invalid 2FA code' });
    }
    const user = await response.json();
    return res.json({ token: issueToken(user) });
  } catch (err) {
    console.error('2FA login failed calling user service:', err);
    return res
      .status(502)
      .json({ error: 'authentication service unavailable' });
  }
});

// ---------- PUBLIC routes ----------
app.post('/register', gateway(USER_SERVICE_URL));
app.get('/products/search', gateway(PRODUCT_SERVICE_URL));
app.get(
  '/products/mine',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.get('/products', gateway(PRODUCT_SERVICE_URL));
app.get('/products/:id', gateway(PRODUCT_SERVICE_URL));
app.get('/categories', gateway(PRODUCT_SERVICE_URL));
app.get('/users/search', gateway(USER_SERVICE_URL));
app.get('/users/:id/profile', gateway(USER_SERVICE_URL));
app.get('/settings/public', gateway(PRODUCT_SERVICE_URL));
app.put('/profile', authenticate, injectUserId, gateway(USER_SERVICE_URL));
app.get('/profile', authenticate, injectUserId, gateway(USER_SERVICE_URL));
app.post(
  '/profile/avatar',
  authenticate,
  injectUserId,
  gateway(USER_SERVICE_URL),
);

// ---------- PROTECTED routes (require JWT) ----------
// Products (seller — identity via X-User-ID)
app.post('/products', authenticate, injectUserId, gateway(PRODUCT_SERVICE_URL));
// Seller's own stats dashboard (authenticated)
app.get(
  '/seller/stats',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);

// Seller's own products (authenticated — includes their inactive listings)
app.get('/sellers/:id/products', gateway(PRODUCT_SERVICE_URL));

app.put(
  '/products/:id',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.patch(
  '/products/:id/status',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);

app.delete(
  '/products/:id',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
// Favorites / wishlist (authenticated — buyer identity via X-User-ID)
app.get('/favorites', authenticate, injectUserId, gateway(PRODUCT_SERVICE_URL));
app.post(
  '/favorites/:productId',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.delete(
  '/favorites/:productId',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);

// 2FA setup/enable (authenticated — identity via X-User-ID)
app.post('/2fa/setup', authenticate, injectUserId, gateway(USER_SERVICE_URL));
app.post('/2fa/enable', authenticate, injectUserId, gateway(USER_SERVICE_URL));

// Product images
app.get('/products/:id/images', gateway(PRODUCT_SERVICE_URL)); // public
app.post(
  '/products/:id/images',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.delete(
  '/products/:id/images/:imageId',
  authenticate,
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);

// Cart (buyer identity via X-User-ID)
app.use('/cart', authenticate, injectUserId, gateway(CART_SERVICE_URL));

// Orders (buyer identity via X-User-ID)
app.use('/orders', authenticate, injectUserId, gateway(ORDER_SERVICE_URL));

// AI assistant (identity via X-User-ID). Answers stream as Server-Sent Events: the proxy pipes them
// through unbuffered (no compression middleware here) and allows long-lived responses.
app.use(
  '/assistant',
  authenticate,
  injectUserId,
  assistantRateLimiter,
  createProxyMiddleware({
    target: ASSISTANT_SERVICE_URL,
    changeOrigin: true,
    pathRewrite: (_path, req) => (req as Request).originalUrl,
    proxyTimeout: 180_000,
    timeout: 180_000,
    on: {
      proxyRes: (proxyRes) => {
        if (String(proxyRes.headers['content-type'] ?? '').startsWith('text/event-stream')) {
          proxyRes.headers['cache-control'] = 'no-cache, no-transform';
          proxyRes.headers['x-accel-buffering'] = 'no';
        }
      },
    },
  }),
);

// ---------- Admin ----------
// Admin dashboard — aggregates stats from all services (API composition pattern)
app.get(
  '/admin/stats',
  authenticate,
  requireRole('admin'),
  async (_req: Request, res: Response) => {
    try {
      // Fetch from all three services in parallel
      const [usersRes, productsRes, ordersRes] = await Promise.all([
        fetch(`${USER_SERVICE_URL}/admin/stats`),
        fetch(`${PRODUCT_SERVICE_URL}/admin/stats`),
        fetch(`${ORDER_SERVICE_URL}/admin/stats`),
      ]);

      const users = await usersRes.json();
      const products = await productsRes.json();
      const orders = await ordersRes.json();

      // Add a formatted revenue string
      const revenueCents = orders.revenue_cents ?? 0;
      orders.revenue = (revenueCents / 100).toFixed(2);

      res.json({ users, products, orders });
    } catch (err) {
      console.error('Failed to aggregate admin stats:', err);
      res.status(502).json({ error: 'failed to fetch dashboard stats' });
    }
  },
);

app.post(
  '/admin/categories',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.put(
  '/admin/categories/:id',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.delete(
  '/admin/categories/:id',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
// Admin settings (admin-only)
app.get(
  '/admin/settings',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.put(
  '/admin/settings/:key',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);
app.get(
  '/admin/support-tickets',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.get(
  '/admin/support-tickets/:id',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.post(
  '/admin/support-tickets/:id/claim',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.post(
  '/admin/support-tickets/:id/replies',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.post(
  '/admin/support-tickets/:id/resolve',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.get(
  '/admin/assistant-analytics',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.get(
  '/admin/assistant-prompts',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.post(
  '/admin/assistant-prompts',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.put(
  '/admin/assistant-prompts/traffic',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.get(
  '/admin/knowledge-documents',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.get(
  '/admin/knowledge-documents/:slug',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.put(
  '/admin/knowledge-documents/:slug',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
app.patch(
  '/admin/knowledge-documents/:slug/status',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(ASSISTANT_SERVICE_URL),
);
// Admin user management (admin-only)
app.get(
  '/admin/users',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(USER_SERVICE_URL),
);
app.patch(
  '/admin/users/:id/status',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(USER_SERVICE_URL),
);
app.patch(
  '/admin/users/:id/role',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(USER_SERVICE_URL),
);
app.post(
  '/admin/reindex',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(PRODUCT_SERVICE_URL),
);

app.patch(
  '/admin/users/:id/profile-verification',
  authenticate,
  requireRole('admin'),
  injectUserId,
  gateway(USER_SERVICE_URL),
);

const server = app.listen(Number(PORT), () => {
  console.log(`API Gateway running on port ${PORT}`);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await stopTracing();
}

process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
