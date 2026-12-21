import type { Order } from './types.js';

const fmt = (n: number, currency: string) => `${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency}`;

/** A readable order slip for the terminal, printed whenever a customer confirms. */
export function formatOrder(o: Order): string {
  const lines = [
    `ORDER #${o.id} CONFIRMED`,
    '',
    `Customer  ${o.customerName}`,
    `Phone     ${o.phone}`,
    `Address   ${o.address}`,
    ...(o.notes ? [`Notes     ${o.notes}`] : []),
    '',
    ...o.items.map((i) => `${String(i.qty).padStart(3)} x ${i.name}  (${i.sku})  ${fmt(i.unitPrice, o.currency)}`),
    '',
    `Total     ${fmt(o.total, o.currency)}`,
  ];
  const width = Math.max(...lines.map((l) => l.length)) + 2;
  const bar = '+' + '-'.repeat(width) + '+';
  return [bar, ...lines.map((l) => '| ' + l.padEnd(width - 1) + '|'), bar].join('\n');
}
