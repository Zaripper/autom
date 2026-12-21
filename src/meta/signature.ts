import { createHmac, timingSafeEqual } from 'node:crypto';

export function signBody(raw: Buffer | string, secret: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
}

/** Checks Meta's X-Hub-Signature-256 header against every configured app secret. */
export function verifySignature(raw: Buffer, header: string | undefined, secrets: string[]): boolean {
  if (!header) return false;
  const got = Buffer.from(header);
  return secrets.some((secret) => {
    const want = Buffer.from(signBody(raw, secret));
    return want.length === got.length && timingSafeEqual(want, got);
  });
}
