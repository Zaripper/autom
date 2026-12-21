import type { Config } from '../config.js';
import type { Platform } from '../types.js';

/** Splits a long reply at paragraph, sentence or word boundaries so each part fits a DM (Instagram caps at 1000 bytes). */
export function splitMessage(text: string, max = 800): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (Buffer.byteLength(rest) > max) {
    let cut = Math.min(max, rest.length);
    while (Buffer.byteLength(rest.slice(0, cut)) > max) cut--;
    const window = rest.slice(0, cut);
    const at = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. '), window.lastIndexOf(' '));
    const end = at > cut * 0.4 ? at + 1 : cut;
    parts.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export interface Outbound {
  sendText(platform: Platform, recipientId: string, text: string): Promise<void>;
  sendTyping(platform: Platform, recipientId: string): Promise<void>;
  fetchProfileName(platform: Platform, userId: string): Promise<string | null>;
}

export class MetaClient implements Outbound {
  constructor(private cfg: Config, private log: { warn: (o: unknown, m?: string) => void; info: (o: unknown, m?: string) => void }) {}

  private target(platform: Platform): { base: string; token: string | undefined } {
    const v = this.cfg.meta.graphVersion;
    return platform === 'instagram'
      ? { base: `${this.cfg.meta.instagramApiBase}/${v}`, token: this.cfg.meta.instagramToken }
      : { base: `https://graph.facebook.com/${v}`, token: this.cfg.meta.messengerToken };
  }

  private async call(platform: Platform, path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<unknown> {
    const { base, token } = this.target(platform);
    if (!token) throw new Error(`No access token configured for ${platform}`);
    const res = await fetch(`${base}${path}`, {
      method: init.method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Meta API ${res.status} on ${path}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  }

  async sendText(platform: Platform, recipientId: string, text: string): Promise<void> {
    for (const part of splitMessage(text)) {
      if (this.cfg.dryRun) {
        this.log.info({ platform, recipientId }, `DRY RUN, would send: ${part}`);
        continue;
      }
      await this.call(platform, '/me/messages', {
        method: 'POST',
        body: { recipient: { id: recipientId }, messaging_type: 'RESPONSE', message: { text: part } },
      });
    }
  }

  async sendTyping(platform: Platform, recipientId: string): Promise<void> {
    if (this.cfg.dryRun) return;
    try {
      await this.call(platform, '/me/messages', {
        method: 'POST',
        body: { recipient: { id: recipientId }, sender_action: 'typing_on' },
      });
    } catch {
      /* typing indicators are cosmetic */
    }
  }

  async fetchProfileName(platform: Platform, userId: string): Promise<string | null> {
    if (this.cfg.dryRun) return null;
    try {
      const fields = platform === 'instagram' ? 'name,username' : 'name';
      const r = (await this.call(platform, `/${encodeURIComponent(userId)}?fields=${fields}`, { method: 'GET' })) as {
        name?: string;
        username?: string;
      };
      return r.name ?? (r.username ? `@${r.username}` : null);
    } catch (e) {
      this.log.warn({ err: String(e) }, 'could not fetch customer profile name (needs the right permission, safe to ignore)');
      return null;
    }
  }
}
