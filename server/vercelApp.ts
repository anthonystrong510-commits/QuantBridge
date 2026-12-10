import express from 'express';
import { initDatabase } from './db';
import { registerApiRoutes } from './routes';
import { serverlessVaultMiddleware } from './serverlessVault';

let appPromise: Promise<express.Express> | null = null;

export async function getVercelApp(): Promise<express.Express> {
  if (!appPromise) {
    appPromise = (async () => {
      await initDatabase();

      const app = express();
      app.set('trust proxy', true);
      app.use((req, _res, next) => {
        if (!req.readable && (req as unknown as { body?: unknown }).body !== undefined) {
          (req as unknown as { _body?: boolean })._body = true;
        }
        next();
      });
      app.use(express.json({ limit: '1mb' }));

      app.use((req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
        res.setHeader('Access-Control-Expose-Headers', 'X-QB-Vault');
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
                'Content-Type, Authorization, X-Requested-With, X-Firebase-Token, X-QB-Vault'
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

      app.use(serverlessVaultMiddleware);

      registerApiRoutes(app, () => undefined);

      app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        const message = err instanceof Error ? err.message : 'Internal server error';
        if (!res.headersSent) {
          res.status(500).json({ error: message });
        }
      });

      return app;
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }

  return appPromise;
}
