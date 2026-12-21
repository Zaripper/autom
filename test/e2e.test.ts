import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { Agent } from '../src/agent/agent.js';
import type { Llm, LlmRequest, LlmResponse } from '../src/agent/llm.js';
import { ToolRunner } from '../src/agent/tools.js';
import { loadConfig } from '../src/config.js';
import { buildDashboardServer } from '../src/dashboard/server.js';
import { Engine } from '../src/engine.js';
import type { Outbound } from '../src/meta/send.js';
import { signBody } from '../src/meta/signature.js';
import { buildWebhookServer } from '../src/meta/webhook.js';
import type { Platform } from '../src/types.js';
import { setup } from './helpers.js';

type Step = (req: LlmRequest) => LlmResponse;
const text = (t: string): LlmResponse => ({ stopReason: 'end_turn', content: [{ type: 'text', text: t } as Anthropic.ContentBlock] });
const tool = (name: string, input: unknown, id = 'tu_1'): LlmResponse => ({
  stopReason: 'tool_use',
  content: [{ type: 'tool_use', id, name, input } as Anthropic.ContentBlock],
});

class ScriptedLlm implements Llm {
  calls: LlmRequest[] = [];
  constructor(private steps: Step[]) {}
  async complete(req: LlmRequest) {
    this.calls.push(JSON.parse(JSON.stringify(req)));
    const step = this.steps.shift();
    if (!step) throw new Error('LLM called more often than the test scripted');
    return step(req);
  }
}

class FakeOutbound implements Outbound {
  sent: { platform: Platform; to: string; text: string }[] = [];
  async sendText(platform: Platform, to: string, t: string) {
    this.sent.push({ platform, to, text: t });
  }
  async sendTyping() {}
  async fetchProfileName() {
    return 'Sara B.';
  }
}

const cfg = loadConfig({ ANTHROPIC_API_KEY: 'x', REPLY_DELAY_MS: '0', META_APP_SECRET: 'sec', META_VERIFY_TOKEN: 'verify-token', DRY_RUN: 'true' } as NodeJS.ProcessEnv);

function build(steps: Step[]) {
  const env = setup();
  const llm = new ScriptedLlm(steps);
  const tools = new ToolRunner({ store: env.store, stock: env.stock, orders: env.orders, bus: env.bus, currency: 'DZD' });
  const agent = new Agent({ llm, store: env.store, tools, systemPrompt: 'system' });
  const meta = new FakeOutbound();
  const engine = new Engine({ cfg, store: env.store, agent, meta, bus: env.bus, log: { info() {}, warn() {}, error() {}, debug() {} } });
  const webhook = buildWebhookServer(cfg, engine);
  const dashboard = buildDashboardServer({ cfg, store: env.store, orders: env.orders, engine, bus: env.bus });
  const send = async (message: string, from = 'cust-9', mid = `m-${Math.random()}`) => {
    const body = JSON.stringify({
      object: 'instagram',
      entry: [{ id: 'page-9', messaging: [{ sender: { id: from }, recipient: { id: 'page-9' }, timestamp: Date.now(), message: { mid, text: message } }] }],
    });
    const res = await webhook.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, 'sec') }, payload: body });
    await engine.idle();
    return res;
  };
  return { ...env, llm, meta, engine, webhook, dashboard, send };
}

describe('webhook security', () => {
  it('answers Meta\'s verification handshake only with the right token', async () => {
    const { webhook } = build([]);
    const ok = await webhook.inject({ url: '/webhook?hub.mode=subscribe&hub.verify_token=verify-token&hub.challenge=12345' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('12345');
    const bad = await webhook.inject({ url: '/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345' });
    expect(bad.statusCode).toBe(403);
  });

  it('rejects unsigned and wrongly signed posts without touching the database', async () => {
    const { webhook, store } = build([]);
    const before = store.listConversations().length;
    const payload = JSON.stringify({ object: 'instagram', entry: [] });
    const a = await webhook.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json' }, payload });
    const b = await webhook.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(payload, 'nope') }, payload });
    expect([a.statusCode, b.statusCode]).toEqual([401, 401]);
    expect(store.listConversations()).toHaveLength(before);
    expect(store.maxMessageId(1)).toBe(0);
  });
});

