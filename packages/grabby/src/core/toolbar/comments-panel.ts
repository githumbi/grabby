import type { GrabbyComment, GrabbyReply } from '../types';
import { addStyles, removeStyles, getUiRoot } from '../ui/root';
import { h, svgIcon } from '../ui/dom';
import { safeQuery } from '../utils';
import { authorLabel } from '../capture/export';
import { teamName } from '../ui/comment-card';
import { getScreenshot } from '../storage/screenshot-store';
import { ICON_DELETE, ICON_DISMISS } from './toolbar-icons';
import { describeComment } from '../capture/describe';
import { Z_INDEX_POPOVER, TOOLBAR_POPOVER_OFFSET } from '../constants';

const PANEL_ID = '__grabby-comments__';
const STYLE_ID = 'comments-panel';
/** The chosen tab, for this tab session. */
const TAB_KEY = 'grabby:v1:tab';

type Tab = 'open' | 'replies' | 'done';

const EMPTY: Record<Tab, string> = { open: 'No open comments', replies: 'No replies yet', done: 'Nothing done yet' };

/** Not marked done by the team; one the client approved is still open. */
export const isOpen = (c: GrabbyComment) => c.status !== 'resolved';

export interface CommentsPanel {
  show(comments: GrabbyComment[]): void;
  /** Re-renders with fresh data if the panel is open. */
  refresh(comments: GrabbyComment[]): void;
  hide(): void;
  isVisible(): boolean;
  isPanelElement(el: Element): boolean;
  dispose(): void;
}

export interface CommentsPanelCallbacks {
  onEdit: (comment: GrabbyComment, rowEl: HTMLElement) => void;
  onHover: (comment: GrabbyComment | null) => void;
  onDelete: (comment: GrabbyComment) => void;
  onCopyAll: () => void;
  onClearAll: () => void;
  /** Live mode: forget the stored name so the next comment asks again. */
  onChangeIdentity?: () => void;
  /** Team view: forget the team link in this browser. */
  onLeaveTeam?: () => void;
}

export interface CommentsPanelOptions {
  /**
   * 'live' is for reviewers on a deployed site: their comments go to the
   * server, so there's no Copy all, and each row shows whether it was sent.
   */
  variant?: 'local' | 'live';
  /** Show delivery status on each row (a server is configured). */
  showSync?: boolean;
  /** "Jane", "anonymous", or null when identity isn't used. */
  identityLabel?: () => string | null;
  /** Threads are on: three tabs, and a row opens its thread and shows its last reply and Done. */
  threads?: () => boolean;
  /** The viewer is the site's team. */
  team?: () => boolean;
  /** Has a reply the viewer hasn't opened. */
  isUnread?: (comment: GrabbyComment) => boolean;
  /** Who wrote a reply, as the viewer should read it. */
  replyLabel?: (comment: GrabbyComment, reply: GrabbyReply) => string;
  /** Only the author's own rows get a delete button. Default: every row. */
  isMine?: (comment: GrabbyComment) => boolean;
  /** The page being viewed, to label comments made on other pages. */
  currentRoute?: () => string;
}

const SYNC_LABEL: Record<string, string> = { pending: 'Sending…', sent: 'Sent', failed: 'Not sent' };

export function formatRelativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function vsCodeUri(file: string, line: number | null, column: number | null): string {
  let uri = `vscode://file/${encodeURI(file)}`;
  if (line != null) uri += `:${line}`;
  if (line != null && column != null) uri += `:${column}`;
  return uri;
}

