import { addStyles, hasStyles, removeStyles, getUiRoot, deepActiveElement, isEditableElement } from '../ui/root';
import { h } from '../ui/dom';
import { avatar, card, cardFloor, composer } from '../ui/comment-card';
import { imagePicker, type ImagePicker } from '../ui/images';
import type { PreparedImage } from '../capture/image';

const POPOVER_ID = '__grabby-comment-popover__';
const STYLE_ID = '__grabby-comment-styles__';
const WIDTH = 300;
const MARGIN = 12;

export type CommentMode = 'new' | 'edit';

export interface CommentShowOpts {
  anchor: Element | null;
  /** Place next to this rectangle (viewport coordinates) instead of the anchor's box. */
  anchorBox?: { left: number; top: number; right: number; bottom: number } | null;
  initialValue?: string;
  mode: CommentMode;
  entryId?: string;
  /** Ask who's commenting (name or anonymous) before saving. */
  askIdentity?: boolean;
  /** What the comment is about, shown above the text box (e.g. "3 elements: …"). */
  heading?: string;
  /** Who is writing, when a name is known: their avatar goes beside the field. */
  writer?: string | null;
  /** The collector takes images: offer to attach them (new comments only). */
  canAttach?: boolean;
}

/** What the commenter chose on the identity step. */
export interface IdentityChoice {
  name: string | null;
}

export interface CommentCtx {
  mode: CommentMode;
  entryId?: string;
  /** Images attached to a new comment. */
  images?: PreparedImage[];
}

export interface CommentPopoverCallbacks {
  onSubmit(value: string, ctx: CommentCtx, identity?: IdentityChoice): void;
  onCancel(ctx: CommentCtx): void;
  /** Editing only: shows a Delete button when provided. */
  onDelete?(ctx: CommentCtx): void;
}

export interface CommentPopover {
  show(opts: CommentShowOpts): void;
  hide(): void;
  isVisible(): boolean;
  /** Typed (or edited) but not saved yet. */
  hasDraft(): boolean;
  isPopoverElement(el: Element): boolean;
  dispose(): void;
}

