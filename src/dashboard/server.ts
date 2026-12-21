import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Bus } from '../bus.js';
import type { Config } from '../config.js';
import type { Engine } from '../engine.js';
import { OrderService, ToolError } from '../orders.js';
import type { Store } from '../store.js';
import type { OrderStatus } from '../types.js';

const INDEX = fileURLToPath(new URL('./public/index.html', import.meta.url));

/**
 * Owner-facing dashboard. Bind it to 127.0.0.1 only: it shows customers' personal details.
 * Extra guards against a malicious web page talking to it: Host check (DNS rebinding) and a custom header on writes (CSRF).
 */
export function buildDashboardServer(deps: {
  cfg: Config;
  store: Store;
  orders: OrderService;
  engine: Engine;
  bus: Bus;
}): FastifyInstance {
  const { cfg, store, orders, engine, bus } = deps;
  const app = Fastify({ logger: false });
  const allowedHosts = new Set([`127.0.0.1:${cfg.dashboardPort}`, `localhost:${cfg.dashboardPort}`]);

  app.addHook('onRequest', async (req, reply) => {
    if (!allowedHosts.has(req.headers.host ?? '')) return reply.code(403).send('forbidden host');
    if (req.method !== 'GET' && req.headers['x-autom'] !== '1') return reply.code(403).send('missing X-Autom header');
  });

  app.get('/', async (_req, reply) => reply.type('text/html; charset=utf-8').send(readFileSync(INDEX, 'utf8')));

  app.get('/api/status', async () => ({
    dryRun: cfg.dryRun,
    model: cfg.model,
    storeName: cfg.storeName,
    currency: cfg.currency,
    stock: cfg.stock.provider,
    channels: { instagram: !!cfg.meta.instagramToken, messenger: !!cfg.meta.messengerToken },
  }));

  const withChat = (o: ReturnType<Store['getOrder']>) => {
    if (!o) return null;
    const c = store.getConversation(o.conversationId);
    return { ...o, chat: c ? { id: c.id, platform: c.platform, displayName: c.displayName, mode: c.mode } : null };
  };

  app.get('/api/orders', async (req) => {
    const s = (req.query as { status?: string }).status;
    const valid = z.array(z.enum(['pending_confirmation', 'confirmed', 'fulfilled', 'cancelled'])).safeParse(s ? s.split(',') : undefined);
    return store.listOrders(valid.success ? (valid.data as OrderStatus[]) : undefined).map(withChat);
  });

  app.get('/api/orders/:id', async (req, reply) => {
    const o = withChat(store.getOrder(Number((req.params as { id: string }).id)));
    return o ?? reply.code(404).send({ error: 'not found' });
  });

  app.post('/api/orders/:id/status', async (req, reply) => {
    const parsed = z.object({ status: z.enum(['confirmed', 'fulfilled', 'cancelled']) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'bad status' });
    try {
      return withChat(orders.setStatusByOwner(Number((req.params as { id: string }).id), parsed.data.status));
    } catch (e) {
      return reply.code(409).send({ error: e instanceof ToolError ? e.message : String(e) });
    }
  });

  app.get('/api/conversations', async () => store.listConversations());

  app.get('/api/conversations/:id/messages', async (req) =>
    store.recentMessages(Number((req.params as { id: string }).id), 200),
  );

  app.post('/api/conversations/:id/mode', async (req, reply) => {
    const parsed = z.object({ mode: z.enum(['bot', 'human']) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'bad mode' });
    const id = Number((req.params as { id: string }).id);
    if (parsed.data.mode === 'bot') engine.releaseToBot(id);
    else store.setMode(id, 'human');
    return store.getConversation(id);
  });

  app.post('/api/conversations/:id/reply', async (req, reply) => {
    const parsed = z.object({ text: z.string().min(1).max(2000) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'text required' });
    try {
      await engine.ownerReply(Number((req.params as { id: string }).id), parsed.data.text);
      return { ok: true };
    } catch (e) {
      return reply.code(409).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    const off = bus.subscribe((event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
    const beat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
    req.raw.on('close', () => {
      clearInterval(beat);
      off();
    });
  });

  return app;
}
