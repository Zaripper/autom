import { describe, expect, it } from 'vitest';
import { ToolError } from '../src/orders.js';
import { details, setup } from './helpers.js';

describe('order confirmation gate', () => {
  it('uses prices from the stock system and totals them', async () => {
    const { orders, conv } = setup();
    const o = await orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 2 }, { sku: 'TSH-M', quantity: 1 }], ...details });
    expect(o.status).toBe('pending_confirmation');
    expect(o.total).toBe(2 * 6500 + 1800);
    expect(o.items.map((i) => i.unitPrice)).toEqual([6500, 1800]);
  });

  it('refuses unknown skus, over-ordering and missing details', async () => {
    const { orders, conv } = setup();
    await expect(orders.propose(conv, { items: [{ sku: 'NOPE', quantity: 1 }], ...details })).rejects.toThrow(/Unknown sku/);
    await expect(orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 4 }], ...details })).rejects.toThrow(/Only 3/);
    await expect(orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 1 }], ...details, phone: '12' })).rejects.toThrow(/phone/);
    await expect(orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 1 }], ...details, customerName: '' })).rejects.toThrow(/customer_name/);
  });

  it('cannot be confirmed in the same turn, before the customer replied', async () => {
    const { orders, store, conv } = setup();
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'I want the blue sneakers' });
    const o = await orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 1 }], ...details });
    await expect(orders.confirm(conv, o.id, 'I want the blue sneakers')).rejects.toThrow(/not answered since the recap/);
  });

  it('rejects a quote the customer never wrote', async () => {
    const { orders, store, conv } = setup();
    const o = await orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 1 }], ...details });
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'hmm let me think' });
    await expect(orders.confirm(conv, o.id, 'yes confirm it')).rejects.toThrow(/does not appear/);
  });

  it('confirms when the customer agrees after the recap', async () => {
    const { orders, store, conv, events } = setup();
    const o = await orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 1 }], ...details });
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'recap...', afterId: store.maxMessageId(conv.id) });
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'Oui, je confirme !' });
    const done = await orders.confirm(conv, o.id, 'oui je confirme');
    expect(done.status).toBe('confirmed');
    expect(done.confirmedAt).not.toBeNull();
    expect(events).toContainEqual(expect.objectContaining({ type: 'order', kind: 'confirmed' }));
  });

  it('accepts an emoji-only confirmation', async () => {
    const { orders, store, conv } = setup();
    const o = await orders.propose(conv, { items: [{ sku: 'TSH-M', quantity: 1 }], ...details });
    store.addMessage({ conversationId: conv.id, role: 'user', content: '👍' });
    expect((await orders.confirm(conv, o.id, '👍')).status).toBe('confirmed');
  });

  it('refuses to confirm when stock or price changed since the recap', async () => {
    const { orders, store, stock, conv } = setup();
    const o = await orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 2 }], ...details });
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'ok' });
    stock.products[0]!.price = 7000;
    await expect(orders.confirm(conv, o.id, 'ok')).rejects.toThrow(/price .* changed/);
    stock.products[0]!.price = 6500;
    stock.products[0]!.quantity = 1;
    await expect(orders.confirm(conv, o.id, 'ok')).rejects.toThrow(/no longer available/);
  });

  it('cannot confirm twice and a new proposal supersedes the old one', async () => {
    const { orders, store, conv } = setup();
    const a = await orders.propose(conv, { items: [{ sku: 'SNK-42', quantity: 1 }], ...details });
    const b = await orders.propose(conv, { items: [{ sku: 'TSH-M', quantity: 2 }], ...details });
    expect(store.getOrder(a.id)!.status).toBe('superseded');
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'yes' });
    await expect(orders.confirm(conv, a.id, 'yes')).rejects.toBeInstanceOf(ToolError);
    await orders.confirm(conv, b.id, 'yes');
    await expect(orders.confirm(conv, b.id, 'yes')).rejects.toThrow(/not waiting/);
  });

  it('owner status changes follow the allowed transitions', async () => {
    const { orders, store, conv } = setup();
    const o = await orders.propose(conv, { items: [{ sku: 'TSH-M', quantity: 1 }], ...details });
    expect(() => orders.setStatusByOwner(o.id, 'fulfilled')).toThrow(/Cannot change/);
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'yes' });
    await orders.confirm(conv, o.id, 'yes');
    expect(orders.setStatusByOwner(o.id, 'fulfilled').status).toBe('fulfilled');
  });
});
