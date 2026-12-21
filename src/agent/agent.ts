import type Anthropic from '@anthropic-ai/sdk';
import type { Store } from '../store.js';
import type { Conversation, StoredMessage } from '../types.js';
import { ToolError } from '../orders.js';
import type { Llm } from './llm.js';
import { buildContext } from './prompt.js';
import { TOOL_DEFS, type ToolContext, type ToolRunner } from './tools.js';

const MAX_STEPS = 8;
const HISTORY_LIMIT = 40;

export interface AgentResult {
  /** The reply to send, or null when there is nothing to say. */
  text: string | null;
  /** Highest message id the model has seen; everything up to here counts as answered. */
  upTo: number;
  handedOff: boolean;
}

/** Collapses stored messages into the alternating user/assistant turns the API requires. */
export function buildHistory(messages: StoredMessage[]): Anthropic.MessageParam[] {
  const turns: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const m of messages) {
    const role = m.role === 'user' ? 'user' : 'assistant';
    const text = m.role === 'owner' ? `[Sent manually by the store owner] ${m.content}` : m.content;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += '\n' + text;
    else turns.push({ role, text });
  }
  while (turns.length && turns[0]!.role !== 'user') turns.shift();
  return turns.map((t) => ({ role: t.role, content: t.text }));
}

export class Agent {
  constructor(
    private deps: {
      llm: Llm;
      store: Store;
      tools: ToolRunner;
      systemPrompt: string;
    },
  ) {}

  async reply(conv: Conversation): Promise<AgentResult> {
    const { llm, store, tools, systemPrompt } = this.deps;
    const upTo = store.maxMessageId(conv.id);
    const messages = buildHistory(store.recentMessages(conv.id, HISTORY_LIMIT));
    if (messages.length === 0 || messages[messages.length - 1]!.role !== 'user') {
      return { text: null, upTo, handedOff: false };
    }

    const system: Anthropic.TextBlockParam[] = [
      { type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: buildContext(store.getConversation(conv.id) ?? conv, store.getPendingOrder(conv.id)) },
    ];
    const ctx: ToolContext = { conversation: conv, handedOff: false };

    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await llm.complete({ system, tools: TOOL_DEFS, messages });
      const toolUses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');

      if (res.stopReason !== 'tool_use' || toolUses.length === 0) {
        const text = res.content
          .filter((b): b is Anthropic.TextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n')
          .trim();
        return { text: text || null, upTo, handedOff: ctx.handedOff };
      }

      messages.push({
        role: 'assistant',
        content: res.content.flatMap((b): Anthropic.ContentBlockParam[] =>
          b.type === 'text'
            ? [{ type: 'text', text: b.text }]
            : b.type === 'tool_use'
              ? [{ type: 'tool_use', id: b.id, name: b.name, input: b.input }]
              : [],
        ),
      });

      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        try {
          const out = await tools.run(ctx, tu.name, tu.input);
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
        } catch (e) {
          const message = e instanceof ToolError ? e.message : `Tool failed: ${e instanceof Error ? e.message : String(e)}`;
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: message, is_error: true });
        }
      }
      messages.push({ role: 'user', content: results });
    }

    throw new Error(`Agent did not finish within ${MAX_STEPS} steps for conversation ${conv.id}`);
  }
}
