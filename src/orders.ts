import type { Bus } from './bus.js';
import type { StockProvider } from './stock/provider.js';
import type { Store } from './store.js';
import type { Conversation, Order, OrderItem, OrderStatus } from './types.js';

/** An error whose message is safe and useful to hand back to the model as a tool result. */
export class ToolError extends Error {}

export interface ProposeInput {
  items: { sku: string; quantity: number }[];
  customerName: string;
  phone: string;
  deliveryAddress: string;
  notes?: string | undefined;
}

/** Compare words, not punctuation or accents: "Oui, je confirme !" matches "oui je confirme". */
const norm = (s: string): string =>
  s.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const money = (n: number): number => Math.round(n * 100) / 100;

export class OrderService {
  constructor(
    private store: Store,
    private stock: StockProvider,
    private bus: Bus,
    private currency: string,
  ) {}

  /** Step 1: validate against live stock and prices, save as pending. Nothing is final yet. */
  async propose(conv: Conversation, input: ProposeInput): Promise<Order> {
    const name = input.customerName.trim();
    const phone = input.phone.trim();
    const address = input.deliveryAddress.trim();
    const digits = phone.replace(/\D/g, '');
    const missing: string[] = [];
    if (name.length < 2) missing.push('customer_name');
    if (digits.length < 8 || digits.length > 15) missing.push('phone (needs 8 to 15 digits)');
    if (address.length < 5) missing.push('delivery_address');
    if (missing.length) throw new ToolError(`Ask the customer for: ${missing.join(', ')}. Do not guess these.`);
    if (input.items.length === 0) throw new ToolError('The order has no items.');

    const wanted = new Map<string, number>();
    for (const it of input.items) wanted.set(it.sku.trim(), (wanted.get(it.sku.trim()) ?? 0) + it.quantity);

    const items: OrderItem[] = [];
    for (const [sku, qty] of wanted) {
      const p = await this.stock.get(sku);
      if (!p) throw new ToolError(`Unknown sku "${sku}". Use search_products to find the right sku.`);
      if (qty > p.quantity) {
        throw new ToolError(`Only ${p.quantity} of "${p.name}" (${p.sku}) in stock, the customer asked for ${qty}. Offer what is available.`);
      }
      items.push({ sku: p.sku, name: p.name, qty, unitPrice: p.price });
    }

    const order = this.store.createPendingOrder({
      conversationId: conv.id,
      customerName: name,
      phone,
      address,
      notes: input.notes?.trim() || null,
      currency: this.currency,
      total: money(items.reduce((s, i) => s + i.qty * i.unitPrice, 0)),
      proposedAfterMessageId: this.store.maxMessageId(conv.id),
      items,
    });
    this.bus.publish({ type: 'order', kind: 'proposed', order });
    return order;
  }

  /**
   * Step 2: only valid after the customer wrote something following the recap, and the quoted words must really
   * appear in such a message. Prices and stock are re-checked, so a stale recap can never be confirmed.
   */
  async confirm(conv: Conversation, orderId: number, quote: string): Promise<Order> {
    const order = this.store.getOrder(orderId);
    if (!order || order.conversationId !== conv.id) throw new ToolError(`There is no order #${orderId} in this conversation.`);
    if (order.status !== 'pending_confirmation') {
      throw new ToolError(`Order #${orderId} is "${order.status}", not waiting for confirmation. Call propose_order again if the customer still wants it.`);
    }
    const q = norm(quote);
    const rawQuote = quote.trim().toLowerCase(); // emoji-only answers such as a thumbs up have no letters to compare
    if (!q && !rawQuote) throw new ToolError('customer_confirmation_quote is empty. Quote the customer\'s own words.');
    const replies = this.store.userMessagesAfter(conv.id, order.proposedAfterMessageId);
    if (replies.length === 0) {
      throw new ToolError('The customer has not answered since the recap. Show them the recap and wait for their reply. Do not confirm yet.');
    }
    const matches = (content: string) => (q ? norm(content).includes(q) : content.toLowerCase().includes(rawQuote));
    if (!replies.some((m) => matches(m.content))) {
      throw new ToolError('That quote does not appear in the customer\'s messages after the recap. Quote their exact words, or ask them again.');
    }

    for (const it of order.items) {
      const p = await this.stock.get(it.sku);
      if (!p || p.quantity < it.qty) {
        throw new ToolError(`"${it.name}" is no longer available in the requested quantity. Tell the customer and propose an updated order.`);
      }
      if (p.price !== it.unitPrice) {
        throw new ToolError(`The price of "${it.name}" changed to ${p.price} ${this.currency}. Tell the customer and call propose_order again.`);
      }
    }

    const confirmed = this.store.setOrderStatus(order.id, 'confirmed')!;
    this.bus.publish({ type: 'order', kind: 'confirmed', order: confirmed });
    return confirmed;
  }

  cancelPending(conv: Conversation): Order | null {
    const pending = this.store.getPendingOrder(conv.id);
    if (!pending) return null;
    const cancelled = this.store.setOrderStatus(pending.id, 'cancelled')!;
    this.bus.publish({ type: 'order', kind: 'status', order: cancelled });
    return cancelled;
  }

  /** Used by the dashboard when the owner marks an order fulfilled or cancelled. */
  setStatusByOwner(orderId: number, status: OrderStatus): Order {
    const order = this.store.getOrder(orderId);
    if (!order) throw new ToolError(`No order #${orderId}`);
    const allowed: OrderStatus[] = order.status === 'pending_confirmation' ? ['cancelled'] : ['confirmed', 'fulfilled', 'cancelled'];
    if (order.status === 'superseded' || !allowed.includes(status)) {
      throw new ToolError(`Cannot change order #${orderId} from ${order.status} to ${status}`);
    }
    const updated = this.store.setOrderStatus(orderId, status)!;
    this.bus.publish({ type: 'order', kind: 'status', order: updated });
    return updated;
  }
}
