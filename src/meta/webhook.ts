import Fastify, { type FastifyInstance } from 'fastify';
import type { Log } from '../log.js';
import type { Config } from '../config.js';
import type { Engine } from '../engine.js';
import { parseWebhook } from './parse.js';
import { verifySignature } from './signature.js';

/**
 * The only server that should be reachable from the internet (point your tunnel at this port).
 * It exposes /webhook and /healthz and nothing else. The dashboard lives on a separate, local-only port.
 */
export function buildWebhookServer(cfg: Config, engine: Engine, log?: Log): FastifyInstance {
  // Fastify's own per-request logging is off on purpose: Meta pings often and the useful events are logged below and in the engine.
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });

  // keep the raw bytes: the signature is computed over them
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.get('/healthz', async () => ({ ok: true }));

  app.get('/webhook', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    if (q['hub.mode'] === 'subscribe' && cfg.meta.verifyToken && q['hub.verify_token'] === cfg.meta.verifyToken) {
      return reply.type('text/plain').send(q['hub.challenge'] ?? '');
    }
    return reply.code(403).send('forbidden');
  });

  app.post('/webhook', async (req, reply) => {
    const raw = req.body as Buffer;
    if (!verifySignature(raw, req.headers['x-hub-signature-256'] as string | undefined, cfg.meta.appSecrets)) {
      log?.warn({ ip: req.ip }, 'webhook rejected: bad signature');
      return reply.code(401).send('bad signature');
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return reply.code(400).send('bad json');
    }
    // Acknowledge fast; Meta retries slow or failing endpoints.
    for (const m of parseWebhook(body)) {
      try {
        engine.ingest(m);
      } catch (e) {
        log?.error({ err: String(e) }, 'failed to ingest message');
      }
    }
    return reply.code(200).send('ok');
  });

  return app;
}
