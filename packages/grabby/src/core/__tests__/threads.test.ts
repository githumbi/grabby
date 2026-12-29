// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { queryUi, getUiRoot } from '../ui/root';
import { createGrabInstance } from '../grab';
import { getSessionId, allSessionIds, getTeamToken, loadIdentity } from '../identity/session';
import { fitThread, makeRoom } from '../toolbar/thread-popover';
import { consumeDeepLink } from '../live/deep-link';
import type { GrabbyAPI, GrabbyComment } from '../types';

const SERVER = 'https://feedback.test';
const OTHER_SESSION = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function serverComment(over: Partial<GrabbyComment> = {}): GrabbyComment {
  return {
    id: 'cmt_11111111',
    createdAt: Date.now() - 86_400_000,
    updatedAt: Date.now() - 86_400_000,
    status: 'open',
    comment: 'Make it green',
    author: { name: 'Amina', anonymous: false, sessionId: getSessionId() },
    page: { route: '/', title: '', viewport: [1200, 800] },
    target: { kind: 'action', tag: 'button', component: null, source: null, stack: [], selector: '#buy', preview: '<button id="buy">Buy</button>', facts: {}, extra: {} },
    screenshot: null,
    framework: 'HTML',
    pin: { x: 0.5, y: 0.5 },
    ...over,
  };
}

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }

