// Print orders in the terminal: npm run orders [-- all]
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { formatOrder } from '../src/terminal.js';

try {
  process.loadEnvFile();
} catch {}
const cfg = loadConfig();
const store = new Store(cfg.dbPath);
const all = process.argv.includes('all');
const orders = store.listOrders(all ? undefined : ['confirmed']);
if (orders.length === 0) console.log(all ? 'No orders yet.' : 'No confirmed orders waiting. Use "npm run orders -- all" to see everything.');
for (const o of orders) console.log(formatOrder(o).replace(`ORDER #${o.id} CONFIRMED`, `ORDER #${o.id} ${o.status.toUpperCase()}`) + '\n');
store.close();
