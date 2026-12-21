import type { Agent } from './agent/agent.js';
import type { Bus } from './bus.js';
import type { Config } from './config.js';
import type { Log } from './log.js';
import type { Outbound } from './meta/send.js';
import type { Store } from './store.js';
import type { IncomingMessage } from './types.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Glue between Meta, the database and the agent.
 * - messages from one customer are handled one at a time, in order
 * - a short delay batches bursts ("hi" / "do you have" / "the blue shoes?") into a single reply
 * - anything unanswered when the daemon was down is answered on startup
 */
export class Engine {
  private timers = new Map<number, NodeJS.Timeout>();
  private running = new Set<number>();
  private dirty = new Set<number>();
  private stopped = false;

  constructor(
    private deps: { cfg: Config; store: Store; agent: Agent; meta: Outbound; bus: Bus; log: Log },
  ) {}

  ingest(msg: IncomingMessage): void {
    const { store, bus, log, meta } = this.deps;
    const { conversation, created } = store.upsertConversation(msg.platform, msg.senderId, msg.pageId);
    const saved = store.addMessage({ conversationId: conversation.id, role: 'user', content: msg.text, mid: msg.mid, createdAt: msg.timestamp });
    if (!saved) {
      log.debug({ mid: msg.mid }, 'duplicate webhook delivery ignored');
      return;
    }
    bus.publish({ type: 'message', conversationId: conversation.id, message: saved });
    log.info({ chat: conversation.id, platform: msg.platform, chars: msg.text.length, mode: conversation.mode }, 'customer message received');

    if (created) {
      void meta.fetchProfileName(msg.platform, msg.senderId).then((name) => {
        if (name) {
          store.setDisplayName(conversation.id, name);
          const fresh = store.getConversation(conversation.id);
          if (fresh) bus.publish({ type: 'conversation', conversation: fresh, reason: 'profile' });
        }
      });
    }
    if (conversation.mode === 'bot') this.schedule(conversation.id);
    else bus.publish({ type: 'conversation', conversation, reason: 'new message while a human is in charge' });
  }

  schedule(conversationId: number, delayMs = this.deps.cfg.replyDelayMs): void {
    if (this.stopped) return;
    const existing = this.timers.get(conversationId);
    if (existing) clearTimeout(existing);
    this.timers.set(
      conversationId,
      setTimeout(() => {
        this.timers.delete(conversationId);
        void this.run(conversationId);
      }, delayMs),
    );
  }

  /** Answer everything that arrived while the daemon was not running. */
  recover(): number {
    const ids = this.deps.store.conversationsNeedingReply();
    for (const id of ids) this.schedule(id, 0);
    return ids.length;
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Resolves when nothing is scheduled or running. Used by tests and shutdown. */
  async idle(): Promise<void> {
    while (this.timers.size > 0 || this.running.size > 0) await new Promise((r) => setTimeout(r, 10));
  }

  private async run(conversationId: number): Promise<void> {
    if (this.running.has(conversationId)) {
      this.dirty.add(conversationId);
      return;
    }
    this.running.add(conversationId);
    try {
      await this.respond(conversationId);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.deps.log.error({ err: message, conversationId }, 'could not answer a customer');
      this.deps.bus.publish({ type: 'error', where: `conversation ${conversationId}`, message });
    } finally {
      this.running.delete(conversationId);
      if (this.dirty.delete(conversationId)) this.schedule(conversationId, 0);
    }
  }

  private async respond(conversationId: number): Promise<void> {
    const { store, agent, meta, bus } = this.deps;
    const conv = store.getConversation(conversationId);
    if (!conv || conv.mode !== 'bot' || !store.hasUnanswered(conversationId)) return;

    void meta.sendTyping(conv.platform, conv.externalId);
    const result = await agent.reply(conv);
    store.markAnswered(conversationId, result.upTo);

    if (result.text) {
      await meta.sendText(conv.platform, conv.externalId, result.text);
      const saved = store.addMessage({ conversationId, role: 'assistant', content: result.text, afterId: result.upTo });
      if (saved) bus.publish({ type: 'message', conversationId, message: saved });
    }
    if (result.handedOff) {
      const fresh = store.getConversation(conversationId);
      if (fresh) bus.publish({ type: 'conversation', conversation: fresh, reason: 'handoff' });
    }
  }

  /** The owner writes to the customer from the dashboard. The bot steps aside for this chat. */
  async ownerReply(conversationId: number, text: string): Promise<void> {
    const { store, meta, bus } = this.deps;
    const conv = store.getConversation(conversationId);
    if (!conv) throw new Error('Unknown conversation');
    if (conv.lastCustomerAt === null || Date.now() - conv.lastCustomerAt > WINDOW_MS) {
      throw new Error('The customer last wrote more than 24 hours ago, so Meta does not allow a free-form reply.');
    }
    await meta.sendText(conv.platform, conv.externalId, text);
    const afterId = store.maxMessageId(conversationId);
    const saved = store.addMessage({ conversationId, role: 'owner', content: text, afterId });
    store.markAnswered(conversationId, afterId);
    if (conv.mode !== 'human') store.setMode(conversationId, 'human');
    if (saved) bus.publish({ type: 'message', conversationId, message: saved });
    const fresh = store.getConversation(conversationId);
    if (fresh) bus.publish({ type: 'conversation', conversation: fresh, reason: 'owner took over' });
  }

  releaseToBot(conversationId: number): void {
    const { store, bus } = this.deps;
    store.setMode(conversationId, 'bot');
    const fresh = store.getConversation(conversationId);
    if (fresh) bus.publish({ type: 'conversation', conversation: fresh, reason: 'handed back to bot' });
    this.schedule(conversationId, 0);
  }
}
