// Talk to the sales assistant in your terminal, no Meta account needed.
// Uses the real model, your real stock provider and a throwaway in-memory database.
import readline from 'node:readline/promises';
import { Agent } from '../src/agent/agent.js';
import { AnthropicLlm } from '../src/agent/llm.js';
import { loadSystemPrompt } from '../src/agent/prompt.js';
import { ToolRunner } from '../src/agent/tools.js';
import { Bus } from '../src/bus.js';
import { configProblems, loadConfig } from '../src/config.js';
import { OrderService } from '../src/orders.js';
import { createStockProvider } from '../src/stock/index.js';
import { Store } from '../src/store.js';
import { formatOrder } from '../src/terminal.js';

try {
  process.loadEnvFile();
} catch {}
const cfg = loadConfig();
const problems = configProblems(cfg, { needsMeta: false });
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

const store = new Store(':memory:');
const bus = new Bus();
const stock = createStockProvider(cfg);
const orders = new OrderService(store, stock, bus, cfg.currency);
const agent = new Agent({
  llm: new AnthropicLlm(cfg.anthropicApiKey!, cfg.model),
  store,
  tools: new ToolRunner({ store, stock, orders, bus, currency: cfg.currency }),
  systemPrompt: loadSystemPrompt(cfg),
});
bus.subscribe((e) => {
  if (e.type === 'order' && e.kind === 'confirmed') console.log('\n' + formatOrder(e.order) + '\n');
  if (e.type === 'conversation' && e.reason === 'handoff') console.log('\n[handed off to a human]\n');
});

const { conversation } = store.upsertConversation('messenger', 'terminal-customer', 'terminal');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`Chatting as a customer of "${cfg.storeName}". Type /quit to leave.\n`);

for (;;) {
  const line = (await rl.question('you> ')).trim();
  if (line === '/quit') break;
  if (!line) continue;
  store.addMessage({ conversationId: conversation.id, role: 'user', content: line });
  const fresh = store.getConversation(conversation.id)!;
  if (fresh.mode === 'human') {
    console.log('(a human has taken over, the bot stays quiet)');
    continue;
  }
  const res = await agent.reply(fresh);
  store.markAnswered(conversation.id, res.upTo);
  if (res.text) {
    store.addMessage({ conversationId: conversation.id, role: 'assistant', content: res.text, afterId: res.upTo });
    console.log(`bot> ${res.text}\n`);
  }
}
rl.close();