describe('full sales conversation', () => {
  it('goes from a question to a confirmed order the owner can see', async () => {
    let proposedId = 0;
    const t = build([
      () => tool('search_products', { query: 'Blue sneakers' }),
      (req) => {
        const last = req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
        expect(String(last[0]!.content)).toContain('SNK-42');
        return text('Oui, les baskets bleues 42 sont à 6500 DZD. Vous les voulez ?');
      },
      () => tool('propose_order', { items: [{ sku: 'SNK-42', quantity: 1 }], customer_name: 'Sara Benali', phone: '0555123456', delivery_address: '12 rue Didouche Mourad, Annaba' }),
      (req) => {
        const out = JSON.parse(String((req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!.content));
        proposedId = out.order_id;
        expect(out.total).toBe(6500);
        return text('Récap: 1 x baskets, 6500 DZD, livraison à Annaba. Vous confirmez ?');
      },
      () => tool('confirm_order', { order_id: proposedId, customer_confirmation_quote: 'oui je confirme' }),
      () => text(`Merci Sara ! Commande n°${proposedId} confirmée, l'équipe vous appelle bientôt.`),
    ]);

    expect((await t.send('Bonjour, vous avez des baskets bleues ?')).statusCode).toBe(200);
    expect(t.meta.sent.at(-1)!.text).toContain('6500');

    await t.send('Oui, je les veux. Sara Benali, 0555123456, 12 rue Didouche Mourad, Annaba');
    expect(t.meta.sent.at(-1)!.text).toContain('Vous confirmez');
    expect(t.store.listOrders(['confirmed'])).toHaveLength(0);

    await t.send('Oui, je confirme !');
    expect(t.meta.sent.at(-1)!.text).toContain('confirmée');

    const orders = t.store.listOrders(['confirmed']);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ customerName: 'Sara Benali', phone: '0555123456', total: 6500 });
    expect(orders[0]!.items).toEqual([{ sku: 'SNK-42', name: 'Blue sneakers 42', qty: 1, unitPrice: 6500 }]);

    const api = await t.dashboard.inject({ url: '/api/orders?status=confirmed', headers: { host: `127.0.0.1:${cfg.dashboardPort}` } });
    expect(JSON.parse(api.body)[0]).toMatchObject({ customerName: 'Sara Benali', chat: { platform: 'instagram', displayName: 'Sara B.' } });

    // the model sees the draft order as state on the following turn
    expect(JSON.stringify(t.llm.calls[4]!.system)).toContain(`Draft order #${proposedId}`);
  });

  it('feeds a refused confirmation back to the model so it can recover', async () => {
    const t = build([
      () => tool('propose_order', { items: [{ sku: 'SNK-42', quantity: 1 }], customer_name: 'Sara Benali', phone: '0555123456', delivery_address: '12 rue Didouche Mourad, Annaba' }),
      () => tool('confirm_order', { order_id: 1, customer_confirmation_quote: 'yes' }, 'tu_2'),
      (req) => {
        const r = (req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!;
        expect(r.is_error).toBe(true);
        expect(String(r.content)).toContain('not answered since the recap');
        return text('Voici le récap, vous confirmez ?');
      },
    ]);
    await t.send('je veux les baskets bleues 42, Sara Benali 0555123456 12 rue Didouche Mourad, Annaba');
    expect(t.store.listOrders(['confirmed'])).toHaveLength(0);
    expect(t.meta.sent.at(-1)!.text).toContain('vous confirmez');
  });
});

describe('human handoff and recovery', () => {
  it('stops auto-replying after a handoff and resumes when released', async () => {
    const t = build([
      () => tool('handoff_to_human', { reason: 'Customer wants a refund' }),
      () => text('Un membre de l\'équipe va vous répondre.'),
      () => text('Bonjour, je suis de retour.'),
    ]);
    await t.send('Je veux un remboursement');
    const id = t.store.upsertConversation('instagram', 'cust-9', 'page-9').conversation.id;
    expect(t.meta.sent).toHaveLength(1);
    expect(t.store.getConversation(id)!.mode).toBe('human');

    await t.send('Allô ?');
    expect(t.meta.sent).toHaveLength(1);

    const host = { host: `127.0.0.1:${cfg.dashboardPort}`, 'x-autom': '1', 'content-type': 'application/json' };
    const r = await t.dashboard.inject({ method: 'POST', url: `/api/conversations/${id}/mode`, headers: host, payload: { mode: 'bot' } });
    expect(r.statusCode).toBe(200);
    await t.engine.idle();
    expect(t.meta.sent).toHaveLength(2);
  });

  it('answers messages that arrived while the daemon was down', async () => {
    const t = build([() => text('Désolé pour l\'attente, comment puis-je aider ?')]);
    t.store.addMessage({ conversationId: t.conv.id, role: 'user', content: 'Bonjour ?' });
    expect(t.engine.recover()).toBe(1);
    await t.engine.idle();
    expect(t.meta.sent[0]!.text).toContain('Désolé');
    expect(t.store.hasUnanswered(t.conv.id)).toBe(false);
  });

  it('merges a burst of messages into one reply', async () => {
    const t = build([(req) => text(`got ${(req.messages.at(-1)!.content as string).split('\n').length}`)]);
    const m = (text: string, mid: string) =>
      t.webhook.inject({
        method: 'POST',
        url: '/webhook',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(JSON.stringify({ object: 'instagram', entry: [{ id: 'p', messaging: [{ sender: { id: 'c1' }, recipient: { id: 'p' }, message: { mid, text } }] }] }), 'sec') },
        payload: JSON.stringify({ object: 'instagram', entry: [{ id: 'p', messaging: [{ sender: { id: 'c1' }, recipient: { id: 'p' }, message: { mid, text } }] }] }),
      });
    await Promise.all([m('salam', 'a'), m('chhal el sebbat?', 'b'), m('42', 'c')]);
    await t.engine.idle();
    expect(t.meta.sent).toHaveLength(1);
    expect(t.meta.sent[0]!.text).toBe('got 3');
  });
});

describe('dashboard guards', () => {
  it('refuses foreign Host headers and writes without the X-Autom header', async () => {
    const t = build([]);
    const own = `127.0.0.1:${cfg.dashboardPort}`;
    expect((await t.dashboard.inject({ url: '/api/orders', headers: { host: 'evil.example' } })).statusCode).toBe(403);
    expect((await t.dashboard.inject({ method: 'POST', url: '/api/orders/1/status', headers: { host: own, 'content-type': 'application/json' }, payload: { status: 'fulfilled' } })).statusCode).toBe(403);
    expect((await t.dashboard.inject({ url: '/api/orders', headers: { host: own } })).statusCode).toBe(200);
  });
});
