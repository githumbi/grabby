import type { GrabbyAttachment } from '../types';
import { drawImage, prepareImage, type PreparedImage } from '../capture/image';
import { showToast } from '../overlay/toast';
import { ICON_DISMISS, ICON_IMAGE } from '../toolbar/toolbar-icons';
import { Z_INDEX_POPOVER } from '../constants';
import { getUiRoot } from './root';
import { h, svgIcon, type IconSpec } from './dom';

const MAX_IMAGES = 3;
/** Drawn at about twice the size shown, for sharp screens. */
const THUMB_SIDE = 200;

/** Part of the card's styles (comment-card.ts). */
export const IMAGES_CSS = `
  .grabby-imgs { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; }
  .grabby-imgs[inert] { opacity: .5; }
  .grabby-imgs canvas { display: block; width: 48px; height: 48px; object-fit: cover; border-radius: 6px; background: var(--c-fill); box-shadow: 0 0 0 1px var(--c-line); }
  .grabby-card .grabby-imgs button { display: flex; align-items: center; gap: 6px; padding: 0 8px; }
  .grabby-card .grabby-imgs .grabby-img-remove { gap: 2px; height: 24px; padding: 0 2px; font-size: 11px; }
  .grabby-msg .grabby-imgs { margin: 6px 0; }
  .grabby-msg .grabby-imgs canvas { width: 64px; height: 64px; }
  .grabby-card .grabby-imgs .grabby-img-open { height: auto; padding: 0; cursor: zoom-in; }
  .grabby-card .grabby-imgs .grabby-img-open:disabled { color: var(--c-soft); cursor: default; }
`;

const icon = (spec: IconSpec) => svgIcon({ ...spec, size: 14 });

/** The images being added to a comment or a reply, and the button that adds them. */
export interface ImagePicker {
  el: HTMLElement;
  /** The images ready to send. */
  images(): PreparedImage[];
  /** One is still being read; sending waits for it. */
  busy(): boolean;
  /** Something is attached, ready or not. */
  any(): boolean;
  paste(e: ClipboardEvent): void;
  /** Set by the composer this belongs to. `chose`: the person just added or removed one. */
  onChange: (chose: boolean) => void;
}

export function imagePicker(): ImagePicker {
  let list: Array<{ el: HTMLElement; image?: PreparedImage }> = [];
  // Never on the page, so redrawing the card can't disturb an open file dialog.
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, onchange: () => {
    const files = [...input.files ?? []];
    input.value = ''; // the same file can be chosen again
    void add(files);
  } });
  const attach = h('button', { type: 'button', 'data-grabby-attach': '', onclick: (e: Event) => { e.stopPropagation(); input.click(); } }, icon(ICON_IMAGE), 'Attach image');
  const el = h('div', { class: 'grabby-imgs' }, attach);

  function changed(chose: boolean): void {
    el.replaceChildren(...list.map((i) => i.el), ...(list.length < MAX_IMAGES ? [attach] : []));
    picker.onChange(chose);
  }

  async function add(files: File[]): Promise<void> {
    const room = MAX_IMAGES - list.length;
    if (files.length > room) showToast(`You can attach up to ${MAX_IMAGES} images.`);
    await Promise.all(files.slice(0, room).map(async (file) => {
      const canvas = h('canvas');
      const remove = (chose: boolean) => { list = list.filter((i) => i !== item); changed(chose); };
      const item: (typeof list)[number] = {
        el: h('div', null, canvas, h('button', {
          type: 'button', class: 'grabby-img-remove', 'data-grabby-remove-image': '', onclick: (e: Event) => { e.stopPropagation(); remove(true); },
        }, icon(ICON_DISMISS), 'Remove')),
      };
      list.push(item);
      changed(true);
      const image = await prepareImage(file);
      if (!list.includes(item)) return;
      if (!image) {
        remove(false);
        showToast('That file isn\'t an image we can use.');
        return;
      }
      item.image = image;
      changed(false);
      void drawImage(canvas, image.blob, THUMB_SIDE);
    }));
  }

  const picker: ImagePicker = {
    el,
    images: () => list.flatMap((i) => i.image ?? []),
    busy: () => list.some((i) => !i.image),
    any: () => list.length > 0,
    paste(e) {
      const files = [...e.clipboardData?.files ?? []].filter((f) => f.type.startsWith('image/'));
      // Copied spreadsheet cells and rich text carry a picture of themselves; the text is what's wanted.
      if (!files.length || e.clipboardData!.getData('text/plain')) return;
      e.preventDefault();
      e.stopPropagation();
      void add(files);
    },
    onChange: () => {},
  };
  return picker;
}

/** A received image; a click shows it larger. */
export function imageThumb(a: GrabbyAttachment, load: (a: GrabbyAttachment) => Promise<Blob | null>): HTMLElement {
  const canvas = h('canvas');
  let blob: Blob | null = null;
  const button = h('button', {
    type: 'button', class: 'grabby-img-open', 'data-grabby-image': '', title: 'Show larger', 'aria-label': 'Show image larger',
    onclick: (e: Event) => { e.stopPropagation(); if (blob) enlarge(blob, button); },
  }, canvas);
  void load(a).then(async (b) => {
    if (b && await drawImage(canvas, b, THUMB_SIDE)) { blob = b; return; }
    button.replaceChildren('Image not available');
    button.setAttribute('aria-label', 'Image not available');
    button.title = '';
    button.disabled = true;
  });
  return button;
}

/** Over the whole window, inside Grabby's own root, until a click or Escape. */
function enlarge(blob: Blob, opener: HTMLElement): void {
  const canvas = h('canvas', { style: { maxWidth: '100%', maxHeight: '100%' } });
  const closeButton = h('button', { type: 'button', style: {
    position: 'absolute', top: '16px', right: '16px', display: 'flex', alignItems: 'center', gap: '6px', height: '32px', padding: '0 12px',
    border: '0', borderRadius: '8px', background: '#fff', color: '#1e1e1e', font: '500 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', cursor: 'pointer',
  } }, icon(ICON_DISMISS), 'Close');
  const box = h('div', {
    id: '__grabby-image__', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Image',
    style: {
      position: 'fixed', inset: '0', zIndex: String(Z_INDEX_POPOVER), boxSizing: 'border-box', padding: '64px 24px 24px',
      display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, .8)', cursor: 'zoom-out', pointerEvents: 'auto',
    },
    onclick: (e: Event) => { e.stopPropagation(); close(); },
  }, canvas, closeButton);

  function close(): void {
    window.removeEventListener('keydown', onKey, true);
    box.remove();
    opener.focus();
  }
  // On window, so it comes before the thread's own Escape.
  function onKey(e: KeyboardEvent): void {
    if (!box.isConnected) { window.removeEventListener('keydown', onKey, true); return; }
    e.stopImmediatePropagation();
    // Close is the only control here, so Tab has nowhere to go.
    if (e.key === 'Escape' || e.key === 'Tab') e.preventDefault();
    if (e.key === 'Escape') close();
  }
  window.addEventListener('keydown', onKey, true);
  getUiRoot().appendChild(box);
  closeButton.focus();
  void drawImage(canvas, blob, 2400);
}