describe('comment threads', () => {
  let api: GrabbyAPI;
  let role: 'team' | 'reviewer';
  let onServer: GrabbyComment[];
  let calls: Call[];
  let replyStatus: number;
  /** What a collector from this round on adds; null for an older one. */
  let sharing: { shared: boolean; me: string[] } | null;

  function start(): void {
    api = createGrabInstance({ mode: 'live', server: SERVER, projectKey: 'pk_x', identity: 'ask', screenshots: false });
  }

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '<button id="buy">Buy</button>';
    const buy = document.getElementById('buy')!;
    buy.getBoundingClientRect = () => ({ left: 10, top: 10, right: 90, bottom: 40, width: 80, height: 30, x: 10, y: 10, toJSON: () => ({}) });
    buy.scrollIntoView = () => {};
    role = 'reviewer';
    onServer = [];
    calls = [];
    replyStatus = 201;
    sharing = { shared: false, me: ['pub_mine'] };
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(String(init.body)) as unknown : null;
      calls.push({ url, method, headers: (init.headers ?? {}) as Record<string, string>, body });
      if (url === `${SERVER}/v1/threads`) return Response.json({ role, ...(role === 'reviewer' ? sharing : null), comments: onServer });
      const reply = /\/v1\/comments\/([^/]+)\/replies$/.exec(url);
      if (reply && method === 'POST') {
        if (replyStatus !== 201) return new Response('{}', { status: replyStatus });
        const c = onServer.find((x) => x.id === reply[1])!;
        const sent = (body as { reply: { id: string; text: string; name?: string | null } }).reply;
        c.replies = [...(c.replies ?? []), { id: sent.id, createdAt: Date.now(), text: sent.text, author: { name: sent.name ?? null, role, ...(role === 'reviewer' ? { ref: 'pub_mine' } : {}) } }];
        return Response.json({ ok: true, comment: c }, { status: 201 });
      }
      const approval = /\/v1\/comments\/([^/]+)\/approval$/.exec(url);
      if (approval && method === 'POST') {
        const c = onServer.find((x) => x.id === approval[1])!;
        const { approved, name } = body as { approved: boolean; name?: string };
        if (approved) c.approved = { at: 1, by: name ?? c.author.name };
        else delete c.approved;
        return Response.json({ ok: true, comment: c });
      }
      if (method === 'PATCH') {
        const c = onServer.find((x) => url.endsWith(`/${x.id}`))!;
        c.status = (body as { status: 'open' | 'resolved' }).status;
        return Response.json({ ok: true });
      }
      return new Response('{}', { status: 201 });
    }));
  });

  afterEach(() => {
    api?.dispose();
    vi.unstubAllGlobals();
  });

  const marker = (id: string) => queryUi<HTMLButtonElement>(`[data-grabby-marker="${id}"]`);
  // A removed marker fades out for a moment before it leaves the page.
  const shownMarker = () => queryUi('.grabby-marker:not(.grabby-marker-out)');
  const thread = () => queryUi('#__grabby-thread__');
  const threadButton = (attr: string) => queryUi<HTMLButtonElement>(`#__grabby-thread__ [${attr}]`);

  /** Types a reply the way a browser would, so the send button wakes up. */
  function typeReply(text: string): void {
    const box = queryUi<HTMLTextAreaElement>('#__grabby-thread__ textarea')!;
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('brings back a reviewer\'s earlier comments, with the team\'s replies', async () => {
    onServer = [serverComment({ replies: [{ id: 'rpl_11111111', createdAt: Date.now(), text: 'Which green?', author: { name: 'Sam', role: 'team' } }] })];
    start();
    await wait();
    expect(api.getComments().map((c) => c.id)).toEqual(['cmt_11111111']);
    expect(api.getComments()[0].sync).toBe('sent');
    const load = calls.find((c) => c.url.endsWith('/v1/threads'))!;
    expect(load.headers['X-Grabby-Session']).toBe(getSessionId());
    expect(load.headers.Authorization).toBeUndefined();

    const pin = marker('cmt_11111111')!;
    expect(pin.classList.contains('grabby-marker-unread')).toBe(true);
    pin.click();
    expect(thread()?.textContent).toContain('Make it green');
    expect(thread()?.textContent).toContain('Which green?');
    expect(marker('cmt_11111111')!.classList.contains('grabby-marker-unread')).toBe(false);
  });

  it('sends a reply and shows it in the thread', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    typeReply('The brand green');
    threadButton('data-grabby-thread-reply')!.click();
    await wait();
    const sent = calls.find((c) => c.url.endsWith('/replies'))!;
    expect((sent.body as { reply: { text: string } }).reply.text).toBe('The brand green');
    expect(thread()?.textContent).toContain('The brand green');
    expect(queryUi<HTMLTextAreaElement>('#__grabby-thread__ textarea')!.value).toBe('');
    expect(api.getComments()[0].replies).toHaveLength(1);
  });

  it('keeps the typed reply when it could not be sent', async () => {
    onServer = [serverComment()];
    replyStatus = 503;
    start();
    await wait();
    marker('cmt_11111111')!.click();
    typeReply('Still here');
    threadButton('data-grabby-thread-reply')!.click();
    await wait();
    expect(queryUi<HTMLTextAreaElement>('#__grabby-thread__ textarea')!.value).toBe('Still here');
    expect(api.getComments()[0].replies).toBeUndefined();
  });

  it('the send button is disabled while the reply is empty', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    const send = () => threadButton('data-grabby-thread-reply')!;
    expect(send().disabled).toBe(true);
    typeReply('Hi');
    expect(send().disabled).toBe(false);
    send().click();
    expect(send().disabled).toBe(true); // sending
    await wait();
    expect(send().disabled).toBe(true); // empty again
  });

  it('shows a reviewer the word Done, not a button', async () => {
    onServer = [serverComment({ status: 'resolved' })];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    expect(threadButton('data-grabby-thread-status')).toBeNull();
    const label = thread()!.querySelector('.grabby-th-done')!;
    expect([label.tagName, label.textContent]).toEqual(['SPAN', 'Done']);
  });

  it('offers no approval on a collector that does not know it', async () => {
    sharing = null;
    onServer = [serverComment()];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    expect(thread()!.querySelector('.grabby-th-status')).toBeNull();
  });

  it('shows the actions with their words under the viewer\'s own comment only', async () => {
    onServer = [serverComment({ replies: [{ id: 'rpl_11111111', createdAt: Date.now(), text: 'Which green?', author: { name: 'Sam', role: 'team' } }] })];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    const rows = [...thread()!.querySelectorAll('.grabby-msg')].map((m) => [...m.querySelectorAll('button')]);
    expect(rows.map((r) => r.map((b) => b.textContent))).toEqual([['Edit', 'Delete'], []]);
    expect(rows[0].every((b) => b.querySelector('svg'))).toBe(true);
  });

  it('keeps the comment and its actions out of the scrolling replies', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    const first = () => thread()!.querySelector('.grabby-th-first')!;
    const list = () => thread()!.querySelector('.grabby-th-list');
    expect(first().textContent).toContain('Make it green');
    expect(list()).toBeNull(); // no replies, so no line or empty list
    typeReply('The brand green');
    threadButton('data-grabby-thread-reply')!.click();
    await wait();
    expect(first().querySelector('[data-grabby-thread-edit]')).not.toBeNull();
    expect(first().nextElementSibling).toBe(list());
    expect([...list()!.querySelectorAll('.grabby-msg-text')].map((e) => e.textContent)).toEqual(['The brand green']);
  });

  describe('editing in the thread', () => {
    const field = () => queryUi<HTMLTextAreaElement>('#__grabby-thread__ .grabby-th-first textarea');
    const replyField = () => queryUi<HTMLTextAreaElement>('#__grabby-thread__ .grabby-th-foot textarea');
    const shown = () => queryUi('#__grabby-thread__ .grabby-th-first .grabby-msg-text')?.textContent;
    const key = (k: string, init: KeyboardEventInit = {}) => (getUiRoot().activeElement ?? document.body)
      .dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
    const resent = () => calls.filter((c) => c.url.endsWith('/v1/comments') && c.method === 'POST');

    beforeEach(async () => {
      onServer = [serverComment()];
      start();
      await wait();
      marker('cmt_11111111')!.click();
    });

    it('turns the comment into a field in the same card', () => {
      const card = thread();
      typeReply('Half a reply');
      threadButton('data-grabby-thread-edit')!.click();
      expect(thread()).toBe(card);
      expect(queryUi('#__grabby-comment-popover__')).toBeNull();
      expect(field()!.value).toBe('Make it green');
      expect(getUiRoot().activeElement).toBe(field());
      expect(field()!.selectionStart).toBe('Make it green'.length);
      expect([...card!.querySelectorAll('.grabby-th-first button')].map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
      expect(replyField()!.disabled).toBe(true);
      expect(threadButton('data-grabby-thread-reply')!.disabled).toBe(true);
      threadButton('data-grabby-cancel-edit')!.click();
      expect(shown()).toBe('Make it green');
      expect(replyField()!.disabled).toBe(false);
      expect(replyField()!.value).toBe('Half a reply');
    });

    it.each(['button', 'Enter'])('saves with %s, sends it again and stays open', async (how) => {
      const card = thread();
      threadButton('data-grabby-thread-edit')!.click();
      field()!.value = 'Make it blue';
      key('Enter', { shiftKey: true });
      expect(field()).not.toBeNull(); // a new line, not a save
      if (how === 'Enter') key('Enter');
      else threadButton('data-grabby-save-edit')!.click();
      expect(thread()).toBe(card);
      expect(field()).toBeNull();
      expect(shown()).toBe('Make it blue');
      expect(replyField()).not.toBeNull(); // still there while the edit is on its way
      expect(api.getComments()[0].comment).toBe('Make it blue');
      await wait();
      expect(resent().map((c) => (c.body as { comment: GrabbyComment }).comment.comment)).toEqual(['Make it blue']);
      expect(thread()).toBe(card);
      expect(shown()).toBe('Make it blue');
    });

    it.each(['', '  ', 'Make it green'])('saving "%s" only leaves the edit', async (text) => {
      threadButton('data-grabby-thread-edit')!.click();
      field()!.value = text;
      threadButton('data-grabby-save-edit')!.click();
      await wait();
      expect(shown()).toBe('Make it green');
      expect(resent()).toHaveLength(0);
    });

    it('Escape leaves the edit first, then the thread', () => {
      threadButton('data-grabby-thread-edit')!.click();
      field()!.value = 'Never mind';
      key('Escape');
      expect(field()).toBeNull();
      expect(shown()).toBe('Make it green');
      key('Escape');
      expect(thread()).toBeNull();
    });

    it('a refresh keeps what is being typed', async () => {
      threadButton('data-grabby-thread-edit')!.click();
      field()!.value = 'Make it blue';
      field()!.setSelectionRange(4, 4);
      onServer = [serverComment({ replies: [{ id: 'rpl_11111111', createdAt: Date.now(), text: 'Which green?', author: { name: 'Sam', role: 'team' } }] })];
      document.dispatchEvent(new Event('visibilitychange'));
      await wait();
      expect(thread()!.textContent).toContain('Which green?');
      expect(field()!.value).toBe('Make it blue');
      expect(field()!.selectionStart).toBe(4);
      expect(getUiRoot().activeElement).toBe(field());
    });
  });

  it('deletes from the thread', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    threadButton('data-grabby-thread-delete')!.click();
    expect(thread()).toBeNull();
    expect(api.getComments()).toHaveLength(0);
  });

  it('the hover card shows who, what and how many replies', async () => {
    window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
    role = 'team';
    const replies = [1, 2].map((n) => ({ id: `rpl_1111111${n}`, createdAt: Date.now(), text: 'Ok', author: { name: 'Sam', role: 'team' as const } }));
    onServer = [serverComment({ replies, author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
    start();
    await wait();
    marker('cmt_11111111')!.dispatchEvent(new MouseEvent('mouseenter'));
    const tip = queryUi('#__grabby-marker-tip__')!;
    expect(tip.hidden).toBe(false);
    expect([...tip.querySelectorAll('.grabby-avatar, .grabby-msg-who, .grabby-msg-text')].map((e) => e.textContent)).toEqual(['A', 'Amina1d ago', 'Make it green']);
    expect(tip.textContent).toContain('2 replies');
    expect(tip.textContent).not.toContain('Click');
  });

  it('hides the hover card while that comment is open, until it is hovered again', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    const pin = marker('cmt_11111111')!;
    const tip = queryUi('#__grabby-marker-tip__')!;
    const hover = () => pin.dispatchEvent(new MouseEvent('mouseenter'));
    const leave = () => pin.dispatchEvent(new MouseEvent('mouseleave'));
    hover();
    expect(tip.hidden).toBe(false);
    pin.click();
    expect(tip.hidden).toBe(true);
    leave();
    hover();
    expect(tip.hidden).toBe(true);
    threadButton('data-grabby-thread-edit')!.click();
    leave();
    hover();
    expect(tip.hidden).toBe(true);
    threadButton('data-grabby-cancel-edit')!.click();
    leave();
    hover();
    expect(tip.hidden).toBe(true);
    threadButton('data-grabby-thread-close')!.click();
    leave();
    hover();
    expect(tip.hidden).toBe(false);
  });

  describe('a reviewer on another device', () => {
    const theirs = (over: Partial<GrabbyComment> = {}, name = 'Amina') =>
      serverComment({ author: { name, anonymous: false, sessionId: OTHER_SESSION, email: 'amina@example.com' }, ...over });
    const replyAvatar = () => queryUi('#__grabby-thread__ .grabby-cp-row .grabby-avatar')!.textContent;

    it('is known by their latest comment, and not asked again', async () => {
      window.history.replaceState(null, '', `/#grabby-c=cmt_11111111&grabby-s=${OTHER_SESSION}`);
      onServer = [theirs({ id: 'cmt_00000000', createdAt: 1 }, 'Old name'), theirs()];
      start();
      await wait(120);
      expect(loadIdentity()).toEqual({ name: 'Amina', anonymous: false });
      expect(replyAvatar()).toBe('A');
    });

    it('keeps a name already saved here', async () => {
      localStorage.setItem('grabby:v1:author', JSON.stringify({ name: 'Zawadi', anonymous: false }));
      window.history.replaceState(null, '', `/#grabby-s=${OTHER_SESSION}&grabby-c=cmt_11111111`);
      onServer = [theirs()];
      start();
      await wait(120);
      expect(loadIdentity()!.name).toBe('Zawadi');
    });

    it('is not taken over in team view', async () => {
      window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
      role = 'team';
      onServer = [serverComment()]; // this browser's own session
      start();
      await wait();
      expect(api.getComments()).toHaveLength(1);
      expect(loadIdentity()).toBeNull();
    });

    it('has their own initial beside the reply field when no name is saved', async () => {
      // Already kept from an earlier visit, so nothing is restored on this load.
      onServer = [serverComment()];
      localStorage.setItem('grabby:v1:comments', JSON.stringify({ v: 1, entries: [serverComment({ sync: 'sent' })] }));
      start();
      await wait();
      expect(loadIdentity()).toBeNull();
      marker('cmt_11111111')!.click();
      expect(replyAvatar()).toBe('A');
    });
  });

  it('never sends replies, status, approval or an old email back with the comment', async () => {
    const mine = serverComment({ approved: { at: 1, by: 'Amina' }, replies: [{ id: 'rpl_11111111', createdAt: 1, text: 'Done', author: { name: null, role: 'team' } }] });
    mine.author.email = 'amina@example.com';
    onServer = [mine];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    threadButton('data-grabby-thread-edit')!.click();
    queryUi<HTMLTextAreaElement>('#__grabby-thread__ .grabby-th-first textarea')!.value = 'Make it blue';
    threadButton('data-grabby-save-edit')!.click();
    await wait();
    const resend = calls.find((c) => c.url.endsWith('/v1/comments') && c.method === 'POST')!;
    const sent = (resend.body as { comment: { author: object } }).comment;
    for (const key of ['replies', 'status', 'approved']) expect(sent).not.toHaveProperty(key);
    expect(sent.author).not.toHaveProperty('email');
    expect(thread()!.textContent).not.toContain('Email');
  });

  describe('client done', () => {
    const status = () => threadButton('data-grabby-thread-status');

    it('a reviewer marks their comment done, and takes it back', async () => {
      onServer = [serverComment()];
      start();
      await wait();
      marker('cmt_11111111')!.click();
      expect(status()!.textContent).toBe('Mark as done');
      status()!.click();
      await wait();
      expect(calls.at(-1)).toMatchObject({ url: `${SERVER}/v1/comments/cmt_11111111/approval`, body: { approved: true } });
      expect(status()!.textContent).toBe('Done');
      expect(status()!.classList.contains('grabby-th-done')).toBe(true);
      expect(api.getComments()[0]).toMatchObject({ status: 'open', approved: { by: 'Amina' } });
      status()!.click();
      await wait();
      expect(calls.at(-1)!.body).toMatchObject({ approved: false });
      expect(status()!.textContent).toBe('Mark as done');
      expect(api.getComments()[0]).not.toHaveProperty('approved');
    });

    it.each(['open', 'resolved'] as const)('the team sees "Client approved" only until it is done (%s)', async (state) => {
      window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
      role = 'team';
      onServer = [serverComment({ status: state, approved: { at: 1, by: 'Amina' }, author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
      start();
      await wait();
      marker('cmt_11111111')!.click();
      expect(thread()!.querySelector('.grabby-th-approved')?.textContent).toBe(state === 'open' ? 'Client approved' : undefined);
      expect(status()!.textContent).toBe(state === 'open' ? 'Mark as done' : 'Done');
      queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!.click();
      if (state === 'resolved') queryUi<HTMLButtonElement>('[data-grabby-tab="done"]')!.click();
      expect(queryUi('.grabby-row-done')!.textContent).toBe(state === 'open' ? 'Client approved' : 'Done');
    });
  });

  describe('shared comments', () => {
    const at = Date.now();
    const theirs = (over: Partial<GrabbyComment> = {}) => serverComment({
      id: 'cmt_22222222', comment: 'Bigger logo', author: { name: 'Baraka', anonymous: false, sessionId: 'pub_aaaaaaaaaaaaaaaa' }, ...over,
    });
    const history = () => queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!;
    const badge = () => history().querySelector('.grabby-badge')!;
    const tab = (name: string) => queryUi<HTMLButtonElement>(`[data-grabby-tab="${name}"]`);
    const rows = () => [...getUiRoot().querySelectorAll<HTMLElement>('.grabby-comment-row')];

    beforeEach(() => { sharing = { shared: true, me: ['pub_mine'] }; });

    it('shows everyone\'s comments, with Edit and Delete only on their own', async () => {
      onServer = [serverComment(), theirs({ createdAt: at - 90_000_000 })];
      start();
      await wait();
      expect(api.getComments().map((c) => c.id)).toEqual(['cmt_11111111']); // the rest stays in memory
      await wait(150);
      expect(localStorage.getItem('grabby:v1:comments')).not.toContain('Bigger logo');
      marker('cmt_22222222')!.click();
      expect(threadButton('data-grabby-thread-edit')).toBeNull();
      expect(threadButton('data-grabby-thread-delete')).toBeNull();
      expect(threadButton('data-grabby-thread-status')!.textContent).toBe('Mark as done');
      marker('cmt_11111111')!.click();
      expect(threadButton('data-grabby-thread-edit')).not.toBeNull();
      expect(queryUi('#__grabby-thread__ input')).toBeNull(); // no name needed on their own
      history().click();
      expect(tab('open')!.textContent).toBe('Open 2');
      expect(rows().map((r) => r.querySelectorAll('.grabby-comment-delete').length)).toEqual([1, 0]);
    });

    it('asks for a name with the first reply on someone else\'s comment, and reads "You" after', async () => {
      const other = { id: 'rpl_00000001', createdAt: 1, text: 'Me too', author: { name: 'Zawadi', role: 'reviewer' as const, ref: 'pub_other' } };
      onServer = [theirs({ replies: [other] })];
      start();
      await wait();
      marker('cmt_22222222')!.click();
      queryUi<HTMLInputElement>('#__grabby-thread__ input')!.value = 'Amina';
      typeReply('I agree');
      threadButton('data-grabby-thread-reply')!.click();
      await wait();
      expect((calls.find((c) => c.url.endsWith('/replies'))!.body as { reply: object }).reply).toMatchObject({ text: 'I agree', name: 'Amina' });
      expect(loadIdentity()).toEqual({ name: 'Amina', anonymous: false });
      expect(queryUi('#__grabby-thread__ input')).toBeNull();
      const who = [...thread()!.querySelectorAll('.grabby-th-list .grabby-msg-who')].map((e) => e.firstChild!.textContent);
      expect(who).toEqual(['Zawadi', 'You']);
    });

    it('tags team replies, so a reviewer named "Team" or like a team member does not read as one', async () => {
      const said = (n: number, name: string | null, role: 'team' | 'reviewer') => ({ id: `rpl_0000000${n}`, createdAt: n, text: 'Ok', author: { name, role, ...(role === 'reviewer' ? { ref: 'pub_other' } : {}) } });
      const names = () => [...thread()!.querySelectorAll('.grabby-th-list .grabby-msg-who')].map((e) => [e.firstChild!.textContent!.trim(), !!e.querySelector('.grabby-team')]);
      onServer = [theirs({ replies: [said(1, 'Sam', 'team'), said(2, null, 'team'), said(3, 'Sam', 'reviewer'), said(4, 'Team', 'reviewer')] })];
      start();
      await wait();
      marker('cmt_22222222')!.click();
      expect(names()).toEqual([['Sam', true], ['', true], ['Sam', false], ['Team', false]]);
      expect(thread()!.querySelector('.grabby-team')!.textContent).toBe('Team');
    });

    it('does not bring back a comment that is being deleted as someone else\'s', async () => {
      onServer = [serverComment()];
      start();
      await wait();
      marker('cmt_11111111')!.click();
      threadButton('data-grabby-thread-delete')!.click();
      document.dispatchEvent(new Event('visibilitychange'));
      await wait();
      expect(shownMarker()).toBeNull();
    });

    it('tells anonymous reviewers apart by their public ref', async () => {
      onServer = [theirs({ author: { name: null, anonymous: true, sessionId: 'pub_ab12cd34ef56ab12' } })];
      start();
      await wait();
      marker('cmt_22222222')!.click();
      expect(thread()!.textContent).toContain('Anonymous ab12');
    });

    it('lists threads with replies on their own tab, newest reply first, and counts the unread', async () => {
      const team = (id: string, text: string, createdAt: number) => ({ id, createdAt, text, author: { name: 'Sam', role: 'team' as const } });
      onServer = [
        serverComment({ replies: [team('rpl_00000001', 'Which green?\nLight or dark', at)] }),
        theirs({ id: 'cmt_33333333', createdAt: at }),
        theirs({ replies: [team('rpl_00000002', 'How big?', at - 1000), { id: 'rpl_00000003', createdAt: at + 1000, text: 'Twice', author: { name: 'Amina', role: 'reviewer', ref: 'pub_mine' } }] }),
      ];
      start();
      await wait();
      expect([badge().textContent, badge().classList.contains('grabby-badge-unread')]).toEqual(['1', true]);
      history().click();
      expect(rows()).toHaveLength(3);
      expect(tab('replies')!.textContent).toBe('With replies 1');
      tab('replies')!.click();
      expect(tab('replies')!.getAttribute('aria-selected')).toBe('true');
      expect(rows().map((r) => r.dataset.grabbyCommentId)).toEqual(['cmt_22222222', 'cmt_11111111']);
      expect(rows().map((r) => r.querySelector('.grabby-row-reply')!.textContent)).toEqual(['You: Twice', 'Sam Team Which green?']);
      expect(rows().map((r) => !!r.querySelector('.grabby-row-dot'))).toEqual([false, true]);

      marker('cmt_11111111')!.click();
      expect([badge().textContent, badge().classList.contains('grabby-badge-unread')]).toEqual(['3', false]); // back to the count
      api.dispose();
      start();
      await wait();
      history().click();
      expect(tab('replies')!.getAttribute('aria-selected')).toBe('true'); // remembered
      expect(tab('replies')!.textContent!.trim()).toBe('With replies');
    });

    it('keeps done comments on their own tab, and approved ones open', async () => {
      onServer = [serverComment({ approved: { at: 1, by: 'Amina' } }), theirs({ status: 'resolved' })];
      sessionStorage.setItem('grabby:v1:tab', 'all'); // from an earlier version
      start();
      await wait();
      history().click();
      expect([tab('open')!.textContent, tab('done')!.textContent]).toEqual(['Open 1', 'Done 1']);
      expect(tab('open')!.getAttribute('aria-selected')).toBe('true');
      expect(rows().map((r) => r.dataset.grabbyCommentId)).toEqual(['cmt_11111111']);
      expect(queryUi('.grabby-row-done')!.textContent).toBe('Client approved');
      tab('done')!.click();
      expect(rows().map((r) => r.dataset.grabbyCommentId)).toEqual(['cmt_22222222']);
      expect(sessionStorage.getItem('grabby:v1:tab')).toBe('done');
      tab('replies')!.click();
      expect(queryUi('.grabby-panel-empty')!.textContent).toBe('No replies yet');
    });

    it('says so in one line when a tab is empty', async () => {
      start();
      await wait();
      history().click();
      expect(queryUi('.grabby-panel-empty')!.textContent).toBe('No open comments');
      tab('done')!.click();
      expect(queryUi('.grabby-panel-empty')!.textContent).toBe('Nothing done yet');
    });

    it('counts every open comment the viewer can see on the toolbar button', async () => {
      onServer = [serverComment(), theirs(), theirs({ id: 'cmt_33333333' }), theirs({ id: 'cmt_44444444', status: 'resolved' })];
      start();
      await wait();
      expect(badge().textContent).toBe('3');
      expect(history().getAttribute('aria-label')).toBe('Comments (3)');
    });

    it.each([[99, '99', false], [118, '118', true], [1000, '999+', true]])('shows the real count for %i open comments', async (n, text, wide) => {
      onServer = Array.from({ length: n }, (_, i) => theirs({ id: `cmt_${String(i).padStart(8, '0')}`, page: { route: '/other', title: '', viewport: [1200, 800] } }));
      start();
      await wait(60);
      expect(badge().textContent).toBe(text);
      expect(history().classList.contains('grabby-btn-wide')).toBe(wide);
      expect(queryUi('.grabby-btn-expand .grabby-badge')!.textContent).toBe(text);
      history().click();
      expect(tab('open')!.textContent).toBe(`Open ${n}`);
    });

    it('flags an unread reply on a comment already kept here', async () => {
      const c = serverComment({ sync: 'sent', replies: [{ id: 'rpl_00000001', createdAt: 1, text: 'Which green?', author: { name: 'Sam', role: 'team' } }] });
      localStorage.setItem('grabby:v1:comments', JSON.stringify({ v: 1, entries: [c] }));
      onServer = [c];
      start();
      await wait();
      expect(badge().classList.contains('grabby-badge-unread')).toBe(true);
      expect(marker('cmt_11111111')!.classList.contains('grabby-marker-unread')).toBe(true);
    });
  });

  it('the team sees everyone\'s comments on the page and can mark one done', async () => {
    window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
    role = 'team';
    onServer = [serverComment({ author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
    start();
    await wait();
    expect(window.location.hash).toBe('');
    expect(getTeamToken()).toBe('ik_abcdefghijklmnopqrstuv');
    const load = calls.find((c) => c.url.endsWith('/v1/threads'))!;
    expect(load.headers.Authorization).toBe('Bearer ik_abcdefghijklmnopqrstuv');
    expect(load.headers['X-Grabby-Session']).toBeUndefined();
    // Someone else's comment is shown, but never saved as this browser's own.
    expect(api.getComments()).toHaveLength(0);

    marker('cmt_11111111')!.click();
    expect(thread()?.textContent).toContain('Amina');
    // Nothing here is theirs to edit.
    expect(threadButton('data-grabby-thread-edit')).toBeNull();
    expect(threadButton('data-grabby-thread-delete')).toBeNull();
    expect(threadButton('data-grabby-thread-status')!.textContent).toBe('Mark as done');
    threadButton('data-grabby-thread-status')!.click();
    await wait();
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ status: 'resolved' });
    expect(marker('cmt_11111111')!.classList.contains('grabby-marker-done')).toBe(true);
    const tick = threadButton('data-grabby-thread-status')!;
    expect(tick.textContent).toBe('Done');
    expect(tick.title).toBe('Reopen');
    expect(tick.getAttribute('aria-label')).toBe('Reopen');
    expect(tick.classList.contains('grabby-th-done')).toBe(true);
    tick.click();
    await wait();
    expect(marker('cmt_11111111')!.classList.contains('grabby-marker-done')).toBe(false);
    expect(threadButton('data-grabby-thread-status')!.textContent).toBe('Mark as done');
  });

  it('asks a team member for a name with their first reply, and sends it', async () => {
    window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
    role = 'team';
    onServer = [serverComment({ author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    queryUi<HTMLInputElement>('#__grabby-thread__ input[type="text"]')!.value = 'Sam';
    typeReply('Which green?');
    threadButton('data-grabby-thread-reply')!.click();
    await wait();
    expect((calls.find((c) => c.url.endsWith('/replies'))!.body as { reply: { name: string } }).reply.name).toBe('Sam');
    expect(queryUi('#__grabby-thread__ input[type="text"]')).toBeNull();
  });

  it('opens the comment a reply email links to, on another device', async () => {
    window.history.replaceState(null, '', `/#grabby-c=cmt_11111111&grabby-s=${OTHER_SESSION}`);
    onServer = [serverComment({ author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
    start();
    expect(window.location.hash).toBe('');
    expect(allSessionIds()).toEqual([getSessionId(), OTHER_SESSION]);
    await wait(120);
    const load = calls.find((c) => c.url.endsWith('/v1/threads'))!;
    expect(load.headers['X-Grabby-Session']).toBe(`${getSessionId()},${OTHER_SESSION}`);
    expect(thread()?.textContent).toContain('Make it green');
    // It is theirs: they can edit it here too.
    expect(threadButton('data-grabby-thread-edit')).not.toBeNull();
  });

  const elsewhere = (route: string) => serverComment({ page: { route, title: '', viewport: [1200, 800] } });

  it('goes to the linked comment\'s route on a hash-routed site, and opens it there', async () => {
    window.history.replaceState(null, '', '/#grabby-c=cmt_11111111');
    onServer = [elsewhere('/#/orders')];
    start();
    await wait(600);
    expect(window.location.hash).toBe('#/orders');
    expect(thread()?.textContent).toContain('Make it green');
    // No reload happened, so nothing is left over to open on the next one.
    expect(sessionStorage.getItem('grabby:v1:open')).toBeNull();
  });

  it('goes to the linked comment\'s route once when the site sends the viewer back', async () => {
    window.history.replaceState(null, '', '/#grabby-c=cmt_11111111');
    onServer = [elsewhere('/#/orders')];
    start();
    await wait(60);
    expect(window.location.hash).toBe('#/orders');
    window.history.replaceState(null, '', '/#/login');
    await wait(700);
    expect(window.location.hash).toBe('#/login');
    expect(thread()).toBeNull();
  });

  it('does not navigate again after arriving from another page', async () => {
    sessionStorage.setItem('grabby:v1:open', 'cmt_11111111');
    onServer = [elsewhere('/#/orders')];
    start();
    await wait(400);
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem('grabby:v1:open')).toBeNull();
  });

  it('never follows a comment\'s route off the site', async () => {
    window.history.replaceState(null, '', '/#grabby-c=cmt_11111111');
    onServer = [elsewhere('//elsewhere.test/#/orders')];
    start();
    await wait(60);
    expect(sessionStorage.getItem('grabby:v1:open')).toBeNull();
    expect(window.location.href).not.toContain('elsewhere');
  });

  it('opens a comment on another route from the list', async () => {
    onServer = [elsewhere('/#/orders')];
    start();
    await wait();
    queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!.click();
    queryUi('[data-grabby-comment-id="cmt_11111111"]')!.click();
    await wait(600);
    expect(window.location.hash).toBe('#/orders');
    expect(thread()?.textContent).toContain('Make it green');
  });

  describe('a comment whose element is gone', () => {
    const gone = (route = '/') => serverComment({
      page: { route, title: '', viewport: [1200, 800] },
      target: { ...serverComment().target, selector: '#gone' },
      replies: [{ id: 'rpl_11111111', createdAt: 1, text: 'Which green?', author: { name: 'Sam', role: 'team' } }],
    });
    const openRow = () => {
      queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!.click();
      const row = queryUi('[data-grabby-comment-id="cmt_11111111"]')!;
      row.click();
    };
    const about = () => thread()!.querySelector('.grabby-th-about')!.textContent;

    it('opens from the list with no anchor and no outline, and can be answered', async () => {
      onServer = [gone()];
      start();
      await wait();
      openRow();
      expect(queryUi('.grabby-comment-row')!.classList.contains('grabby-comment-missing')).toBe(true);
      await wait(1000);
      expect(thread()).toBeNull(); // still looking
      await wait(800);
      expect(thread()!.textContent).toContain('Which green?');
      expect(about()).toContain('no longer on this page');
      const box = thread() as HTMLElement;
      expect([box.style.left, box.style.top]).toEqual([`${(window.innerWidth - 320) / 2}px`, '24px']);
      expect(queryUi<HTMLElement>('#__grabby-label__')?.style.display ?? 'none').toBe('none');
      expect(queryUi('[data-grabby-btn="history"] .grabby-badge-unread')).toBeNull();
      typeReply('The brand green');
      threadButton('data-grabby-thread-reply')!.click();
      await wait();
      expect(thread()!.textContent).toContain('The brand green');
      expect(about()).toContain('no longer on this page'); // kept across a refresh
    });

    it('goes to its page first, then opens there', async () => {
      onServer = [gone('/#/orders')];
      start();
      await wait();
      openRow();
      await wait(60);
      expect(window.location.hash).toBe('#/orders');
      expect(thread()).toBeNull();
      await wait(3400);
      expect(about()).toContain('no longer on this page');
    });

    it('does not interrupt a comment started meanwhile', async () => {
      onServer = [gone()];
      start();
      await wait();
      openRow();
      api.activate();
      await wait(1800);
      expect(api.isActive()).toBe(true);
      expect(thread()).toBeNull();
    });

    it('says nothing of the kind when the element is there', async () => {
      onServer = [serverComment()];
      start();
      await wait();
      marker('cmt_11111111')!.click();
      expect(thread()!.textContent).not.toContain('no longer');
    });
  });

  it('moves the open card up for a reply that arrives, but not for Edit', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    const pin = marker('cmt_11111111')!;
    pin.getBoundingClientRect = () => ({ left: 100, top: 500, right: 124, bottom: 524, width: 24, height: 24, x: 100, y: 500, toJSON: () => ({}) });
    pin.click();
    const box = thread() as HTMLElement;
    const list = () => box.querySelector<HTMLElement>('.grabby-th-list');
    let content = 0;
    const listHeight = () => Math.min(content, parseFloat(list()?.style.maxHeight || '320'));
    const size = (el: HTMLElement, key: string, get: () => number) => Object.defineProperty(el, key, { get, configurable: true });
    // jsdom has no layout: 300px of card (340 while editing) around the replies.
    size(box, 'offsetHeight', () => (box.querySelector('[data-grabby-edit]') ? 340 : 300) + (list() ? listHeight() : 0));
    const proto = HTMLElement.prototype;
    const own = { offsetHeight: Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!, scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')! };
    const isList = (el: Element) => el.classList.contains('grabby-th-list');
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return isList(this) ? listHeight() : 0; } });
    Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get(this: Element) { return isList(this) ? content : 0; } });
    try {
      await wait(60);
      const floor = window.innerHeight - 80;
      expect(parseFloat(box.style.top)).toBe(floor - 300);
      content = 600;
      onServer = [serverComment({ replies: [{ id: 'rpl_11111111', createdAt: 1, text: 'Like this', author: { name: 'Sam', role: 'team' } }] })];
      document.dispatchEvent(new Event('visibilitychange'));
      await wait(60);
      expect([parseFloat(box.style.top), list()!.style.maxHeight, list()!.scrollTop]).toEqual([floor - 500, '200px', 600]);
      threadButton('data-grabby-thread-edit')!.click();
      await wait(60);
      expect([parseFloat(box.style.top), list()!.style.maxHeight]).toEqual([floor - 500, '160px']);
    } finally {
      Object.defineProperty(proto, 'offsetHeight', own.offsetHeight);
      Object.defineProperty(Element.prototype, 'scrollHeight', own.scrollHeight);
    }
  });

  it('leaving team view forgets the link and other people\'s comments', async () => {
    window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
    role = 'team';
    onServer = [serverComment({ author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
    start();
    await wait();
    queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!.click();
    const leave = () => queryUi<HTMLButtonElement>('[data-grabby-leave-team]');
    expect(leave()!.parentElement!.textContent).toBe('Team viewLeave');
    calls = [];
    role = 'reviewer';
    onServer = [];
    leave()!.click();
    expect(getTeamToken()).toBeNull();
    expect(shownMarker()).toBeNull();
    expect(queryUi('.grabby-comment-row')).toBeNull();
    expect(leave()).toBeNull();
    await wait();
    const load = calls.find((c) => c.url.endsWith('/v1/threads'))!;
    expect(load.headers.Authorization).toBeUndefined();
    expect(load.headers['X-Grabby-Session']).toBe(getSessionId());
  });

  it('ignores a team list that arrives after leaving', async () => {
    window.history.replaceState(null, '', '/#grabby-team=ik_abcdefghijklmnopqrstuv');
    role = 'team';
    onServer = [serverComment({ author: { name: 'Amina', anonymous: false, sessionId: OTHER_SESSION } })];
    start();
    await wait();
    queryUi<HTMLButtonElement>('[data-grabby-btn="history"]')!.click();
    // The mock still answers as if to the team.
    queryUi<HTMLButtonElement>('[data-grabby-leave-team]')!.click();
    await wait();
    expect(shownMarker()).toBeNull();
  });

  it('keeps the thread beside its marker as the marker moves, until it closes', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    const pin = marker('cmt_11111111')!;
    let left = 100;
    pin.getBoundingClientRect = () => ({ left, top: 200, right: left + 24, bottom: 224, width: 24, height: 24, x: left, y: 200, toJSON: () => ({}) });
    pin.click();
    const box = thread() as HTMLElement;
    expect([box.style.left, box.style.top]).toEqual(['136px', '192px']);
    left = 300;
    await wait(60);
    expect(box.style.left).toBe('336px');
    threadButton('aria-label="Close"')!.click();
    left = 100;
    await wait(60);
    expect(box.style.left).toBe('336px');
  });

  it('keeps the thread clear of the open toolbar', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    const pin = marker('cmt_11111111')!;
    const top = window.innerHeight - 40;
    pin.getBoundingClientRect = () => ({ left: 100, top, right: 124, bottom: top + 24, width: 24, height: 24, x: 100, y: top, toJSON: () => ({}) });
    pin.click();
    const box = thread() as HTMLElement;
    Object.defineProperty(box, 'offsetHeight', { value: 300 });
    await wait(60);
    // 72px for the toolbar and an 8px gap.
    expect(parseFloat(box.style.top) + 300).toBe(window.innerHeight - 80);
  });

  it('outlines an open thread\'s element without offering to select it', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    marker('cmt_11111111')!.click();
    await wait();
    expect(queryUi('#__grabby-label__')!.textContent).toBe('Button “Buy”');
  });

  describe('first-visit tips', () => {
    const tips = () => queryUi('#__grabby-coach__');

    it('show on a first visit', async () => {
      start();
      await wait();
      expect(tips()).not.toBeNull();
    });

    it.each(['grabby-c=cmt_11111111', 'grabby-team=ik_abcdefghijklmnopqrstuv'])('are skipped for a link with %s', (hash) => {
      window.history.replaceState(null, '', `/#${hash}`);
      start();
      expect(tips()).toBeNull();
    });

    it('are skipped when this browser already has comments', () => {
      localStorage.setItem('grabby:v1:comments', JSON.stringify({ v: 1, entries: [serverComment({ sync: 'sent' })] }));
      start();
      expect(tips()).toBeNull();
    });

    it('go away when earlier comments come back', async () => {
      onServer = [serverComment()];
      start();
      expect(tips()).not.toBeNull();
      await wait();
      expect(tips()).toBeNull();
    });
  });

  it('drops a sent comment the team has removed', async () => {
    onServer = [serverComment()];
    start();
    await wait();
    expect(api.getComments()).toHaveLength(1);
    api.dispose();
    onServer = [];
    start();
    await wait();
    expect(api.getComments()).toHaveLength(0);
  });

  it('an older collector without threads changes nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"Not found"}', { status: 404 })));
    localStorage.setItem('grabby:v1:comments', JSON.stringify({ v: 1, entries: [serverComment({ sync: 'sent' })] }));
    start();
    await wait();
    expect(api.getComments()).toHaveLength(1);
    marker('cmt_11111111')!.click();
    expect(thread()).toBeNull();
    expect(getUiRoot().querySelector('#__grabby-comment-popover__ textarea')).not.toBeNull();
  });
});

