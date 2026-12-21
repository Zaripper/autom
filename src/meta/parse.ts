import type { IncomingMessage, Platform } from '../types.js';

interface RawMessaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    attachments?: { type?: string }[];
  };
}
interface RawPayload {
  object?: string;
  entry?: { id?: string; messaging?: RawMessaging[] }[];
}

/** Turns a Meta webhook body into plain customer messages. Echoes, receipts and postbacks are dropped. */
export function parseWebhook(body: unknown): IncomingMessage[] {
  const payload = body as RawPayload;
  const platform: Platform | null =
    payload?.object === 'instagram' ? 'instagram' : payload?.object === 'page' ? 'messenger' : null;
  if (!platform) return [];

  const out: IncomingMessage[] = [];
  for (const entry of payload.entry ?? []) {
    for (const ev of entry.messaging ?? []) {
      const msg = ev.message;
      const senderId = ev.sender?.id;
      if (!msg || !msg.mid || !senderId || msg.is_echo) continue;
      const pageId = ev.recipient?.id ?? entry.id ?? '';
      if (senderId === pageId || senderId === entry.id) continue;

      const parts: string[] = [];
      if (msg.text) parts.push(msg.text);
      const kinds = (msg.attachments ?? []).map((a) => a.type ?? 'file');
      if (kinds.length) parts.push(`[the customer sent: ${kinds.join(', ')}. You cannot view attachments yet; ask them to describe it in words.]`);
      if (parts.length === 0) continue;

      out.push({ platform, pageId, senderId, mid: msg.mid, text: parts.join('\n'), timestamp: ev.timestamp ?? Date.now() });
    }
  }
  return out;
}
