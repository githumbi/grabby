// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { queryUi, disposeUiRoot } from '../ui/root';
import { createGrabInstance } from '../grab';
import type { GrabbyAPI } from '../types';

describe('live review', () => {
  let api: GrabbyAPI;
  let status = 503;

  /** All the words in the open toolbar, without the comment count. */
  const words = () => [...queryUi('.grabby-toolbar-content')!.querySelectorAll('button:not([data-grabby-btn="history"]), .grabby-toolbar-status')].map((e) => e.textContent).join('');
  const retry = () => queryUi<HTMLButtonElement>('[data-grabby-btn="retry"]');

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '<button id="buy">Buy</button>';
    status = 503;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    api = createGrabInstance({ mode: 'live', server: 'https://feedback.test', projectKey: 'pk_x', identity: 'anonymous', screenshots: false });
  });

  afterEach(() => {
    api.dispose();
    vi.unstubAllGlobals();
  });

  async function comment(el: Element, value: string) {
    document.elementFromPoint = () => el;
    api.activate();
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 1, clientY: 1 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const textarea = queryUi<HTMLTextAreaElement>('textarea')!;
    textarea.value = value;
    textarea.focus();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true }));
    await new Promise((r) => setTimeout(r, 20));
  }

  const leave = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('shows no status while a comment is on its way or once it is sent', async () => {
    expect(words()).toBe('Comment');
    await comment(document.getElementById('buy')!, 'Make it green');
    expect(api.getComments()[0].sync).toBe('pending');
    expect(words()).toBe('Comment');
    status = 201;
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 30));
    expect(api.getComments()[0].sync).toBe('sent');
    expect(words()).toBe('Comment');
  });

  it('offers to send failed comments again, only while there are any', async () => {
    status = 400;
    await comment(document.getElementById('buy')!, 'Make it green');
    expect(api.getComments()[0].sync).toBe('failed');
    expect(retry()!.textContent).toBe('Not sent · Try again');
    expect(leave()).toBe(false);

    status = 201;
    retry()!.click();
    expect(retry()).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(api.getComments()[0].sync).toBe('sent');
    expect(retry()).toBeNull();
    expect(api.getComments()).toHaveLength(1);
  });

  it('warns before leaving while a comment is unsent or half-typed', async () => {
    expect(leave()).toBe(false);
    await comment(document.getElementById('buy')!, 'Make it green');
    expect(leave()).toBe(true); // the server is down, so it's still pending

    status = 201;
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 30));
    expect(leave()).toBe(false);
    const el = document.getElementById('buy')!;
    document.elementFromPoint = () => el;
    api.activate();
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 1, clientY: 1 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    queryUi<HTMLTextAreaElement>('textarea')!.value = 'Half a thought';
    expect(leave()).toBe(true);
  });

  it('close collapses the toolbar to a corner button that opens it again', async () => {
    await comment(document.getElementById('buy')!, 'Make it green'); // server down: pending
    const bar = queryUi('#__grabby-toolbar__')!;
    queryUi<HTMLButtonElement>('[data-grabby-btn="dismiss"]')!.click();
    expect(bar.classList.contains('grabby-toolbar-collapsed')).toBe(true);
    expect(bar.classList.contains('grabby-toolbar-hidden')).toBe(false);
    expect(api.getComments()).toHaveLength(1); // still on its way
    expect(queryUi('[data-grabby-btn="expand"] .grabby-badge')?.textContent).toBe('1');
    expect(sessionStorage.getItem('grabby:v1:collapsed')).toBe('1');

    queryUi<HTMLButtonElement>('[data-grabby-btn="expand"]')!.click();
    expect(bar.classList.contains('grabby-toolbar-collapsed')).toBe(false);
    expect(sessionStorage.getItem('grabby:v1:collapsed')).toBeNull();
  });

  it('stays collapsed on the next page, and opens when selection mode starts', () => {
    queryUi<HTMLButtonElement>('[data-grabby-btn="dismiss"]')!.click();
    api.dispose();
    api = createGrabInstance({ mode: 'live', server: 'https://feedback.test', projectKey: 'pk_x', identity: 'anonymous', screenshots: false });
    const bar = queryUi('#__grabby-toolbar__')!;
    expect(bar.classList.contains('grabby-toolbar-collapsed')).toBe(true);
    api.activate();
    expect(bar.classList.contains('grabby-toolbar-collapsed')).toBe(false);
  });
});
