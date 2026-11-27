import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Api } from '../data/api';
import { PermanentError } from '../data/api';
import { enqueue, flush, listOutbox, outboxStatus, retryItem, savePhoto } from './outbox';

/** A fake server that is idempotent on ids, like submit_session in PostgreSQL. */
function fakeServer() {
  const sessions = new Map<string, any>();
  const photos = new Set<string>();
  let online = true;
  let failNextAfterCommit = false;
  const api = {
    async submitSession(p: any) {
      if (!online) throw new Error('Failed to fetch');
      if (p.closing_reading !== undefined && p.closing_reading < (sessions.get(p.id)?.opening_reading ?? 0)) throw new PermanentError('closing lower than opening');
      const ex = sessions.get(p.id);
      if (ex?.status === 'completed') return;               // re-send → no-op
      sessions.set(p.id, { ...ex, ...p, status: p.closing_reading !== undefined ? 'completed' : 'in_progress' });
      if (failNextAfterCommit) { failNextAfterCommit = false; throw new Error('connection lost after commit'); }
    },
    async uploadPhoto(path: string) { if (!online) throw new Error('offline'); photos.add(path); },
  } as unknown as Api;
  return { api, sessions, photos, setOnline: (v: boolean) => (online = v), dropResponseOnce: () => (failNextAfterCommit = true) };
}

beforeEach(async () => {
  // fresh databases per test
  indexedDB.deleteDatabase('kfm-outbox');
  indexedDB.deleteDatabase('kfm-photos');
  for (const i of await listOutbox()) void i;
});

describe('offline outbox', () => {
  it('keeps records while offline and sends them in order when back online', async () => {
    const s = fakeServer();
    s.setOnline(false);
    await savePhoto('sessions/a/opening.jpg', new Blob(['x'], { type: 'image/jpeg' }));
    await enqueue({ kind: 'session', payload: { id: 'a', opening_reading: 20730 } });
    await enqueue({ kind: 'session', payload: { id: 'a', closing_reading: 20819 } });
    const r1 = await flush(s.api);
    expect(r1.stoppedOnNetwork).toBe(true);
    expect((await outboxStatus()).pending).toBe(3);

    s.setOnline(true);
    const r2 = await flush(s.api);
    expect(r2.sent).toBe(3);
    expect((await outboxStatus()).pending).toBe(0);
    expect(s.sessions.get('a')).toMatchObject({ opening_reading: 20730, closing_reading: 20819, status: 'completed' });
    expect(s.photos.has('sessions/a/opening.jpg')).toBe(true);
  });

  it('does not duplicate when the response is lost after the server saved the record', async () => {
    const s = fakeServer();
    await enqueue({ kind: 'session', payload: { id: 'b', opening_reading: 100 } });
    await enqueue({ kind: 'session', payload: { id: 'b', closing_reading: 150 } });
    s.dropResponseOnce();
    await flush(s.api);                 // first op saved, but phone thinks it failed
    expect((await outboxStatus()).pending).toBe(2);
    await flush(s.api);                 // re-sent: same id → no duplicate
    expect(s.sessions.size).toBe(1);
    expect(s.sessions.get('b').closing_reading).toBe(150);
    expect((await outboxStatus()).pending).toBe(0);
  });

  it('parks records the server rejects so they can be reviewed, and continues with the rest', async () => {
    const s = fakeServer();
    await enqueue({ kind: 'session', payload: { id: 'c', opening_reading: 500 } });
    await enqueue({ kind: 'session', payload: { id: 'c', closing_reading: 400 } });   // invalid
    await enqueue({ kind: 'session', payload: { id: 'd', opening_reading: 600 } });
    const r = await flush(s.api);
    expect(r.failed).toBe(1);
    const st = await outboxStatus();
    expect(st.failed).toBe(1);
    expect(st.items[0].lastError).toContain('closing lower');
    expect(s.sessions.has('d')).toBe(true);
    await retryItem(st.items[0].key);
    expect((await outboxStatus()).failed).toBe(0);
  });
});
