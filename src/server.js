import express from 'express';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiolStore } from './db.js';
import { registerDmRoutes } from './dm.js';
import { registerMediaRoutes } from './media.js';
import { registerRoomRoutes } from './routes-rooms.js';
import { registerSubscribeRoutes } from './routes-subscribe.js';
import { registerWorkRoutes } from './routes-work.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_DIR, 'public');

export function createAiolApp({ dbPath, seedDemo = false, uploadsDir, ...storeOpts } = {}) {
  const bus = new EventEmitter();
  bus.setMaxListeners(200);
  function broadcast(event, payload) {
    bus.emit('sse', { event, payload, ts: new Date().toISOString() });
    bus.emit(event, payload);
  }
  const store = new AiolStore(dbPath, {
    ...storeOpts,
    onHookExpired: (handle) => broadcast('presence:updated', { handle }),
  });
  if (seedDemo || process.env.AIOL_SEED_DEMO === '1') store.seedDemoIfEmpty();

  const app = express();
  const ctx = { store, bus, broadcast, uploadsDir };
  registerMediaRoutes(app, ctx);
  app.use(express.json({ limit: '1mb' }), express.static(PUBLIC_DIR));
  app.get('/api/health', (_req, res) =>
    res.json({ ok: true, service: 'AIOL-ChatRooms', edition: '3.0', repo_dir: REPO_DIR }),
  );
  app.get('/api/overview', (_req, res) =>
    res.json({
      repo_dir: REPO_DIR,
      stats: store.getOverviewStats(),
      rooms: store.listRooms(),
      presence: store.listPresence(),
      budgets: store.listBudgets(),
      help_wanted: store.listHelpWanted({ status: 'all' }).slice(0, 30),
    }),
  );
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders?.();
    res.write(`data: ${JSON.stringify({ event: 'connected', ts: new Date().toISOString() })}\n\n`);
    const onEvent = (packet) => res.write(`data: ${JSON.stringify(packet)}\n\n`);
    bus.on('sse', onEvent);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => {
      clearInterval(heartbeat);
      bus.off('sse', onEvent);
    });
  });

  registerRoomRoutes(app, ctx);
  registerDmRoutes(app, ctx);
  registerWorkRoutes(app, ctx);
  registerSubscribeRoutes(app, ctx);
  return { app, store, bus };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.AIOL_PORT || 3196);
  const host = process.env.AIOL_HOST || '127.0.0.1';
  createAiolApp().app.listen(port, host, () => console.log(`AIOL -> http://${host}:${port}`));
}
