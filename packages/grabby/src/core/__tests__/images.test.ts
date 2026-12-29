// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { queryUi, getUiRoot } from '../ui/root';
import { createGrabInstance } from '../grab';
import { getSessionId } from '../identity/session';
import { drawImage, prepareImage } from '../capture/image';
import { makeComment } from './fixtures';
import type { GrabbyAPI, GrabbyAttachment, GrabbyComment } from '../types';

// jsdom can't decode or encode images.
vi.mock('../capture/image', () => ({ prepareImage: vi.fn(), drawImage: vi.fn() }));

const SERVER = 'https://feedback.test';
const ID = 'cmt_11111111';
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const png = (name = 'a.png') => new File([name], name, { type: 'image/png' });

describe('attached images', () => {
  let api: GrabbyAPI;
  let onServer: GrabbyComment[];
  let takesImages: boolean;
  let role: 'team' | 'reviewer';
  /** Status for each image upload. */
  let upload: () => number;
  let calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }>;
  let chooser: HTMLInputElement | null;

  function start(): void {
    api = createGrabInstance({ mode: 'live', server: SERVER, projectKey: 'pk_x', identity: 'anonymous', screenshots: false });
  }

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '<button id="buy">Buy</button>';
    const buy = document.getElementById('buy')!;
    buy.getBoundingClientRect = () => ({ left: 10, top: 10, right: 90, bottom: 40, width: 80, height: 30, x: 10, y: 10, toJSON: () => ({}) });
    document.elementFromPoint = () => buy;
    vi.mocked(prepareImage).mockImplementation(async (file) => (file.type.startsWith('image/') ? { blob: new Blob(['x'], { type: 'image/webp' }), width: 20, height: 10 } : null));
    vi.mocked(drawImage).mockResolvedValue(true);
    chooser = null;
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) { chooser = this; });
    onServer = [makeComment({ id: ID, comment: 'Make it green', author: { name: 'Amina', anonymous: false, sessionId: getSessionId() }, target: { ...makeComment().target, selector: '#buy' } })];
    takesImages = true;
    role = 'reviewer';
    upload = () => 200;
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      calls.push({ url, method, headers: init.headers as Record<string, string>, body: init.body });
      if (url.endsWith('/v1/threads')) return Response.json({ role, shared: true, me: ['pub_mine'], ...(takesImages ? { attachments: true } : {}), comments: onServer });
      if (url.endsWith('/replies')) {
        const { reply } = JSON.parse(String(init.body)) as { reply: { id: string; text: string } };
        const c = onServer[0];
        c.replies = [...(c.replies ?? []), { id: reply.id, createdAt: 1, text: reply.text, author: { name: null, role, ...(role === 'reviewer' ? { ref: 'pub_mine' } : {}) } }];
        return Response.json({ ok: true, comment: c }, { status: 201 });
      }
      const put = /comments\/([^/]+)\/attachments\/([\w-]{8,64})\?w=(\d+)&h=(\d+)(?:&reply=(.+))?$/.exec(url);
      if (put) {
        const status = upload();
        const c = onServer.find((x) => x.id === put[1]);
        const to = put[5] ? c?.replies?.find((r) => r.id === put[5]) : c;
        if (status === 200 && to) to.attachments = [...(to.attachments ?? []), { id: put[2], type: 'image/webp', width: +put[3], height: +put[4] }];
        return new Response('{}', { status });
      }
      if (url.includes('/v1/attachments/')) return new Response('img', { headers: { 'Content-Type': 'image/webp' } });
      return new Response('{}', { status: 201 });
    }));
  });

  afterEach(() => {
    api.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const all = (selector: string) => [...getUiRoot().querySelectorAll<HTMLElement>(selector)];
  const attach = () => queryUi<HTMLButtonElement>('[data-grabby-attach]');
  const thumbs = () => all('#__grabby-thread__ [data-grabby-image]');
  const puts = () => calls.filter((c) => c.method === 'PUT');
  const openThread = () => queryUi<HTMLButtonElement>(`[data-grabby-marker="${ID}"]`)!.click();

  function choose(...files: File[]): void {
    attach()!.click();
    Object.defineProperty(chooser!, 'files', { value: files, configurable: true });
    chooser!.dispatchEvent(new Event('change'));
  }

  function type(text: string): void {
    const field = all('.grabby-cp-row textarea').at(-1) as HTMLTextAreaElement;
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function newComment(): void {
    api.activate();
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 1, clientY: 1 }));
    document.getElementById('buy')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  it('are not offered by a collector that does not take them', async () => {
    takesImages = false;
    start();
    await wait();
    openThread();
    expect(queryUi('[data-grabby-reply]')).not.toBeNull();
    expect(attach()).toBeNull();
    newComment();
    expect(queryUi('#__grabby-comment-popover__')).not.toBeNull();
    expect(attach()).toBeNull();
  });

  it('go out after a new comment, and stay until the collector lists them', async () => {
    start();
    await wait();
    newComment();
    expect(attach()!.textContent).toBe('Attach image');
    choose(png('1'), png('2'), png('3'), png('4'));
    await wait();
    expect(all('[data-grabby-remove-image]').map((b) => b.textContent)).toEqual(['Remove', 'Remove', 'Remove']);
    expect(attach()).toBeNull();
    all('[data-grabby-remove-image]')[0].click();
    expect(attach()).not.toBeNull();
    type('Like these');
    queryUi<HTMLButtonElement>('[data-grabby-send]')!.click();
    await wait(80);
    const mine = () => api.getComments().find((c) => c.comment === 'Like these')!;
    expect(puts()).toHaveLength(2);
    expect(puts().map((c) => c.url)).toEqual(mine().attachments!.map((a) => `${SERVER}/v1/comments/${mine().id}/attachments/${a.id}?w=20&h=10`));

    // The comment is listed before its images are.
    const ids = mine().attachments!.map((a) => a.id);
    const listed = (attachments?: GrabbyAttachment[]) => {
      onServer = [{ ...mine(), sync: undefined, attachments }];
      document.dispatchEvent(new Event('visibilitychange'));
      return wait();
    };
    await listed();
    expect(mine().attachments!.map((a) => a.localId)).toEqual(ids);
    await listed([{ id: ids[0], type: 'image/webp', width: 20, height: 10 }]);
    expect(mine().attachments!.map((a) => [a.id, a.localId])).toEqual([[ids[0], undefined], [ids[1], ids[1]]]);
    queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!.click();
    expect(queryUi('.grabby-comment-meta')!.textContent).toContain('2 images');
  });

  it('says when a file is not an image', async () => {
    start();
    await wait();
    openThread();
    choose(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    await wait();
    expect(all('[data-grabby-remove-image]')).toHaveLength(0);
    expect(getUiRoot().textContent).toContain('That file isn\'t an image we can use.');
  });

  it('hold the send button while one is still being read', async () => {
    let done = (_: null) => {};
    start();
    await wait();
    openThread();
    vi.mocked(prepareImage).mockImplementationOnce(() => new Promise((r) => { done = r; }));
    type('Like this');
    choose(png());
    const send = queryUi<HTMLButtonElement>('[data-grabby-thread-reply]')!;
    expect(send.disabled).toBe(true);
    done(null);
    await wait();
    expect(send.disabled).toBe(false);
  });

  it('can be pasted, but pasted text stays text', async () => {
    start();
    await wait();
    openThread();
    const paste = (text: string) => {
      const e = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files: [png()], getData: () => text } });
      queryUi('[data-grabby-reply]')!.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(paste('A1\tB1')).toBe(false);
    expect(paste('')).toBe(true);
    await wait();
    expect(all('[data-grabby-remove-image]')).toHaveLength(1);
  });

  it.each(['reviewer', 'team'] as const)('go with a reply from the %s', async (who) => {
    role = who;
    if (who === 'team') window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
    start();
    await wait();
    openThread();
    choose(png());
    await wait();
    type('Like this');
    queryUi<HTMLButtonElement>('[data-grabby-thread-reply]')!.click();
    await wait(80);
    expect(puts()).toHaveLength(1);
    expect(puts()[0].url).toContain(`&reply=${onServer[0].replies![0].id}`);
    expect(puts()[0].headers).toMatchObject({ 'Content-Type': 'image/webp', ...(who === 'team' ? { Authorization: 'Bearer ik_abcdefghijklmnopqrstuv' } : { 'X-Grabby-Session': getSessionId() }) });
    expect(thumbs()).toHaveLength(1);
    expect(all('[data-grabby-remove-image]')).toHaveLength(0); // the reply box is empty again
    expect(api.getComments()[0].replies![0].attachments![0]).not.toHaveProperty('localId');
  });

  it('that cannot be sent leave the reply in place, after another try', async () => {
    let tries = 0;
    upload = () => (++tries === 1 ? 503 : 409);
    start();
    await wait();
    openThread();
    choose(png());
    await wait();
    type('Like this');
    queryUi<HTMLButtonElement>('[data-grabby-thread-reply]')!.click();
    await wait();
    expect(thumbs()).toHaveLength(1); // from the local copy meanwhile
    await wait(1100);
    expect(tries).toBe(2);
    expect(thumbs()).toHaveLength(0);
    expect(queryUi('#__grabby-thread__')!.textContent).toContain('Like this');
    expect(getUiRoot().textContent).toContain('The image couldn\'t be sent');
  });

  it('come from the collector with the thread\'s headers, and open larger on a click', async () => {
    onServer[0].attachments = [{ id: 'att_00000001', type: 'image/webp', width: 1, height: 1 }];
    start();
    await wait();
    openThread();
    await wait();
    const get = calls.find((c) => c.url === `${SERVER}/v1/attachments/att_00000001`)!;
    expect(get.headers).toMatchObject({ 'X-Grabby-Key': 'pk_x', 'X-Grabby-Session': getSessionId() });
    const large = () => queryUi('#__grabby-image__');
    thumbs()[0].click();
    expect(large()!.querySelector('canvas')).not.toBeNull();
    expect(getUiRoot().querySelector('img')).toBeNull();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(large()).toBeNull();
    expect(queryUi('#__grabby-thread__')).not.toBeNull(); // only the image closed
    thumbs()[0].click();
    large()!.click();
    expect(large()).toBeNull();
  });

  it('are gone after a reload when a reply\'s upload never finished', async () => {
    const reply = { id: 'rpl_1', createdAt: 1, text: 'Hi', author: { name: null, role: 'reviewer' as const, ref: 'pub_mine' } };
    onServer[0].replies = [reply];
    const kept = { ...onServer[0], sync: 'sent', replies: [{ ...reply, attachments: [{ id: 'lost', type: 'image/webp', width: 1, height: 1, localId: 'lost' }] }] };
    localStorage.setItem('grabby:v1:comments', JSON.stringify({ v: 1, entries: [kept] }));
    start();
    await wait();
    expect(api.getComments()[0].replies![0]).not.toHaveProperty('attachments');
  });
});