export function createCommentPopover(callbacks: CommentPopoverCallbacks): CommentPopover {
  let popover: HTMLDivElement | null = null;
  let textarea: HTMLTextAreaElement | null = null;
  let visible = false;
  let currentCtx: CommentCtx = { mode: 'new' };
  let keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  let askIdentity = false;
  let stage: 'comment' | 'identity' = 'comment';
  let pendingValue = '';
  let nameInput: HTMLInputElement | null = null;
  let initialValue = '';
  let images: ImagePicker | null = null;

  function injectStyles(): void {
    if (hasStyles(STYLE_ID)) return;
    addStyles(STYLE_ID, `
      #${POPOVER_ID} { width: ${WIDTH}px; padding: 10px; gap: 8px; }
      #${POPOVER_ID} .grabby-cp-heading { font-weight: 400; color: var(--c-soft); }
      #${POPOVER_ID} .grabby-cp-title { font-weight: 600; }
    `);
  }

  const act = (fn: () => void) => (e: Event) => { e.stopPropagation(); fn(); };

  function cancel(): void {
    const ctx = currentCtx;
    doHide();
    callbacks.onCancel(ctx);
  }

  /** As the box grows (more lines, the name step), keep its end on the screen. */
  function keepOnScreen(): void {
    if (!popover) return;
    const max = cardFloor() - popover.offsetHeight;
    if (parseFloat(popover.style.top) > max) popover.style.top = `${Math.max(MARGIN, max)}px`;
  }

  function position(el: HTMLDivElement, anchor: Element | null, box?: CommentShowOpts['anchorBox']): void {
    const vw = window.innerWidth;
    const floor = cardFloor();
    const fW = WIDTH;
    const fH = el.offsetHeight || 48;
    if (!anchor && !box) {
      el.style.left = '50%';
      el.style.top = '24px';
      el.style.transform = 'translateX(-50%)';
      return;
    }
    const rect = box ? { ...box, width: box.right - box.left, height: box.bottom - box.top } : anchor!.getBoundingClientRect();
    let left: number; let top: number;
    if (rect.right + 16 + fW <= vw) {
      left = rect.right + 16;
      top = rect.top + rect.height / 2 - fH / 2;
    } else if (rect.left - 16 - fW >= 0) {
      left = rect.left - 16 - fW;
      top = rect.top + rect.height / 2 - fH / 2;
    } else if (rect.bottom + 12 + fH <= floor) {
      left = Math.max(12, Math.min(rect.left, vw - fW - 12));
      top = rect.bottom + 12;
    } else {
      left = Math.max(12, Math.min(rect.left, vw - fW - 12));
      top = Math.max(12, rect.top - 12 - fH);
    }
    top = Math.max(12, Math.min(top, floor - fH));
    el.style.transform = '';
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  /** True for fields the user could legitimately be typing into instead. */
  function isEditable(el: Element | null): boolean {
    return !!el && el !== textarea && el !== nameInput && isEditableElement(el);
  }

  function save(): void {
    const v = textarea?.value.trim();
    if (!v || images?.busy()) return;
    pendingValue = v;
    if (askIdentity) showIdentityStep();
    else finish();
  }

  /** Editing a saved comment: Delete, Cancel and Save, since it's opened by a click. */
  function editActions(): HTMLDivElement {
    const del = () => {
      const ctx = currentCtx;
      doHide();
      callbacks.onDelete?.(ctx);
    };
    return h('div', { class: 'grabby-cp-actions' },
      callbacks.onDelete ? h('button', { type: 'button', class: 'grabby-cp-delete', 'data-grabby-delete': '', onclick: act(del) }, 'Delete') : null,
      h('span', { class: 'grabby-cp-spacer' }),
      h('button', { type: 'button', 'data-grabby-cancel': '', onclick: act(cancel) }, 'Cancel'),
      h('button', { type: 'button', class: 'grabby-cp-post', 'data-grabby-save': '', onclick: act(save) }, 'Save'),
    );
  }

  function post(): void {
    finish({ name: nameInput?.value.trim() || null });
  }

  function finish(identity?: IdentityChoice): void {
    const ctx = images?.any() ? { ...currentCtx, images: images.images() } : currentCtx;
    const value = pendingValue;
    doHide();
    if (identity) callbacks.onSubmit(value, ctx, identity);
    else callbacks.onSubmit(value, ctx);
  }

  /**
   * Second step, shown once per browser: who is this from? Asking after the
   * comment is written (not before) keeps the first interaction to "click
   * and type", which is what gets non-technical reviewers to leave feedback.
   */
  function showIdentityStep(): void {
    if (!popover) return;
    stage = 'identity';
    nameInput = h('input', {
      type: 'text',
      placeholder: 'Your name',
      maxlength: '80',
      autocomplete: 'name',
      'aria-label': 'Your name',
    });
    popover.replaceChildren(
      h('div', { class: 'grabby-cp-title' }, 'Thanks! Who is this from?'),
      nameInput,
      h('div', { class: 'grabby-cp-actions' },
        h('span', { class: 'grabby-cp-spacer' }),
        h('button', { type: 'button', 'data-grabby-anonymous': '', onclick: act(() => finish({ name: null })) }, 'Post anonymously'),
        h('button', { type: 'button', class: 'grabby-cp-post', 'data-grabby-post': '', onclick: act(post) }, 'Post'),
      ),
    );
    keepOnScreen();
    nameInput.focus();
  }

  function attachKey(): void {
    if (keydownHandler) return;
    keydownHandler = (e: KeyboardEvent) => {
      if (!visible) return;
      if (stage === 'identity') {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          cancel();
        } else if (e.key === 'Enter' && deepActiveElement() === nameInput) {
          e.preventDefault();
          e.stopImmediatePropagation();
          post();
        } else if (deepActiveElement() === nameInput) {
          // Typing a name must not trigger the host page's shortcuts.
          e.stopImmediatePropagation();
        }
        return;
      }
      if (!textarea) return;
      // Normally the textarea has focus. If focus was never granted or was
      // stolen by something outside a field, the popover still owns the
      // keyboard — dropping the key here is what silently discarded comments.
      const active = deepActiveElement();
      if (active !== textarea) {
        if (isEditable(active)) return;
        // Delete, Cancel and Save act on their own keys.
        if (active && popover?.contains(active) && e.key !== 'Escape') {
          e.stopImmediatePropagation();
          return;
        }
        textarea.focus();
      }
      e.stopImmediatePropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        save();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    };
    document.addEventListener('keydown', keydownHandler, true);
  }

  function detachKey(): void {
    if (keydownHandler) {
      document.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
  }

  function doHide(): void {
    visible = false;
    popover?.remove();
    popover = null;
    textarea = null;
    nameInput = null;
    images = null;
    stage = 'comment';
    detachKey();
  }

  return {
    show(opts: CommentShowOpts): void {
      doHide();
      injectStyles();
      const edit = opts.mode === 'edit';
      initialValue = opts.initialValue ?? '';
      currentCtx = { mode: opts.mode, entryId: opts.entryId };
      askIdentity = opts.askIdentity === true && !edit;
      visible = true;
      images = opts.canAttach && !edit ? imagePicker() : null;
      const box = composer({
        placeholder: 'Add a comment',
        value: initialValue,
        avatar: opts.writer ? avatar(opts.writer) : null,
        // Editing has Save instead.
        send: edit ? undefined : { attr: 'data-grabby-send', run: save },
        images,
        onInput: keepOnScreen,
      });
      textarea = box.field;
      const el = popover = card({ id: POPOVER_ID, role: 'dialog', 'aria-label': 'Comment' });
      if (opts.heading) el.append(h('div', { class: 'grabby-cp-heading', title: opts.heading }, opts.heading));
      el.append(box.row);
      if (images) el.append(images.el);
      if (edit) el.append(editActions());
      getUiRoot().appendChild(el);
      box.sync();
      position(el, opts.anchor, opts.anchorBox);
      attachKey();
      // Focus now rather than only on a frame: an occluded or backgrounded tab
      // gets no frames, and without focus the textarea swallows nothing and
      // Enter never submits. The frame is kept as a retry for the case where
      // the click that opened the popover takes focus back afterwards.
      textarea?.focus();
      requestAnimationFrame(() => textarea?.focus());
    },
    hide(): void {
      if (!visible) return;
      doHide();
    },
    isVisible(): boolean { return visible; },
    hasDraft(): boolean {
      if (!visible) return false;
      if (stage === 'identity' || images?.any()) return true;
      const v = textarea?.value.trim() ?? '';
      return v !== '' && v !== initialValue.trim();
    },
    isPopoverElement(el: Element): boolean {
      if (!popover) return false;
      let cur: Element | null = el;
      while (cur) {
        if (cur === popover || cur.id === POPOVER_ID) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    dispose(): void {
      doHide();
      removeStyles(STYLE_ID);
    },
  };
}
