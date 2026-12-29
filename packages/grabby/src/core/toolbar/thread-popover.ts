import { addStyles, hasStyles, removeStyles, getUiRoot, deepActiveElement, isEditableElement } from '../ui/root';
import { h, paths, svgIcon, type IconSpec } from '../ui/dom';
import { avatar, card, cardFloor, composer, message, teamName, type Composer } from '../ui/comment-card';
import { imagePicker, imageThumb, type ImagePicker } from '../ui/images';
import type { PreparedImage } from '../capture/image';
import { authorLabel } from '../capture/export';
import type { GrabbyAttachment, GrabbyComment, GrabbyReply } from '../types';
import { formatRelativeTime } from './comments-panel';
import { ICON_DELETE, ICON_DISMISS, ICON_EDIT } from './toolbar-icons';

const POPOVER_ID = '__grabby-thread__';
const STYLE_ID = '__grabby-thread-styles__';
const WIDTH = 320;
/** The replies scroll past this height, and give up room down to LIST_MIN before the card moves. */
const LIST_MAX = 320;
const LIST_MIN = 60;
/** New replies get at least this much, if they need it: the card moves up for them. */
const LIST_ROOM = 200;

/** What the person looking at a thread may do with it. */
export interface ThreadView {
  comment: GrabbyComment;
  /** What the comment is about, in plain words. */
  heading: string;
  /** This browser wrote the comment. */
  mine: boolean;
  /** The viewer is the site's team (opened their team link). */
  team: boolean;
  /** The viewer's own name, for the avatar beside the reply field. */
  me: string | null;
  /** Replies can reach the collector (the comment itself has been sent). */
  canReply: boolean;
  /** The collector takes images. */
  canAttach: boolean;
  /** No name saved yet, and the reply needs one: ask for it with the first reply. */
  askName: boolean;
  /** The reviewer may say the comment is done (or take that back). */
  canApprove: boolean;
  /** Who wrote a reply, as this person should read it. */
  replyLabel(reply: GrabbyReply): string;
}

export interface ThreadPopoverCallbacks {
  /** Resolves true once the reply is on the collector. */
  onReply(comment: GrabbyComment, text: string, name: string | null, images: PreparedImage[]): Promise<boolean>;
  loadImage(image: GrabbyAttachment): Promise<Blob | null>;
  onStatus(comment: GrabbyComment, status: 'open' | 'resolved'): Promise<boolean>;
  /** The reviewer marked the comment done, or took that back. */
  onApprove(comment: GrabbyComment, approved: boolean): Promise<boolean>;
  /** The reviewer saved a new text for their comment. */
  onEdit(comment: GrabbyComment, text: string): void;
  onDelete(comment: GrabbyComment): void;
  onClose(): void;
}

export interface ThreadPopover {
  /** No anchor: what the comment is about is gone from this page. */
  show(view: ThreadView, anchor: Element | null): void;
  /** Fresh data for the thread that is open; ignored for any other. */
  update(view: ThreadView): void;
  hide(): void;
  isVisible(): boolean;
  /** The id of the comment whose thread is open. */
  openId(): string | null;
  /** A reply typed but not sent, or an edit not saved. */
  hasDraft(): boolean;
  dispose(): void;
}

const ICON_DONE = { shapes: [{ tag: 'circle', attrs: { cx: '8', cy: '8', r: '6.5' } }, ...paths('M5.3 8.2l1.9 1.9 3.5-4')] };

/** The pinned comment's text, or the field it is edited in. */
const TEXT = '.grabby-th-first :is(.grabby-msg-text, textarea)';

/** Icons that stand next to a word. */
const small = (icon: IconSpec) => svgIcon({ ...icon, size: 14 });