const CSS = `
  #${PANEL_ID} {
    position: fixed;
    bottom: ${TOOLBAR_POPOVER_OFFSET};
    left: 50%;
    transform: translateX(-50%);
    z-index: ${Z_INDEX_POPOVER};
    width: min(420px, calc(100vw - 32px));
    max-height: min(440px, calc(100vh - 120px));
    display: flex;
    flex-direction: column;
    background: var(--grabby-popover-bg, #fff);
    color: var(--grabby-popover-text, #334155);
    border: 1px solid var(--grabby-popover-border, #e2e8f0);
    border-radius: 12px;
    box-shadow: 0 8px 24px var(--grabby-popover-shadow, rgba(0,0,0,.12));
    font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    opacity: 0;
    visibility: hidden;
    transition: opacity .15s ease, visibility .15s ease;
  }
  #${PANEL_ID}.grabby-popover-visible { opacity: 1; visibility: visible; }
  .grabby-panel-header {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 10px 12px 10px 14px;
    border-bottom: 1px solid var(--grabby-popover-border, #e2e8f0);
  }
  .grabby-panel-title { font-weight: 600; font-size: 13px; }
  .grabby-panel-count { color: var(--grabby-text-muted, #94a3b8); font-weight: 500; margin-left: 4px; }
  .grabby-btn {
    font: 600 12px/1 inherit; font-family: inherit;
    padding: 7px 12px; border-radius: 8px; cursor: pointer;
    border: 1px solid var(--grabby-popover-border, #e2e8f0);
    background: transparent; color: var(--grabby-popover-text, #334155);
  }
  .grabby-btn:hover { background: var(--grabby-popover-hover, #f1f5f9); }
  .grabby-btn-primary { background: var(--grabby-accent, #2563eb); border-color: var(--grabby-accent, #2563eb); color: #fff; }
  .grabby-btn-primary:hover { background: var(--grabby-accent-hover, #1d4ed8); }
  .grabby-btn-link { border: none; padding: 4px 6px; color: var(--grabby-text-muted, #94a3b8); font-weight: 500; }
  .grabby-btn-link:hover { color: var(--grabby-accent, #2563eb); background: transparent; }
  .grabby-panel-list { overflow-y: auto; flex: 1; }
  .grabby-panel-empty { padding: 28px 18px; text-align: center; color: var(--grabby-text-muted, #94a3b8); }
  .grabby-panel-empty strong { display: block; color: var(--grabby-popover-text, #334155); margin-bottom: 4px; }
  .grabby-comment-row {
    display: flex; gap: 10px; align-items: flex-start;
    padding: 10px 12px 10px 14px;
    border-bottom: 1px solid var(--grabby-popover-border, #e2e8f0);
    cursor: pointer; position: relative;
  }
  .grabby-comment-row:last-child { border-bottom: none; }
  .grabby-comment-row:hover, .grabby-comment-row:focus-visible { background: var(--grabby-popover-hover, #f1f5f9); outline: none; }
  .grabby-comment-row.grabby-comment-missing { opacity: .6; }
  .grabby-thumb {
    flex-shrink: 0; width: 56px; height: 40px; border-radius: 6px; object-fit: cover; object-position: top left;
    background: var(--grabby-surface, #f1f5f9); border: 1px solid var(--grabby-popover-border, #e2e8f0);
  }
  .grabby-comment-body { flex: 1; min-width: 0; }
  .grabby-comment-text {
    font-weight: 500; color: var(--grabby-popover-text, #334155);
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word;
  }
  .grabby-comment-meta {
    margin-top: 3px; font-size: 11px; color: var(--grabby-text-muted, #94a3b8);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .grabby-comment-meta a { color: inherit; text-decoration: none; }
  .grabby-comment-meta a:hover { color: var(--grabby-accent, #2563eb); text-decoration: underline; }
  .grabby-kind {
    display: inline-block; padding: 0 5px; border-radius: 4px; margin-right: 4px;
    background: var(--grabby-surface, #f1f5f9); color: var(--grabby-toolbar-text, #64748b); font-weight: 600;
  }
  .grabby-comment-delete {
    flex-shrink: 0; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;
    border: none; border-radius: 6px; background: transparent; cursor: pointer; padding: 0;
    color: var(--grabby-text-muted, #94a3b8); opacity: 0; transition: opacity .1s ease;
  }
  .grabby-comment-row:hover .grabby-comment-delete, .grabby-comment-delete:focus-visible { opacity: 1; }
  .grabby-comment-delete:hover { background: var(--grabby-surface, #e2e8f0); color: #dc2626; }
  /* Reviewers get the word as well, always in view. */
  .grabby-comment-delete.grabby-comment-delete-word { width: auto; gap: 4px; padding: 0 6px; opacity: 1; color: #b42318; font-family: inherit; font-size: 12px; font-weight: 500; }
  .grabby-row-done { font-weight: 600; color: #15803d; }
  .grabby-row-who { font-size: 11px; color: var(--grabby-text-muted, #94a3b8); overflow-wrap: anywhere; }
  .grabby-row-who strong { font-size: 13px; font-weight: 600; color: var(--grabby-popover-text, #334155); }
  .grabby-row-dot { display: inline-block; width: 8px; height: 8px; margin-left: 6px; border-radius: 50%; background: #dc2626; }
  .grabby-row-reply { margin-top: 3px; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .grabby-panel-tabs { display: flex; gap: 16px; padding: 0 14px; border-bottom: 1px solid var(--grabby-popover-border, #e2e8f0); }
  .grabby-panel-tabs button {
    padding: 11px 0 9px; border: 0; border-bottom: 2px solid transparent; background: none; cursor: pointer;
    font-family: inherit; font-size: 13px; font-weight: 600; color: var(--grabby-toolbar-text, #64748b);
  }
  .grabby-panel-tabs button[aria-selected="true"] { color: var(--grabby-popover-text, #334155); border-color: var(--grabby-accent, #2563eb); }
  .grabby-panel-tabs .grabby-panel-unread { padding: 1px 6px; border-radius: 8px; background: #dc2626; color: #fff; font-size: 11px; }
  .grabby-comment-row.grabby-comment-resolved .grabby-comment-text { color: var(--grabby-text-muted, #94a3b8); }
  .grabby-sync { font-weight: 600; }
  .grabby-sync-pending { color: #b45309; }
  .grabby-sync-sent { color: #15803d; }
  .grabby-sync-failed { color: #b91c1c; }
  .grabby-panel-footer {
    display: flex; justify-content: space-between; align-items: center;
    padding: 6px 8px 6px 14px; border-top: 1px solid var(--grabby-popover-border, #e2e8f0);
    font-size: 11px; color: var(--grabby-text-muted, #94a3b8);
  }
`;

