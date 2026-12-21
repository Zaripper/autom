import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Bus } from '../bus.js';
import { OrderService, ToolError } from '../orders.js';
import type { StockProvider } from '../stock/provider.js';
import type { Store } from '../store.js';
import type { Conversation, Order, Product } from '../types.js';

export const TOOL_DEFS: Anthropic.Tool[] = [
  {
    name: 'search_products',
    description:
      'Search the store catalog by keywords. Returns matching products with sku, name, price, currency and quantity in stock. ' +
      'Catalog names may be in French, Arabic or English, so if nothing is found retry with synonyms or another language. ' +
      'Never state a price or availability that did not come from a tool result.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, e.g. "nike air 42" or "robe rouge"' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Max results (default 5)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_product',
    description: 'Get one product by exact sku, with live price and quantity in stock.',
    input_schema: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] },
  },
  {
    name: 'propose_order',
    description:
      'Save a draft order after you have the items, name, phone and delivery address. Prices come from the stock system, not from you. ' +
      'The draft is NOT final: show the returned recap to the customer and ask them to confirm. Calling this again replaces the previous draft.',
    input_schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: 1 } },
            required: ['sku', 'quantity'],
          },
        },
        customer_name: { type: 'string' },
        phone: { type: 'string' },
        delivery_address: { type: 'string' },
        notes: { type: 'string', description: 'Optional: size, colour, delivery preferences the customer mentioned' },
      },
      required: ['items', 'customer_name', 'phone', 'delivery_address'],
    },
  },
  {
    name: 'confirm_order',
    description:
      'Finalize the draft order. Only call this after the customer clearly agreed to your recap in a message sent AFTER the recap. ' +
      'You must quote their exact words. The call fails if they have not replied yet.',
    input_schema: {
      type: 'object',
      properties: {
        order_id: { type: 'integer' },
        customer_confirmation_quote: {
          type: 'string',
          description: 'The customer\'s own words, copied exactly from their reply, in which they agree to the recap',
        },
      },
      required: ['order_id', 'customer_confirmation_quote'],
    },
  },
  {
    name: 'cancel_pending_order',
    description: 'Discard the draft order when the customer changes their mind.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'handoff_to_human',
    description:
      'Stop answering automatically and flag this chat for the store owner. Use for complaints, refunds, order status, ' +
      'questions the tools and store rules cannot answer, special deals, or when the customer asks for a person.',
    input_schema: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'One sentence for the owner, in English' } },
      required: ['reason'],
    },
  },
];

const searchIn = z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(10).optional() });
const getIn = z.object({ sku: z.string().min(1).max(100) });
const proposeIn = z.object({
  items: z.array(z.object({ sku: z.string().min(1), quantity: z.number().int().min(1).max(1000) })).min(1).max(30),
  customer_name: z.string().max(200),
  phone: z.string().max(50),
  delivery_address: z.string().max(500),
  notes: z.string().max(500).optional(),
});
const confirmIn = z.object({ order_id: z.number().int(), customer_confirmation_quote: z.string().max(1000) });
const handoffIn = z.object({ reason: z.string().max(500) });

export interface ToolContext {
  conversation: Conversation;
  handedOff: boolean;
}

export class ToolRunner {
  constructor(
    private deps: { store: Store; stock: StockProvider; orders: OrderService; bus: Bus; currency: string },
  ) {}

  private product(p: Product) {
    return { sku: p.sku, name: p.name, price: p.price, currency: this.deps.currency, in_stock: p.quantity, description: p.description || undefined };
  }

  private recap(o: Order) {
    return {
      order_id: o.id,
      lines: o.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.qty, unit_price: i.unitPrice, line_total: Math.round(i.qty * i.unitPrice * 100) / 100 })),
      total: o.total,
      currency: o.currency,
      customer_name: o.customerName,
      phone: o.phone,
      delivery_address: o.address,
      notes: o.notes,
    };
  }

  async run(ctx: ToolContext, name: string, input: unknown): Promise<unknown> {
    try {
      return await this.dispatch(ctx, name, input);
    } catch (e) {
      if (e instanceof z.ZodError) throw new ToolError(`Invalid input: ${e.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      throw e;
    }
  }

  private async dispatch(ctx: ToolContext, name: string, input: unknown): Promise<unknown> {
    const { stock, orders, store, bus } = this.deps;
    switch (name) {
      case 'search_products': {
        const a = searchIn.parse(input);
        const found = await stock.search(a.query, a.limit ?? 5);
        return { count: found.length, products: found.map((p) => this.product(p)) };
      }
      case 'get_product': {
        const a = getIn.parse(input);
        const p = await stock.get(a.sku);
        if (!p) throw new ToolError(`No product with sku "${a.sku}".`);
        return this.product(p);
      }
      case 'propose_order': {
        const a = proposeIn.parse(input);
        const order = await orders.propose(ctx.conversation, {
          items: a.items,
          customerName: a.customer_name,
          phone: a.phone,
          deliveryAddress: a.delivery_address,
          notes: a.notes,
        });
        return {
          ...this.recap(order),
          next_step: 'Show this recap to the customer in their language and ask them to confirm. Do NOT call confirm_order until they reply.',
        };
      }
      case 'confirm_order': {
        const a = confirmIn.parse(input);
        const order = await orders.confirm(ctx.conversation, a.order_id, a.customer_confirmation_quote);
        return { ...this.recap(order), status: 'confirmed', next_step: 'Thank the customer, give them the order number and say the team will contact them on their phone number.' };
      }
      case 'cancel_pending_order': {
        const o = orders.cancelPending(ctx.conversation);
        return o ? { cancelled_order_id: o.id } : { cancelled_order_id: null, note: 'There was no draft order.' };
      }
      case 'handoff_to_human': {
        const a = handoffIn.parse(input);
        store.setMode(ctx.conversation.id, 'human');
        ctx.handedOff = true;
        const conversation = store.getConversation(ctx.conversation.id)!;
        bus.publish({ type: 'conversation', conversation, reason: a.reason });
        return { ok: true, note: 'The chat is flagged for the owner. Tell the customer briefly, in their language, that a team member will reply soon.' };
      }
      default:
        throw new ToolError(`Unknown tool "${name}".`);
    }
  }
}