const CSS = `
  #${POPOVER_ID} { width: ${WIDTH}px; max-width: calc(100vw - 24px); max-height: calc(100vh - 20px - var(--grabby-toast-bottom, 4px)); }
  #${POPOVER_ID} .grabby-th-head {
    display: flex; align-items: center; flex-shrink: 0; box-sizing: border-box; min-height: 40px; padding: 4px 6px 4px 12px; border-bottom: 1px solid var(--c-line);
  }
  #${POPOVER_ID} .grabby-th-about { flex: 1; min-width: 0; }
  #${POPOVER_ID} .grabby-cp-heading { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; overflow-wrap: anywhere; }
  #${POPOVER_ID} .grabby-th-about .grabby-msg-soft { line-height: 16px; }
  #${POPOVER_ID} .grabby-th-icon { box-sizing: border-box; display: block; width: 28px; height: 28px; padding: 6px; }
  #${POPOVER_ID} .grabby-th-word { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
  #${POPOVER_ID} .grabby-th-status { flex-shrink: 0; gap: 6px; height: 28px; padding: 0 8px; font-weight: 500; font-size: 12px; }
  #${POPOVER_ID} .grabby-th-approved { flex-shrink: 0; padding: 0 4px; font-weight: 500; font-size: 12px; white-space: nowrap; }
  #${POPOVER_ID} :is(.grabby-th-done, .grabby-th-approved) { color: #15803d; }
  #${POPOVER_ID} .grabby-th-done circle { fill: currentColor; }
  #${POPOVER_ID} .grabby-th-done path { stroke: #fff; }
  #${POPOVER_ID} .grabby-th-acts { display: flex; flex-wrap: wrap; column-gap: 16px; }
  #${POPOVER_ID} .grabby-th-acts button { padding: 0; background: none; color: color-mix(in srgb, var(--c-text) 72%, transparent); }
  #${POPOVER_ID} .grabby-th-acts button:hover { color: var(--c-text); }
  #${POPOVER_ID} .grabby-th-acts .grabby-cp-delete { color: #b42318; }
  #${POPOVER_ID} .grabby-th-acts .grabby-cp-delete:hover { color: #dc2626; }
  #${POPOVER_ID} .grabby-th-first { flex-shrink: 0; padding: 12px; }
  #${POPOVER_ID} .grabby-th-first .grabby-msg-text { max-height: 120px; overflow-y: auto; }
  #${POPOVER_ID} .grabby-th-first textarea { padding: 4px 8px; border-radius: 8px; box-shadow: inset 0 0 0 1px var(--c-accent); }
  #${POPOVER_ID} .grabby-th-first .grabby-cp-actions { margin-top: 8px; }
  #${POPOVER_ID} :is(textarea, input):disabled { opacity: .5; }
  #${POPOVER_ID} .grabby-th-list { overflow-y: auto; min-height: 0; max-height: ${LIST_MAX}px; box-sizing: border-box; padding: 12px; border-top: 1px solid var(--c-line); display: flex; flex-direction: column; gap: 12px; }
  #${POPOVER_ID} .grabby-th-foot { flex-shrink: 0; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--c-line); }
`;

/**
 * Where the card's top goes and how tall its replies may be. The top depends
 * only on the marker (`want`), the floor and the card's height when it opened,
 * so the card holds still as its content grows: the replies give up the room.
 * It moves up only when they are at their minimum and the rest still won't fit.
 */
export function fitThread(want: number, floor: number, opened: number, rest: number, replies: number): { top: number; listMax: number } {
  const top = Math.max(12, Math.min(want, floor - opened));
  const listMax = Math.max(LIST_MIN, Math.min(LIST_MAX, floor - top - rest));
  return { top: Math.max(12, Math.min(top, floor - rest - Math.min(replies, listMax))), listMax };
}

/**
 * The height to reserve above the floor (`opened` in fitThread) once there is
 * more to read in the replies. It only grows, so the card stays where the
 * replies moved it, and never moves for a field that opens.
 */
export function makeRoom(opened: number, rest: number, replies: number): number {
  return Math.max(opened, rest + Math.min(replies, LIST_ROOM));
}

/**
 * The thread under a comment: the comment, its replies and a reply box, the
 * way a pinned comment opens in a design tool. The reviewer who wrote the
 * comment can edit or delete it; both sides can mark it done.
 */
