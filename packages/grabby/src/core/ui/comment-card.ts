import { Z_INDEX_POPOVER } from '../constants';
import { addStyles, hasStyles } from './root';
import { h, paths, svgIcon } from './dom';
import { IMAGES_CSS, type ImagePicker } from './images';

const STYLE_ID = 'comment-card';
/** The text field grows to this many pixels (six lines), then scrolls. */
const FIELD_MAX = 128;

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

/** White initials stay readable on all of these. */
const COLORS = ['#0a6ed1', '#7a3ff2', '#c2257a', '#c2410c', '#0f766e', '#15803d', '#b91c1c', '#4f46e5'];

const ICON_SEND = { shapes: paths('M8 13V3M3.5 7.5L8 3l4.5 4.5') };

/**
 * The look shared by the comment box, the thread and the marker's hover card.
 * A site's own theme colours (the -set variables) win over the defaults, and
 * the greys are mixed from the text colour so they suit a dark card too.
 */
const CSS = `
  .grabby-card {
    --c-text: var(--grabby-popover-text-set, #1e1e1e);
    --c-soft: color-mix(in srgb, var(--c-text) 57%, transparent);
    --c-line: var(--grabby-popover-border-set, rgba(0, 0, 0, .1));
    --c-fill: color-mix(in srgb, var(--c-text) 4.5%, transparent);
    --c-accent: #0d99ff;
    position: fixed; z-index: ${Z_INDEX_POPOVER}; box-sizing: border-box;
    display: flex; flex-direction: column;
    background: var(--grabby-popover-bg, #fff); color: var(--c-text); font: 13px/20px ${FONT};
    border-radius: 14px;
    box-shadow: 0 0 0 .5px var(--c-line), 0 2px 5px rgba(0, 0, 0, .15), 0 10px 24px rgba(0, 0, 0, .18);
    pointer-events: auto; animation: grabby-card-in .12s ease;
  }
  @keyframes grabby-card-in { from { opacity: 0; scale: .96; } }
  @media (prefers-reduced-motion: reduce) { .grabby-card { animation: none; } }
  .grabby-card textarea, .grabby-card input {
    box-sizing: border-box; width: 100%; margin: 0; border: 0; outline: 0; color: inherit; font: inherit;
  }
  .grabby-card textarea { display: block; padding: 4px 0; background: none; resize: none; overflow: hidden; }
  .grabby-card input { padding: 6px 10px; border-radius: 8px; background: var(--c-fill); }
  .grabby-card input:focus { box-shadow: inset 0 0 0 1px var(--c-accent); }
  .grabby-card ::placeholder { color: var(--c-soft); opacity: 1; }
  .grabby-card button { flex-shrink: 0; border: 0; border-radius: 8px; padding: 0 12px; height: 28px; background: none; color: inherit; font: 500 12px/1 ${FONT}; cursor: pointer; }
  .grabby-card button:where(:hover) { background: var(--c-fill); }
  .grabby-card button:focus-visible { outline: 2px solid var(--c-accent); }
  .grabby-card .grabby-cp-delete { color: #b91c1c; }
  .grabby-card .grabby-cp-post { background: var(--c-accent); color: #fff; }
  .grabby-card .grabby-cp-send { width: 28px; padding: 6px; border-radius: 50%; background: var(--c-accent); color: #fff; }
  .grabby-card .grabby-cp-send:disabled { background: #e6e6e6; cursor: default; }
  .grabby-cp-row, .grabby-cp-actions { display: flex; align-items: flex-end; gap: 8px; }
  .grabby-cp-row .grabby-avatar { margin: 2px 0; align-self: flex-start; }
  .grabby-cp-spacer { flex: 1; }
  .grabby-cp-heading { font: 600 11px/16px ${FONT}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .grabby-avatar { flex-shrink: 0; width: 24px; height: 24px; border-radius: 50%; color: #fff; font: 600 11px/24px ${FONT}; text-align: center; }
  .grabby-msg { display: flex; gap: 8px; }
  .grabby-msg-body { flex: 1; min-width: 0; }
  .grabby-msg-who { font-weight: 600; overflow-wrap: anywhere; }
  .grabby-msg-soft { font: 11px/20px ${FONT}; color: var(--c-soft); }
  .grabby-msg-who .grabby-msg-soft { margin-left: 6px; }
  .grabby-msg-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  ${IMAGES_CSS}
`;

