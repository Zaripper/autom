import { describe, expect, it } from 'vitest';
import { buildHistory } from '../src/agent/agent.js';
import { setup } from './helpers.js';

describe('message ordering and reply tracking', () => {
  it('ignores a webhook retry with the same message id', () => {
    const { store, conv } = setup();
    expect(store.addMessage({ conversationId: conv.id, role: 'user', content: 'hi', mid: 'm1' })).not.toBeNull();
    expect(store.addMessage({ conversationId: conv.id, role: 'user', content: 'hi', mid: 'm1' })).toBeNull();
    expect(store.recentMessages(conv.id, 10)).toHaveLength(1);
  });

  it('keeps a reply before a customer message that arrived while it was being written', () => {
    const { store, conv } = setup();
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'first' });
    const upTo = store.maxMessageId(conv.id);
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'second, sent mid-reply' });
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'answer to first', afterId: upTo });
    expect(store.recentMessages(conv.id, 10).map((m) => m.content)).toEqual(['first', 'answer to first', 'second, sent mid-reply']);
    store.markAnswered(conv.id, upTo);
    expect(store.hasUnanswered(conv.id)).toBe(true);
    store.markAnswered(conv.id, store.maxMessageId(conv.id));
    expect(store.hasUnanswered(conv.id)).toBe(false);
  });

  it('finds conversations that were left unanswered while the daemon was off', () => {
    const { store, conv } = setup();
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'anyone there?' });
    expect(store.conversationsNeedingReply()).toEqual([conv.id]);
    store.setMode(conv.id, 'human');
    expect(store.conversationsNeedingReply()).toEqual([]);
  });

  it('builds alternating turns that start and end with the customer', () => {
    const { store, conv } = setup();
    store.addMessage({ conversationId: conv.id, role: 'assistant', content: 'stray', afterId: 0 });
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'a' });
    store.addMessage({ conversationId: conv.id, role: 'user', content: 'b' });
    const h = buildHistory(store.recentMessages(conv.id, 10));
    expect(h).toEqual([{ role: 'user', content: 'a\nb' }]);
  });
});
