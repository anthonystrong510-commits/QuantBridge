import express from 'express';
import { initDatabase } from '../server/db';
import { registerApiRoutes } from '../server/routes';

let initialized = false;
let initError: string | null = null;
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

// COOP & dynamic origin-validated CORS
app.use((req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  const origin = req.headers.origin;
  if (origin) {
    try {
      const host = new URL(origin).hostname.toLowerCase();
      const allowed =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host.endsWith('.vercel.app') ||
        host.endsWith('.run.app') ||
        (process.env.APP_URL ? new URL(process.env.APP_URL).hostname.toLowerCase() === host : false);
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Requested-With, X-Firebase-Token'
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
    } catch {
      // ignore invalid origin
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

function ensureInit(): void {
  if (initialized) return;
  try {
    initDatabase();
    registerApiRoutes(app, () => undefined);
    app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const message = err instanceof Error ? err.message : 'Internal server error';
      if (!res.headersSent) {
        res.status(500).json({ error: message });
      }
    });
    initialized = true;
    initError = null;
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err);
    throw err;
  }
}

export default function handler(req: express.Request, res: express.Response) {
  try {
    ensureInit();
    return app(req, res);
  } catch (err) {
    const msg = initError || (err instanceof Error ? err.message : 'Server initialization failed.');
    if (!res.headersSent) {
      res.status(500).json({ error: msg });
    }
    return undefined;
  }
}
