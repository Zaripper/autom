import { describe, expect, it } from 'vitest';
import { parseWebhook } from '../src/meta/parse.js';
import { splitMessage } from '../src/meta/send.js';
import { signBody, verifySignature } from '../src/meta/signature.js';

describe('signature', () => {
  const raw = Buffer.from('{"a":1}');
  it('accepts a valid signature from any configured secret', () => {
    expect(verifySignature(raw, signBody(raw, 's2'), ['s1', 's2'])).toBe(true);
  });
  it('rejects wrong, missing or tampered signatures', () => {
    expect(verifySignature(raw, signBody(raw, 'other'), ['s1'])).toBe(false);
    expect(verifySignature(raw, undefined, ['s1'])).toBe(false);
    expect(verifySignature(Buffer.from('{"a":2}'), signBody(raw, 's1'), ['s1'])).toBe(false);
    expect(verifySignature(raw, 'sha256=abc', ['s1'])).toBe(false);
  });
});

describe('parseWebhook', () => {
  const event = (extra: object = {}) => ({
    sender: { id: 'cust' },
    recipient: { id: 'page' },
    timestamp: 1,
    message: { mid: 'm1', text: 'salam', ...extra },
  });
  it('reads Instagram and Messenger messages', () => {
    const ig = parseWebhook({ object: 'instagram', entry: [{ id: 'page', messaging: [event()] }] });
    const fb = parseWebhook({ object: 'page', entry: [{ id: 'page', messaging: [event()] }] });
    expect(ig[0]).toMatchObject({ platform: 'instagram', senderId: 'cust', pageId: 'page', text: 'salam' });
    expect(fb[0]).toMatchObject({ platform: 'messenger' });
  });
  it('drops echoes, our own messages, empty events and unknown objects', () => {
    expect(parseWebhook({ object: 'instagram', entry: [{ id: 'page', messaging: [event({ is_echo: true })] }] })).toEqual([]);
    expect(parseWebhook({ object: 'page', entry: [{ id: 'page', messaging: [{ ...event(), sender: { id: 'page' } }] }] })).toEqual([]);
    expect(parseWebhook({ object: 'page', entry: [{ id: 'page', messaging: [{ sender: { id: 'c' }, recipient: { id: 'page' }, read: {} }] }] })).toEqual([]);
    expect(parseWebhook({ object: 'whatsapp_business_account', entry: [] })).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
  });
  it('flags attachments so the model knows it cannot see them', () => {
    const [m] = parseWebhook({ object: 'instagram', entry: [{ id: 'page', messaging: [event({ text: undefined, attachments: [{ type: 'image' }] })] }] });
    expect(m!.text).toContain('image');
  });
});

describe('splitMessage', () => {
  it('keeps every part under the byte limit, including Arabic text', () => {
    const long = ('مرحبا بكم في متجرنا. ' + 'Voici le détail de votre commande. ').repeat(60);
    const parts = splitMessage(long, 800);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(Buffer.byteLength(p)).toBeLessThanOrEqual(800);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(long.trim().replace(/\s+/g, ' '));
  });
  it('leaves short text alone', () => {
    expect(splitMessage('hello')).toEqual(['hello']);
  });
});