describe('where the thread card goes', () => {
  // Against the floor (688): a 501px card, of which 300px is replies.
  const fit = (rest: number, replies = 300, want = 400, floor = 688) => fitThread(want, floor, 501, rest, replies);

  it('holds its top while the content grows, and the replies give up the room', () => {
    const before = fit(201);
    expect(before.top).toBe(187);
    expect(before.listMax).toBe(300);
    expect(fit(217)).toEqual({ top: 187, listMax: 284 }); // editing
    expect(fit(201, 900)).toEqual(before); // more replies
    expect(fit(201)).toEqual(before); // editing done
  });

  it('moves up only when the replies are at their minimum', () => {
    expect(fit(441)).toEqual({ top: 187, listMax: 60 });
    expect(fit(461)).toEqual({ top: 167, listMax: 60 });
    expect(fit(461, 40).top).toBe(187); // one short reply needs less
    expect(fit(521, 0).top).toBe(167); // no replies to shrink
    expect(fit(900).top).toBe(12);
  });

  // A marker low on the page: 335 is where a 353px card without replies ends up.
  const low = (opened: number, rest: number, replies: number) => fitThread(400, 688, opened, rest, replies);

  it('opens low on the page with room for a long thread', () => {
    // Squeezed to 250px by the window: 190 of the card, 60 of 900px of replies.
    expect(low(250, 190, 900).listMax).toBe(98);
    const opened = makeRoom(250, 190, 900);
    expect(low(opened, 190, 900)).toEqual({ top: 298, listMax: 200 });
  });

  it('moves up for a new reply, only as far as it needs', () => {
    expect(low(353, 293, 140)).toEqual({ top: 335, listMax: 60 }); // squeezed
    const short = makeRoom(353, 293, 140);
    expect(low(short, 293, 140)).toEqual({ top: 255, listMax: 140 });
    const long = makeRoom(short, 293, 600);
    expect(low(long, 293, 600)).toEqual({ top: 195, listMax: 200 });
    // High on the page there is room already.
    expect(fitThread(100, 688, long, 293, 600).top).toBe(100);
    // Never off the top.
    expect(fitThread(400, 300, makeRoom(200, 293, 600), 293, 600).top).toBe(12);
  });

  it('stays where the replies moved it while editing', () => {
    const opened = makeRoom(353, 293, 600);
    expect(low(opened, 293, 600).top).toBe(195);
    expect(low(opened, 333, 600)).toEqual({ top: 195, listMax: 160 });
    expect(low(opened, 293, 600)).toEqual({ top: 195, listMax: 200 });
  });

  it('follows its marker and the floor', () => {
    expect(fit(201, 300, 100)).toEqual({ top: 100, listMax: 320 });
    expect(fit(201, 300, 400, 748).top).toBe(247);
  });
});

