import 'dotenv/config';
import http from 'http';
import path from 'path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { initDatabase } from './server/db';
import { verifySessionToken } from './server/security';
import { marketFeed } from './server/marketFeed';
import { mt5Engine } from './server/mt5Bridge';
import { registerApiRoutes } from './server/routes';

async function startServer() {
  await initDatabase();

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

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

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  // Track authenticated WebSocket clients by userId
  const userSockets = new Map<string, Set<WebSocket>>();

  function emitToUser(userId: string, event: string, payload: unknown): void {
    const set = userSockets.get(userId);
    if (!set) return;
    const msg = JSON.stringify({ event, payload, ts: Date.now() });
    for (const ws of set) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(msg);
      }
    }
  }

  function broadcastAll(event: string, payload: unknown): void {
    const msg = JSON.stringify({ event, payload, ts: Date.now() });
    for (const set of userSockets.values()) {
      for (const ws of set) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(msg);
        }
      }
    }
  }

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', 'http://localhost');
    if (reqUrl.pathname !== '/ws') {
      return;
    }

    let token = reqUrl.searchParams.get('token') || '';
    if (!token && request.headers.cookie) {
      const match = request.headers.cookie.match(/(?:^|;\s*)qb_session=([^;]+)/);
      if (match) token = decodeURIComponent(match[1]);
    }
    const decoded = verifySessionToken(token);
    if (!decoded) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, decoded.uid);
    });
  });

  wss.on('connection', (ws: WebSocket, userId: string) => {
    let set = userSockets.get(userId);
    if (!set) {
      set = new Set();
      userSockets.set(userId, set);
    }
    set.add(ws);

    // Send immediate live ticks snapshot upon connect
    ws.send(JSON.stringify({ event: 'market_ticks', payload: marketFeed.getAllTicks(), ts: Date.now() }));

    ws.on('close', () => {
      const s = userSockets.get(userId);
      if (s) {
        s.delete(ws);
        if (s.size === 0) userSockets.delete(userId);
      }
    });
  });

  // Start real-time market feed & broadcast ticks over WebSocket
  marketFeed.start();
  marketFeed.subscribe((ticks) => {
    broadcastAll('market_ticks', ticks);
  });

  // Start real-time MT5 algorithmic bot & trade P&L reconciliation engine
  mt5Engine.start(emitToUser);

  // Register REST API routes
  registerApiRoutes(app, emitToUser);

  // Mount Vite dev middleware in development, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const rawPort = process.env.PORT;
  const nginxPort = process.env.NGINX_PORT;
  const PORT =
    rawPort && rawPort !== nginxPort
      ? Number(rawPort) || 3000
      : Number(process.env.DEFAULT_APP_PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`QuantBridge MT5 server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