export function createCommentsPanel(callbacks: CommentsPanelCallbacks, options: CommentsPanelOptions = {}): CommentsPanel {
  const live = options.variant === 'live';
  let panel: HTMLDivElement | null = null;
  let visible = false;
  let objectUrls: string[] = [];
  let shown: GrabbyComment[] = [];
  let tab: Tab = 'open';
  try {
    const saved = sessionStorage.getItem(TAB_KEY);
    if (saved === 'replies' || saved === 'done') tab = saved;
  } catch { /* private mode */ }

  function ensurePanel(): HTMLDivElement {
    if (panel?.isConnected) return panel;
    addStyles(STYLE_ID, CSS);
    panel = h('div', { id: PANEL_ID, role: 'dialog', 'aria-label': 'Comments' });
    getUiRoot().appendChild(panel);
    return panel;
  }

  function revokeThumbs(): void {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls = [];
  }

  function thumbnail(comment: GrabbyComment): HTMLImageElement | null {
    const localId = comment.screenshot?.localId;
    if (!localId) return null;
    const img = h('img', { class: 'grabby-thumb', alt: '', loading: 'lazy' });
    // A page whose img-src CSP forbids blob: URLs gets no thumbnail, not a broken one.
    img.addEventListener('error', () => img.remove(), { once: true });
    getScreenshot(localId).then((blob) => {
      if (!blob || typeof URL.createObjectURL !== 'function') { img.remove(); return; }
      const url = URL.createObjectURL(blob);
      objectUrls.push(url);
      img.src = url;
    }).catch(() => img.remove());
    return img;
  }

  function row(comment: GrabbyComment, showAuthors: boolean): HTMLElement {
    const t = comment.target;
    // Reviewers see what they commented on in plain words; developers see kind, component and file.
    const group = comment.members?.length ? `${comment.members.length} elements` : comment.area ? 'area' : null;
    const meta: Node[] = live
      ? [document.createTextNode(`${describeComment(comment)} `)]
      : [h('span', { class: 'grabby-kind' }, group ?? t.kind)];
    if (!live) {
      if (t.component) meta.push(document.createTextNode(`${t.component} `));
      if (t.source) {
        meta.push(h('a', {
          href: vsCodeUri(t.source.file, t.source.line, t.source.column),
          title: `Open ${t.source.file} in VS Code`,
          onclick: (e: Event) => e.stopPropagation(),
        }, `${basename(t.source.file)}${t.source.line != null ? `:${t.source.line}` : ''}`));
      } else if (!t.component) {
        meta.push(document.createTextNode(`<${t.tag}>`));
      }
    }
    const threads = options.threads?.() === true;
    const mine = options.isMine?.(comment) ?? true;
    const route = options.currentRoute?.();
    const resolved = threads && comment.status === 'resolved';
    const when = formatRelativeTime(comment.createdAt);
    const tail = [
      showAuthors && !live ? authorLabel(comment.author) : '',
      live && route !== undefined && comment.page.route !== route ? comment.page.route : '',
      threads ? '' : when,
    ].filter(Boolean);
    if (tail.length) meta.push(document.createTextNode(` · ${tail.join(' · ')}`));
    if (options.showSync && comment.sync && !(threads && (resolved || comment.sync === 'sent'))) {
      meta.push(document.createTextNode(' · '));
      meta.push(h('span', { class: `grabby-sync grabby-sync-${comment.sync}` }, SYNC_LABEL[comment.sync] ?? comment.sync));
    }

    const images = comment.attachments?.length;
    if (images) meta.push(document.createTextNode(` · ${images} image${images === 1 ? '' : 's'}`));

    let who: HTMLElement | null = null;
    let reply: HTMLElement | null = null;
    if (threads) {
      const state = resolved ? 'Done' : comment.approved ? 'Client approved' : null;
      who = h('div', { class: 'grabby-row-who' },
        h('strong', null, mine ? 'You' : authorLabel(comment.author)), ` · ${when}`,
        state && ' · ', state && h('span', { class: 'grabby-row-done' }, state),
        options.isUnread?.(comment) && h('span', { class: 'grabby-row-dot', role: 'img', 'aria-label': 'New reply', title: 'New reply' }),
      );
      const last = comment.replies?.at(-1);
      if (last) reply = h('div', { class: 'grabby-row-reply' }, ...(last.author.role === 'team'
        ? [h('strong', null, ...teamName(last.author.name)), ' ']
        : [h('strong', null, `${options.replyLabel?.(comment, last) ?? ''}: `)]), last.text.trim().split('\n')[0]);
    }

    const del = mine ? h('button', {
      type: 'button',
      class: `grabby-comment-delete${live ? ' grabby-comment-delete-word' : ''}`,
      'aria-label': 'Delete comment',
      title: 'Delete comment',
      onclick: (e: Event) => { e.stopPropagation(); callbacks.onDelete(comment); },
    }, svgIcon(live ? ICON_DELETE : ICON_DISMISS), live && 'Delete') : null;

    const el = h('div', {
      class: 'grabby-comment-row',
      role: 'button',
      tabindex: '0',
      'aria-label': `${threads ? 'Open' : 'Edit'} comment: ${comment.comment}`,
      dataset: { grabbyCommentId: comment.id },
    },
      thumbnail(comment),
      h('div', { class: 'grabby-comment-body' },
        who,
        h('div', { class: 'grabby-comment-text' }, comment.comment),
        reply,
        h('div', { class: 'grabby-comment-meta' }, ...meta),
      ),
      del,
    );
    // On another page the element can't be here; that isn't worth dimming.
    if (!safeQuery(t.selector) && (route === undefined || comment.page.route === route)) el.classList.add('grabby-comment-missing');
    if (resolved) el.classList.add('grabby-comment-resolved');
    el.addEventListener('mouseenter', () => callbacks.onHover(comment));
    el.addEventListener('mouseleave', () => callbacks.onHover(null));
    el.addEventListener('click', (e) => { e.stopPropagation(); callbacks.onEdit(comment, el); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); callbacks.onEdit(comment, el); }
      if (mine && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); callbacks.onDelete(comment); }
    });
    return el;
  }

  /** "Open", "With replies" and "Done". */
  function tabs(all: GrabbyComment[]): HTMLElement {
    const button = (id: Tab, label: string, count: number, cls = 'grabby-panel-count') => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(id === tab), 'data-grabby-tab': id,
      onclick: (e: Event) => {
        e.stopPropagation();
        tab = id;
        try { sessionStorage.setItem(TAB_KEY, id); } catch { /* private mode */ }
        render(shown);
        panel?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      },
    }, `${label} `, (id !== 'replies' || count > 0) && h('span', { class: cls }, String(count)));
    const open = all.filter(isOpen).length;
    return h('div', { class: 'grabby-panel-tabs', role: 'tablist' },
      button('open', 'Open', open),
      button('replies', 'With replies', all.filter((c) => options.isUnread?.(c)).length, 'grabby-panel-unread'),
      button('done', 'Done', all.length - open),
    );
  }

  function render(all: GrabbyComment[]): void {
    shown = all;
    const el = ensurePanel();
    revokeThumbs();
    const threads = live && options.threads?.() === true;
    const newest = (c: GrabbyComment) => c.replies!.at(-1)!.createdAt;
    const comments = !threads ? all
      : tab === 'replies' ? all.filter((c) => c.replies?.length).sort((a, b) => newest(b) - newest(a))
        : all.filter((c) => isOpen(c) === (tab === 'open'));
    const n = comments.length;
    const sessions = new Set(comments.map((c) => (c.author.anonymous ? c.author.sessionId : c.author.name)));
    const showAuthors = sessions.size > 1 || comments.some((c) => !c.author.anonymous);

    const header = threads ? tabs(all) : h('div', { class: 'grabby-panel-header' },
      h('span', { class: 'grabby-panel-title' }, live ? 'Your feedback' : 'Comments', h('span', { class: 'grabby-panel-count' }, String(n))),
      n > 0 && !live ? h('button', {
        type: 'button',
        class: 'grabby-btn grabby-btn-primary',
        'data-grabby-copy-all': '',
        onclick: (e: Event) => { e.stopPropagation(); callbacks.onCopyAll(); },
      }, 'Copy all…') : null,
    );

    const list = n === 0
      ? h('div', { class: 'grabby-panel-empty' },
        h('strong', null, threads ? EMPTY[tab] : live ? 'Nothing sent yet' : 'No comments yet'),
        threads ? null : live
          ? 'Click Comment, then click the part of the page you want to talk about.'
          : 'Click the hand icon (or press Alt+G), then click anything on the page to comment on it.')
      : h('div', { class: 'grabby-panel-list' }, ...comments.map((c) => row(c, showAuthors)));

    const who = options.identityLabel?.() ?? null;
    const footers: HTMLElement[] = [];
    const footer = (text: string, action: string, attr: string, onAction?: () => void) => {
      footers.push(h('div', { class: 'grabby-panel-footer' },
        h('span', null, text),
        h('button', {
          type: 'button',
          class: 'grabby-btn grabby-btn-link',
          [attr]: '',
          onclick: (e: Event) => { e.stopPropagation(); onAction?.(); },
        }, action)));
    };
    if (live && options.team?.()) footer('Team view', 'Leave', 'data-grabby-leave-team', callbacks.onLeaveTeam);
    if (live && who) footer(`Commenting as ${who}`, 'Change', 'data-grabby-change-identity', callbacks.onChangeIdentity);
    if (!live && n > 0) footer('Click a comment to edit it', 'Clear all', 'data-grabby-clear-all', callbacks.onClearAll);

    el.replaceChildren(header, list, ...footers);
  }

  return {
    show(comments) {
      render(comments);
      visible = true;
      void ensurePanel().offsetHeight;
      ensurePanel().classList.add('grabby-popover-visible');
    },
    refresh(comments) {
      if (visible) render(comments);
    },
    hide() {
      visible = false;
      panel?.classList.remove('grabby-popover-visible');
    },
    isVisible() {
      return visible;
    },
    isPanelElement(el) {
      return !!panel && (el === panel || panel.contains(el));
    },
    dispose() {
      revokeThumbs();
      panel?.remove();
      removeStyles(STYLE_ID);
      panel = null;
      visible = false;
    },
  };
}