describe('deep links', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('keeps an app\'s own hash and ignores malformed values', () => {
    window.history.replaceState(null, '', '/pricing?x=1#section&grabby-c=bad&grabby-team=short');
    expect(consumeDeepLink()).toEqual({ commentId: null, team: false });
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/pricing?x=1#section');
    expect(getTeamToken()).toBeNull();
  });
});

describe('the name step', () => {
  let api: GrabbyAPI;
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '<button id="buy">Buy</button>';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('/v1/threads') ? Response.json({ role: 'reviewer', comments: [] }) : new Response('{}', { status: 201 }))));
    api = createGrabInstance({ mode: 'live', server: SERVER, projectKey: 'pk_x', identity: 'ask', screenshots: false });
  });
  afterEach(() => { api.dispose(); vi.unstubAllGlobals(); });

  function writeComment(): void {
    const el = document.getElementById('buy')!;
    document.elementFromPoint = () => el;
    api.activate();
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 1, clientY: 1 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const textarea = queryUi<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'Make it green';
    textarea.focus();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true }));
  }

  it('asks for a name only', async () => {
    writeComment();
    expect(queryUi('input[type="email"]')).toBeNull();
    queryUi<HTMLInputElement>('input[type="text"]')!.value = 'Amina';
    queryUi<HTMLButtonElement>('[data-grabby-post]')!.click();
    await wait();
    expect(api.getComments()[0].author).toMatchObject({ name: 'Amina', anonymous: false });
    expect(loadIdentity()).toEqual({ name: 'Amina', anonymous: false });
  });
});
