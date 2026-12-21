import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pino from 'pino';
import { Agent } from './agent/agent.js';
import { AnthropicLlm } from './agent/llm.js';
import { loadSystemPrompt } from './agent/prompt.js';
import { ToolRunner } from './agent/tools.js';
import { Bus } from './bus.js';
import { configProblems, loadConfig } from './config.js';
import { buildDashboardServer } from './dashboard/server.js';
import { Engine } from './engine.js';
import { MetaClient } from './meta/send.js';
import { buildWebhookServer } from './meta/webhook.js';
import { OrderService } from './orders.js';
import { createStockProvider } from './stock/index.js';
import { Store } from './store.js';
import { formatOrder } from './terminal.js';

try {
  process.loadEnvFile();
} catch {
  /* no .env file, rely on the real environment */
}

const cfg = loadConfig();
const problems = configProblems(cfg, { needsMeta: true });
if (problems.length) {
  console.error('autom cannot start yet:\n' + problems.map((p) => `  - ${p}`).join('\n') + '\n\nSee .env.example and docs/SETUP.md.');
  process.exit(1);
}

const log = pino({ level: 'info', transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } });

mkdirSync(dirname(cfg.dbPath), { recursive: true });
const store = new Store(cfg.dbPath);
const bus = new Bus();
const stock = createStockProvider(cfg);
const orders = new OrderService(store, stock, bus, cfg.currency);
const tools = new ToolRunner({ store, stock, orders, bus, currency: cfg.currency });
const agent = new Agent({
  llm: new AnthropicLlm(cfg.anthropicApiKey!, cfg.model),
  store,
  tools,
  systemPrompt: loadSystemPrompt(cfg),
});
const meta = new MetaClient(cfg, log);
const engine = new Engine({ cfg, store, agent, meta, bus, log });

bus.subscribe((e) => {
  if (e.type === 'order' && e.kind === 'confirmed') console.log('\n' + formatOrder(e.order) + '\n');
  if (e.type === 'conversation' && e.reason === 'handoff') log.warn({ chat: e.conversation.id }, 'customer needs a human, see the dashboard');
});

const webhook = buildWebhookServer(cfg, engine, log);
const dashboard = buildDashboardServer({ cfg, store, orders, engine, bus });

await webhook.listen({ port: cfg.webhookPort, host: '0.0.0.0' });  // reachable by the tunnel; serves only /webhook and /healthz
await dashboard.listen({ port: cfg.dashboardPort, host: '127.0.0.1' });

log.info(`webhook   http://localhost:${cfg.webhookPort}/webhook   (point your tunnel here)`);
log.info(`dashboard http://127.0.0.1:${cfg.dashboardPort}   (local only)`);
log.info(`model ${cfg.model}, stock via ${cfg.stock.provider}${cfg.dryRun ? ', DRY RUN: replies are logged, not sent' : ''}`);
const waiting = engine.recover();
if (waiting) log.info(`answering ${waiting} conversation(s) that were waiting while the daemon was off`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log.info(`${signal} received, finishing in-flight replies`);
  engine.stop();
  await Promise.race([engine.idle(), new Promise((r) => setTimeout(r, 15_000))]);
  await Promise.allSettled([webhook.close(), dashboard.close()]);
  store.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
