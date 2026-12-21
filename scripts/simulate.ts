// Sends a correctly signed fake Meta webhook to the running daemon.
// Usage: npm run simulate -- "Bonjour, vous avez des baskets ?" [--platform instagram|messenger] [--from customer-1]
import { loadConfig } from '../src/config.js';
import { signBody } from '../src/meta/signature.js';

try {
  process.loadEnvFile();
} catch {}
const cfg = loadConfig();
const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args.splice(i, 2)[1] ?? fallback) : fallback;
};
const platform = flag('platform', 'instagram');
const from = flag('from', 'sim-customer-1');
const text = args.join(' ').trim() || 'Bonjour';
const secret = cfg.meta.appSecrets[0];
if (!secret) throw new Error('Set META_APP_SECRET in .env first');

const pageId = 'sim-page-1';
const body = JSON.stringify({
  object: platform === 'instagram' ? 'instagram' : 'page',
  entry: [
    {
      id: pageId,
      time: Date.now(),
      messaging: [{ sender: { id: from }, recipient: { id: pageId }, timestamp: Date.now(), message: { mid: `sim-${Date.now()}-${Math.random().toString(36).slice(2)}`, text } }],
    },
  ],
});
const res = await fetch(`http://127.0.0.1:${cfg.webhookPort}/webhook`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signBody(body, secret) },
  body,
});
console.log(`${res.status} ${await res.text()}  (${platform} from ${from}: ${text})`);