/** A card for comments, with the shared styles in place. */
export function card(props: Record<string, unknown>): HTMLDivElement {
  if (!hasStyles(STYLE_ID)) addStyles(STYLE_ID, CSS);
  return h('div', { class: 'grabby-card', ...props });
}

/**
 * The lowest a card may reach, in viewport pixels: 8px above the open toolbar
 * (grab.ts sets the variable only while it is open), else 12px from the edge.
 */
export function cardFloor(): number {
  const toolbar = parseFloat(document.documentElement.style.getPropertyValue('--grabby-toast-bottom'));
  return window.innerHeight - (toolbar ? toolbar + 8 : 12);
}

/** The author's initial on a colour that stays the same for their name. */
export function avatar(name: string | null | undefined): HTMLElement {
  const initial = [...(name ?? '').trim()][0]?.toUpperCase();
  let hash = 0;
  for (const c of name ?? '') hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return h('span', {
    class: 'grabby-avatar',
    'aria-hidden': 'true',
    style: { background: initial ? COLORS[hash % COLORS.length] : '#b3b3b3' },
  }, initial ?? '?');
}

/**
 * A team member's name with a "Team" tag, or the tag alone. Anyone can call
 * themselves "Team"; the tag goes by the role the collector gave the reply.
 */
export function teamName(name: string | null): Array<string | HTMLElement> {
  return [name ? `${name} ` : '', h('span', {
    class: 'grabby-team', style: { font: `500 11px/16px ${FONT}`, padding: '0 5px', borderRadius: '4px', background: 'rgba(128, 128, 128, .18)' },
  }, 'Team')];
}

/** One comment or reply: who, when and what they said. `label` is shown, `name` picks the avatar. */
export function message(name: string | null, label: string | Array<string | HTMLElement>, when: string, text: string, ...more: HTMLElement[]): HTMLElement {
  return h('div', { class: 'grabby-msg' },
    avatar(name),
    h('div', { class: 'grabby-msg-body' },
      h('div', { class: 'grabby-msg-who' }, ...[label].flat(), h('span', { class: 'grabby-msg-soft' }, when)),
      h('div', { class: 'grabby-msg-text' }, text),
      ...more,
    ),
  );
}

export interface Composer {
  row: HTMLElement;
  field: HTMLTextAreaElement;
  /** Fits the field to its text and the send button to whether there is any; call once it's on the page. */
  sync(): void;
}

/** Avatar, a text field that grows, and (unless `send` is left out) a round send button. */
export function composer(opts: {
  placeholder: string;
  value: string;
  avatar: HTMLElement | null;
  send?: { attr: string; busy?: boolean; run(): void };
  /** Pasted images go here, and sending waits until they are ready. The caller places its `el`. */
  images?: ImagePicker | null;
  onInput?(): void;
}): Composer {
  const { send, images } = opts;
  const field = h('textarea', { rows: '1', placeholder: opts.placeholder, 'aria-label': opts.placeholder, oninput: () => { sync(); opts.onInput?.(); }, onpaste: images?.paste });
  if (images) images.onChange = (chose) => { sync(); opts.onInput?.(); if (chose) field.focus(); };
  field.value = opts.value;
  const button = send && h('button', {
    type: 'button', class: 'grabby-cp-send', title: 'Send', 'aria-label': 'Send', [send.attr]: '',
    onclick: (e: Event) => { e.stopPropagation(); send.run(); },
  }, svgIcon(ICON_SEND));

  function sync(): void {
    field.style.height = 'auto';
    const full = field.scrollHeight;
    if (full) field.style.height = `${Math.min(full, FIELD_MAX)}px`;
    field.style.overflowY = full > FIELD_MAX ? 'auto' : '';
    if (button) button.disabled = !!send!.busy || !!images?.busy() || !field.value.trim();
  }
  return { row: h('div', { class: 'grabby-cp-row' }, opts.avatar, field, button), field, sync };
}
