// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { generatePushKeys } from './push';
import { b64urlToBytes, bytesToB64url, encryptPayload, sendPush, vapidAuth } from '../../functions/webpush';
import { onRequestPost } from '../../functions/api/push';

describe('phone notifications', () => {
  it('keys made in the app sign valid VAPID tokens for the Cloudflare sender', async () => {
    const k = await generatePushKeys();
    expect(b64urlToBytes(k.publicKey)).toHaveLength(65);
    expect(k.secret.length).toBeGreaterThanOrEqual(32);
    const h = await vapidAuth('https://web.push.apple.com/x', k.publicKey, k.privateKey, 'https://fm360.pages.dev', 1_800_000_000);
    const [, payload] = h.slice(8, h.indexOf(',')).split('.');
    expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(payload)))).toMatchObject({ aud: 'https://web.push.apple.com', sub: 'https://fm360.pages.dev' });
    expect(h).toContain(`k=${k.publicKey}`);
  });

  it('encrypts per phone and posts to the push service with the right headers', async () => {
    const k = await generatePushKeys();
    const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const p256dh = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey)));
    const auth = bytesToB64url(crypto.getRandomValues(new Uint8Array(16)));
    const body = await encryptPayload(new TextEncoder().encode('{"title":"x"}'), p256dh, auth);
    expect(body.length).toBe(16 + 4 + 1 + 65 + 13 + 1 + 16);   // header + payload + padding delimiter + tag
    let seen: RequestInit | undefined;
    const status = await sendPush({ endpoint: 'https://web.push.apple.com/abc', p256dh, auth, payload: { title: 'x' } }, { publicKey: k.publicKey, privateKey: k.privateKey, subject: 'https://fm360.pages.dev' },
      (async (_u: any, init: RequestInit) => { seen = init; return new Response(null, { status: 201 }); }) as any);
    expect(status).toBe(201);
    expect((seen!.headers as any)['Content-Encoding']).toBe('aes128gcm');
  });

  it('the Cloudflare endpoint refuses calls without the shared secret', async () => {
    const env = { PUSH_SECRET: 's'.repeat(32), VAPID_PUBLIC_KEY: 'x', VAPID_PRIVATE_KEY: 'y' };
    const r = await onRequestPost({ request: new Request('https://fm360.pages.dev/api/push', { method: 'POST', body: '{"messages":[]}' }), env });
    expect(r.status).toBe(403);
    const ok = await onRequestPost({ request: new Request('https://fm360.pages.dev/api/push', { method: 'POST', headers: { 'x-push-secret': env.PUSH_SECRET }, body: '{"messages":[]}' }), env });
    expect(await ok.json()).toMatchObject({ sent: 0 });
  });
});