export function createThreadPopover(callbacks: ThreadPopoverCallbacks): ThreadPopover {
  let popover: HTMLDivElement | null = null;
  let view: ThreadView | null = null;
  let anchor: Element | null = null;
  let frame = 0;
  let placed = '';
  // Beside the marker, before fitting to the screen; kept when the marker goes.
  let spot: { left: number; top: number } | null = null;
  let opened = 0;
  /** Height of the replies the card has made room for. */
  let roomFor = 0;
  let reply: Composer | null = null;
  // The comment's own text while it is edited. Kept across renders, so a refresh can't touch it.
  let edit: Composer | null = null;
  let draft = '';
  let nameInput: HTMLInputElement | null = null;
  /** Images being added to the reply. */
  let images: ImagePicker | null = null;
  /** Received images by id, kept across renders so they are fetched and drawn once. */
  const thumbs = new Map<string, HTMLElement>();
  let busy = false;
  let keydownHandler: ((e: KeyboardEvent) => void) | null = null;

  const act = (fn: () => void) => (e: Event) => { e.stopPropagation(); fn(); };

  function button(attr: string, label: string, fn: () => void, cls = '', icon?: IconSpec, props = {}): HTMLElement {
    return h('button', { type: 'button', class: icon ? `grabby-th-word ${cls}` : cls, [`data-grabby-${attr}`]: '', onclick: act(fn), ...props }, icon && small(icon), label);
  }

  function gallery(list: GrabbyAttachment[] | undefined): HTMLElement[] {
    if (!list?.length) return [];
    return [h('div', { class: 'grabby-imgs' }, ...list.map((a) => {
      const el = thumbs.get(a.id) ?? imageThumb(a, callbacks.loadImage);
      thumbs.set(a.id, el);
      return el;
    }))];
  }

  function item(r: GrabbyReply, v: ThreadView): HTMLElement {
    const label = v.replyLabel(r);
    const name = label === 'You' ? v.me : r.author.name ?? (r.author.role === 'team' ? 'Team' : null);
    return message(name, r.author.role === 'team' ? teamName(r.author.name) : label, formatRelativeTime(r.createdAt), r.text, ...gallery(r.attachments));
  }

  async function sendReply(): Promise<void> {
    if (!view || busy) return;
    const text = reply?.field.value.trim();
    if (!text || images?.busy()) return;
    const name = nameInput ? nameInput.value.trim().slice(0, 80) || null : null;
    const current = view;
    busy = true;
    render();
    const ok = await callbacks.onReply(current.comment, text, name, images?.images() ?? []);
    busy = false;
    if (!popover || view?.comment.id !== current.comment.id) return;
    if (ok) {
      draft = '';
      images = null;
      if (reply) reply.field.value = '';
    }
    render();
    reply?.field.focus();
  }

  async function toggleDone(): Promise<void> {
    if (!view || busy) return;
    const current = view;
    const c = current.comment;
    busy = true;
    render();
    await (current.team ? callbacks.onStatus(c, c.status === 'resolved' ? 'open' : 'resolved') : callbacks.onApprove(c, !c.approved));
    busy = false;
    if (popover && view?.comment.id === c.id) render();
  }

  function startEdit(): void {
    if (!view) return;
    edit = composer({ placeholder: 'Edit your comment', value: view.comment.comment, avatar: null });
    edit.field.setAttribute('data-grabby-edit', '');
    render();
    edit.field.focus();
    edit.field.setSelectionRange(edit.field.value.length, edit.field.value.length);
  }

  /** The edited text, or null when there is nothing new to save. */
  function edited(): string | null {
    const text = edit?.field.value.trim();
    return text && text !== view?.comment.comment.trim() ? text : null;
  }

  function endEdit(save: boolean): void {
    if (!view) return;
    const text = save ? edited() : null;
    edit = null;
    if (text) callbacks.onEdit(view.comment, text); // comes back through update()
    else render();
    popover?.querySelector<HTMLElement>('[data-grabby-thread-edit]')?.focus();
  }

  /** Escape: leaves the edit first, then the thread. */
  function back(): void {
    if (edit) endEdit(false);
    else close();
  }

  function close(): void {
    doHide();
    callbacks.onClose();
  }

  function render(): void {
    if (!popover || !view) return;
    const v = view;
    const c = v.comment;
    const done = c.status === 'resolved';
    // Keep what is being typed across a re-render (a new reply arriving, say).
    draft = reply?.field.value ?? draft;
    const draftName = nameInput?.value ?? '';
    const active = deepActiveElement();
    const focusWas = active && inside(active) ? active.getAttributeNames().find((n) => n.startsWith('data-grabby-')) : null;

    // Every action has a word beside its icon and stays in view: reviewers may not be technical.
    const actions = edit ? [h('div', { class: 'grabby-cp-actions' },
      h('span', { class: 'grabby-cp-spacer' }),
      button('cancel-edit', 'Cancel', () => endEdit(false)),
      button('save-edit', 'Save', () => endEdit(true), 'grabby-cp-post'),
    )] : v.mine ? [h('div', { class: 'grabby-th-acts' },
      button('thread-edit', 'Edit', startEdit, '', ICON_EDIT),
      button('thread-delete', 'Delete', () => { doHide(); callbacks.onDelete(c); }, 'grabby-cp-delete', ICON_DELETE),
    )] : [];

    // The comment and its actions stay put; only the replies scroll.
    const readTo = popover.querySelector(TEXT)?.scrollTop ?? 0;
    const first = h('div', { class: 'grabby-th-first' },
      message(c.author.name, v.mine ? 'You' : authorLabel(c.author), formatRelativeTime(c.createdAt), c.comment, ...gallery(c.attachments), ...actions),
    );
    if (edit) first.querySelector('.grabby-msg-text')!.replaceWith(edit.row);
    const list = c.replies?.length ? h('div', { class: 'grabby-th-list' }, ...c.replies.map((r) => item(r, v))) : null;

    reply = null;
    nameInput = null;
    let foot: HTMLElement | null = null;
    if (v.canReply) {
      if (v.askName) {
        nameInput = h('input', { type: 'text', 'data-grabby-name': '', placeholder: 'Your name', maxlength: '80', autocomplete: 'name', 'aria-label': 'Your name' });
        nameInput.value = draftName;
        nameInput.disabled = !!edit;
      }
      if (v.canAttach) images ??= imagePicker();
      if (images) images.el.inert = busy || !!edit;
      reply = composer({
        placeholder: 'Reply',
        value: draft,
        avatar: avatar(v.me),
        images,
        send: { attr: 'data-grabby-thread-reply', busy: busy || !!edit, run: () => { void sendReply(); } },
      });
      reply.field.disabled = !!edit;
      reply.field.maxLength = 5000;
      reply.field.setAttribute('data-grabby-reply', '');
      foot = h('div', { class: 'grabby-th-foot' }, nameInput, reply.row, images?.el);
    }

    let status: HTMLElement | null = null;
    // The team closes a comment; until then the reviewer's own "done" is what they see here.
    const on = done || (!v.team && !!c.approved);
    const statusCls = `grabby-th-status ${on ? 'grabby-th-done' : ''}`;
    if (v.canReply && (v.team || (v.canApprove && !done))) {
      const label = !on ? 'Mark as done' : v.team ? 'Reopen' : 'Done. Click to undo';
      status = button('thread-status', on ? 'Done' : label, () => { void toggleDone(); }, statusCls, ICON_DONE, { title: label, 'aria-label': label, disabled: busy });
    } else if (on) {
      status = h('span', { class: `grabby-th-word ${statusCls}` }, small(ICON_DONE), 'Done');
    }

    popover.replaceChildren(
      h('div', { class: 'grabby-th-head' },
        h('div', { class: 'grabby-th-about' },
          h('div', { class: 'grabby-cp-heading', title: v.heading }, v.heading),
          !anchor && h('div', { class: 'grabby-msg-soft' }, 'no longer on this page'),
        ),
        v.team && c.approved && !done && h('span', { class: 'grabby-th-approved' }, 'Client approved'),
        status,
        h('button', { type: 'button', class: 'grabby-th-icon', 'data-grabby-thread-close': '', title: 'Close', 'aria-label': 'Close', onclick: act(close) }, svgIcon(ICON_DISMISS)),
      ),
      first,
      ...(list ? [list] : []),
      ...(foot ? [foot] : []),
    );
    reply?.sync();
    edit?.sync();
    popover.querySelector(TEXT)!.scrollTop = readTo;
    place();
    // The newest reply is the one worth seeing.
    if (list) list.scrollTop = list.scrollHeight;
    if (focusWas) popover.querySelector<HTMLElement>(`[${focusWas}]`)?.focus();
  }

  function place(): void {
    if (!popover) return;
    const vw = window.innerWidth;
    const w = Math.min(WIDTH, vw - 24);
    if (anchor?.isConnected && !(anchor as HTMLElement).hidden) {
      const r = anchor.getBoundingClientRect();
      let left = Math.max(12, Math.min(r.left, vw - w - 12));
      if (r.right + 12 + w <= vw) left = r.right + 12;
      else if (r.left - 12 - w >= 0) left = r.left - 12 - w;
      spot = { left, top: r.top - 8 };
    }
    spot ??= { left: Math.max(12, (vw - w) / 2), top: 24 };
    // offsetHeight, unlike the bounding box, ignores the opening animation's scale.
    const height = popover.offsetHeight;
    opened ||= height;
    const list = popover.querySelector<HTMLElement>('.grabby-th-list');
    const listNow = list?.offsetHeight ?? 0;
    const rest = height - listNow;
    const replies = list ? list.scrollHeight + 1 : 0; // 1: its top line
    // A reply arrived, or its images did. While one is being sent, the field still holds it: wait.
    const grew = height > 0 && !busy && replies > roomFor;
    if (grew) {
      roomFor = replies;
      opened = makeRoom(opened, rest, replies);
    }
    const { top, listMax } = fitThread(spot.top, cardFloor(), opened, rest, replies);
    if (list && list.style.maxHeight !== `${listMax}px`) {
      // Room is taken from the top of the replies, so the ones being read stay above the field.
      const below = list.scrollHeight - list.clientHeight - list.scrollTop;
      list.style.maxHeight = `${listMax}px`;
      list.scrollTop = list.scrollHeight - list.clientHeight - below;
    }
    if (list && grew) list.scrollTop = list.scrollHeight;
    const next = `${Math.round(spot.left)}px ${Math.round(top)}px`;
    if (next === placed) return;
    placed = next;
    [popover.style.left, popover.style.top] = next.split(' ');
  }

  /** Stays beside the marker while it animates in, or the page scrolls or resizes. */
  function follow(): void {
    place();
    frame = requestAnimationFrame(follow);
  }

  function inside(el: Element | null): boolean {
    return !!el && !!popover && popover.contains(el);
  }

  function attachKey(): void {
    if (keydownHandler) return;
    keydownHandler = (e: KeyboardEvent) => {
      if (!popover) return;
      const active = deepActiveElement();
      if (!inside(active)) {
        // Someone typing elsewhere on the page keeps their keys.
        if (e.key !== 'Escape' || isEditableElement(active)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        back();
        return;
      }
      // Typing a reply must not trigger the host page's shortcuts.
      e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        back();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        if (edit && active === edit.field) { e.preventDefault(); endEdit(true); }
        else if (active === reply?.field || active === nameInput) { e.preventDefault(); void sendReply(); }
      }
    };
    document.addEventListener('keydown', keydownHandler, true);
  }

  function doHide(): void {
    popover?.remove();
    popover = null;
    view = null;
    anchor = null;
    cancelAnimationFrame(frame);
    placed = '';
    spot = null;
    opened = 0;
    roomFor = 0;
    reply = null;
    edit = null;
    draft = '';
    nameInput = null;
    images = null;
    thumbs.clear();
    busy = false;
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
  }

  return {
    show(next, el) {
      doHide();
      if (!hasStyles(STYLE_ID)) addStyles(STYLE_ID, CSS);
      popover = card({ id: POPOVER_ID, role: 'dialog', 'aria-label': 'Comment thread' });
      getUiRoot().appendChild(popover);
      view = next;
      anchor = el;
      render();
      follow();
      attachKey();
    },
    update(next) {
      if (!popover || view?.comment.id !== next.comment.id) return;
      // A saved edit on its way again is still on the collector: the reply row stays put.
      view = { ...next, canReply: next.canReply || !!view?.canReply };
      render();
    },
    hide: doHide,
    isVisible: () => !!popover,
    openId: () => view?.comment.id ?? null,
    hasDraft: () => !!popover && !!((reply?.field.value ?? draft).trim() || images?.any() || edited()),
    dispose() {
      doHide();
      removeStyles(STYLE_ID);
    },
  };
}
