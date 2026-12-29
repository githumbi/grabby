// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createOutbox, type SyncState } from '../sync/outbox';
import { makeComment } from './fixtures';
import type { GrabbyComment } from '../types';

describe('outbox', () => {
  let calls: Array<{ url: string; method: string; headers: Record<string, string> }>;
  let respond: (url: string) => number;

  beforeEach(() => {
    localStorage.clear();
    calls = [];
    respond = () => 201;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string> });
      const status = respond(url);
      return new Response(status < 300 ? '{}' : 'nope', { status });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setup(comment: GrabbyComment) {
    let current = comment;
    const states: SyncState[] = [];
    const outbox = createOutbox({
      server: 'https://feedback.test/',
      projectKey: 'pk_x',
      getComment: (id) => (id === current.id ? current : undefined),
      getScreenshot: async () => new Blob(['img'], { type: 'image/webp' }),
      onState: (_id, s) => states.push(s),
    });
    return { outbox, states, update: (c: GrabbyComment) => { current = c; } };
  }

  const flush = () => new Promise((r) => setTimeout(r, 30));

  it('sends the comment with the project key, then its screenshot with the session', async () => {
    const c = makeComment({ screenshot: { localId: 'x', width: 10, height: 5 } });
    const { outbox, states } = setup(c);
    outbox.send(c.id);
    await flush(); await flush();
    expect(calls.map((x) => `${x.method} ${x.url}`)).toEqual([
      'POST https://feedback.test/v1/comments',
      `PUT https://feedback.test/v1/comments/${c.id}/screenshot?w=10&h=5`,
    ]);
    expect(calls[0].headers['X-Grabby-Key']).toBe('pk_x');
    expect(calls[1].headers['X-Grabby-Session']).toBe(c.author.sessionId);
    expect(states).toEqual(['sent']);
    outbox.dispose();
  });

  it('uploads a screenshot that finished while the comment was in flight', async () => {
    const c = makeComment();
    const { outbox, update } = setup(c);
    respond = (url) => {
      // The screenshot lands mid-request, as it does in the browser.
      if (url.endsWith('/v1/comments')) update({ ...c, screenshot: { localId: 'late', width: 1, height: 1 } });
      return 201;
    };
    outbox.send(c.id);
    outbox.sendScreenshot(c.id); // skipped: the comment job is still queued
    await flush(); await flush();
    expect(calls.some((x) => x.method === 'PUT')).toBe(true);
    outbox.dispose();
  });

  describe('attached images', () => {
    const image = (id: string, localId?: string) => ({ id, type: 'image/webp', width: 8, height: 4, ...(localId ? { localId } : {}) });
    const url = (id: string, aid: string) => `PUT https://feedback.test/v1/comments/${id}/attachments/${aid}?w=8&h=4`;

    it('go after the comment, which never lists them itself', async () => {
      const c = makeComment({ attachments: [image('a1', 'a1'), image('a2', 'a2'), image('a3')] });
      const { outbox } = setup(c);
      outbox.send(c.id);
      await flush(); await flush();
      expect(calls.map((x) => `${x.method} ${x.url}`)).toEqual(['POST https://feedback.test/v1/comments', url(c.id, 'a1'), url(c.id, 'a2')]);
      expect(calls[1].headers).toMatchObject({ 'X-Grabby-Session': c.author.sessionId, 'Content-Type': 'image/webp' });
      const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body));
      expect(body.comment).not.toHaveProperty('attachments');
      outbox.dispose();
    });

    it('are retried, on the next visit too, and reported once refused', async () => {
      const c = makeComment({ attachments: [image('a1', 'a1')] });
      respond = (u) => (u.includes('/attachments/') ? 503 : 201);
      const { outbox } = setup(c);
      outbox.send(c.id);
      await flush(); await flush();
      expect(outbox.isQueued(c.id)).toBe(true);
      outbox.dispose();
      respond = () => 409;
      const failed = vi.fn();
      const next = createOutbox({
        server: 'https://feedback.test', getComment: () => c, getScreenshot: async () => new Blob(['x']), onState: () => {}, onImageFailed: failed,
      });
      await new Promise((r) => setTimeout(r, 600));
      expect(failed.mock.calls).toEqual([[c.id, 'a1']]);
      expect(next.isQueued(c.id)).toBe(false);
      next.dispose();
    });
  });

  it('keeps retrying server errors, persists the queue, and gives up on a 4xx', async () => {
    const c = makeComment();
    respond = () => 503;
    const { outbox, states } = setup(c);
    outbox.send(c.id);
    await flush();
    expect(states).toEqual(['pending']);
    expect(JSON.parse(localStorage.getItem('grabby:v1:outbox')!)[0]).toMatchObject({ id: c.id, attempts: 1 });
    outbox.dispose();

    respond = () => 403;
    const second = setup(c); // a fresh page picks up the saved queue
    await new Promise((r) => setTimeout(r, 600));
    expect(second.states).toEqual(['failed']);
    expect(localStorage.getItem('grabby:v1:outbox')).toBeNull();
    second.outbox.dispose();
  });

  it('sends with keepalive, and flushOnExit re-sends what is still queued', async () => {
    const c = makeComment();
    const init: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, i: RequestInit) => { init.push(i); return new Response('nope', { status: 503 }); }));
    const { outbox } = setup(c);
    outbox.send(c.id);
    await flush();
    expect(init[0].keepalive).toBe(true);
    outbox.flushOnExit();
    expect(init).toHaveLength(2);
    expect(init[1]).toMatchObject({ method: 'POST', keepalive: true });
    // Still queued, so the next visit tries again.
    expect(JSON.parse(localStorage.getItem('grabby:v1:outbox')!)).toHaveLength(1);
    outbox.dispose();
  });

  it('withdraws a deleted comment from the server after the undo window', async () => {
    vi.useFakeTimers();
    const c = makeComment();
    const { outbox } = setup(c);
    outbox.remove(c.id, c.author.sessionId, 8_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(0); // still undoable
    await vi.advanceTimersByTimeAsync(4_000);
    expect(calls.map((x) => `${x.method} ${x.url}`)).toEqual([`DELETE https://feedback.test/v1/comments/${c.id}`]);
    expect(calls[0].headers['X-Grabby-Key']).toBe('pk_x');
    expect(calls[0].headers['X-Grabby-Session']).toBe(c.author.sessionId);
    expect(outbox.isQueued(c.id)).toBe(false);
    outbox.dispose();
  });

  it('Undo cancels the delete before it reaches the server', async () => {
    vi.useFakeTimers();
    const c = makeComment();
    const { outbox } = setup(c);
    outbox.remove(c.id, c.author.sessionId, 8_000);
    expect(outbox.cancelRemove(c.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(0);
    outbox.dispose();
  });

  it('retries a delete the server could not take, treats 404 as done, and persists it', async () => {
    vi.useFakeTimers();
    const c = makeComment();
    respond = () => 503;
    const { outbox } = setup(c);
    outbox.remove(c.id, c.author.sessionId, 0);
    await vi.advanceTimersByTimeAsync(100);
    expect(JSON.parse(localStorage.getItem('grabby:v1:outbox')!)[0]).toMatchObject({ id: c.id, kind: 'delete', session: c.author.sessionId });
    respond = () => 404;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls.filter((x) => x.method === 'DELETE')).toHaveLength(2);
    expect(outbox.isQueued(c.id)).toBe(false);
    outbox.dispose();
  });

  it('drops queued sends for a deleted comment, and sends the delete on page exit', async () => {
    vi.useFakeTimers();
    const c = makeComment();
    respond = () => 503;
    const { outbox } = setup(c);
    outbox.send(c.id);
    await vi.advanceTimersByTimeAsync(100);
    outbox.remove(c.id, c.author.sessionId, 8_000);
    calls = [];
    outbox.flushOnExit();
    expect(calls.map((x) => x.method)).toEqual(['DELETE']);
    // Too late to undo now: the server may already have it.
    expect(outbox.cancelRemove(c.id)).toBe(false);
    outbox.dispose();
  });

  it('keeps retrying for two weeks, then gives up', async () => {
    const c = makeComment();
    respond = () => 503;
    const started = Date.now();
    localStorage.setItem('grabby:v1:outbox', JSON.stringify([{ id: c.id, kind: 'comment', attempts: 50, next: 0, created: started - 13 * 86_400_000 }]));
    const first = setup(c);
    await new Promise((r) => setTimeout(r, 600));
    expect(first.states).toEqual(['pending']); // day 13: still trying, whatever the attempt count
    first.outbox.dispose();

    const saved = JSON.parse(localStorage.getItem('grabby:v1:outbox')!);
    saved[0].created = started - 15 * 86_400_000;
    localStorage.setItem('grabby:v1:outbox', JSON.stringify(saved));
    const second = setup(c);
    await new Promise((r) => setTimeout(r, 600));
    expect(second.states).toEqual(['failed']);
    expect(localStorage.getItem('grabby:v1:outbox')).toBeNull();
    second.outbox.dispose();
  });

  it('gives queues saved by older versions a fresh two weeks', async () => {
    const c = makeComment();
    respond = () => 503;
    localStorage.setItem('grabby:v1:outbox', JSON.stringify([{ id: c.id, kind: 'comment', attempts: 19, next: 0 }]));
    const { outbox, states } = setup(c);
    await new Promise((r) => setTimeout(r, 600));
    expect(states).toEqual(['pending']);
    expect(JSON.parse(localStorage.getItem('grabby:v1:outbox')!)[0].created).toBeGreaterThan(Date.now() - 5_000);
    outbox.dispose();
  });
});
