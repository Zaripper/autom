import { existsSync, readFileSync } from 'node:fs';
import type { Config } from '../config.js';
import type { Conversation, Order } from '../types.js';

export function loadSystemPrompt(cfg: Config): string {
  let base = readFileSync(cfg.systemPromptFile, 'utf8')
    .replaceAll('{{STORE_NAME}}', cfg.storeName)
    .replaceAll('{{CURRENCY}}', cfg.currency);
  if (existsSync(cfg.storeRulesFile)) {
    const rules = readFileSync(cfg.storeRulesFile, 'utf8').trim();
    if (rules) base += `\n\n## Store rules (the only business facts you may state besides tool results)\n${rules}\n`;
  }
  return base;
}

/** Per-turn facts that change between calls, kept out of the cached system prompt. */
export function buildContext(conv: Conversation, pending: Order | null, now = new Date()): string {
  const lines = [
    `Current date and time: ${now.toISOString()}`,
    `Channel: ${conv.platform === 'instagram' ? 'Instagram direct message' : 'Facebook Messenger'}`,
  ];
  if (conv.displayName) lines.push(`Name on the customer's profile (unverified, may not be their real name): ${conv.displayName}`);
  if (pending) {
    lines.push(
      `Draft order #${pending.id} is waiting for the customer's confirmation: ` +
        pending.items.map((i) => `${i.qty} x ${i.name} at ${i.unitPrice}`).join(', ') +
        `, total ${pending.total} ${pending.currency}. Deliver to ${pending.customerName}, ${pending.phone}, ${pending.address}.`,
    );
  } else {
    lines.push('There is no draft order right now.');
  }
  return lines.join('\n');
}
