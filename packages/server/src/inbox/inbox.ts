import { authorLabel, estimateTokens, formatExport, type GrabbyAttachment, type GrabbyComment, type GrabbyReply } from '@githumbi/grabby/export';
import { publicRef } from '../core/crypto';
import { replyBy } from '../core/reply-label';
import { attachmentsOf } from '../core/storage';
import { clear, h } from './dom';

/*
 * The inbox: every comment reviewers left, with its screenshot, and one
 * button to copy them all for an AI agent. The private link carries its
 * token after '#', which browsers never send to servers or in Referer
 * headers; it moves to localStorage and leaves the address bar at once.
 */

type Status = 'open' | 'resolved' | 'all';
interface Comment extends GrabbyComment { receivedAt?: number }
interface Meta {
  projects: Array<{ publicKey: string; allowedOrigins: string[]; name: string }>;
  role: string;
  alerts: { slack: boolean; webhook: boolean; email?: boolean };
}

const TOKEN_KEY = 'grabby.inbox.token';
const app = document.getElementById('app')!;
let token = '';
let status: Status = 'open';
let comments: Comment[] = [];
let meta: Meta | null = null;
let focusId: string | null = null;
let lastSignature = '';
/** Unsent replies by comment id, kept across redraws; a retry reuses the reply id. */
const drafts = new Map<string, { id: string; text: string }>();
/** Public refs by session id, for comments with an unnamed reply. */
const refs = new Map<string, string>();
/** blob: URLs of screenshots by comment id, and of attached images by `a:` and their id. */
const shotUrls = new Map<string, string>();

function readHash(): void {
  const params = new URLSearchParams(location.hash.slice(1));
  const k = params.get('k');
  if (k && /^ik_[A-Za-z0-9_-]{16,64}$/.test(k)) {
    token = k;
    try { localStorage.setItem(TOKEN_KEY, k); } catch { /* private mode: keep it for this visit */ }
  }
  focusId = params.get('c');
  if (params.has('k')) history.replaceState(null, '', `${location.pathname}${focusId ? `#c=${encodeURIComponent(focusId)}` : ''}`);
  if (!token) {
    try { token = localStorage.getItem(TOKEN_KEY) ?? ''; } catch { token = ''; }
  }
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, {
    ...init,
    credentials: 'omit',
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  if (res.status === 401) {
    forget();
    throw new Error('locked');
  }
  return res;
}

function toast(message: string): void {
  const el = h('div', { class: 'toast', role: 'status' }, message);
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function forget(): void {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  token = '';
  for (const url of shotUrls.values()) URL.revokeObjectURL(url);
  shotUrls.clear();
  renderLocked();
}

function renderLocked(): void {
  clear(app);
  app.appendChild(h('div', { class: 'locked' },
    h('h1', null, 'This inbox needs its private link'),
    h('p', null, 'Open the link Grabby printed when you ran share, or run this in your project to open it:'),
    h('p', null, h('code', null, 'npx @githumbi/grabby inbox')),
    h('p', null, 'If the link stopped working, it was reset. Run ', h('code', null, 'npx @githumbi/grabby share --rotate'), ' for a new one.'),
  ));
}

function timeAgo(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function feedbackLink(): string | null {
  const project = meta?.projects[0];
  const site = project?.allowedOrigins.find((o) => !/^https?:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(o)) ?? project?.allowedOrigins[0];
  return project && site ? `${site}/?grabby=${project.publicKey}` : null;
}

async function copy(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Copy failed: your browser blocked the clipboard');
  }
}

async function copyAll(): Promise<void> {
  const list = comments.filter((c) => status === 'all' || c.status === status);
  if (!list.length) return toast('Nothing to copy');
  // Screenshot links need the inbox token, so agents get them over MCP or `grabby pull` instead.
  const text = formatExport(list.map((c) => ({ ...c, screenshot: null })), 'standard', { showIds: true });
  await copy(text, `Copied ${list.length} comment${list.length === 1 ? '' : 's'} for your AI agent (~${estimateTokens(text).toLocaleString()} tokens)`);
}

async function setStatus(c: Comment, next: 'open' | 'resolved'): Promise<void> {
  const res = await api(`/v1/comments/${encodeURIComponent(c.id)}`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
  if (!res.ok) return toast('Could not update the comment');
  c.status = next;
  render();
}

async function sendReply(c: Comment, button: HTMLButtonElement): Promise<void> {
  const draft = drafts.get(c.id);
  if (!draft?.text.trim() || button.disabled) return;
  button.disabled = true;
  try {
    const res = await api(`/v1/comments/${encodeURIComponent(c.id)}/replies`, { method: 'POST', body: JSON.stringify({ reply: { id: draft.id, text: draft.text } }) });
    if (!res.ok) return toast(res.status === 409 ? 'This thread is full' : 'Could not send the reply');
    const saved = ((await res.json()) as { comment: Comment }).comment;
    await loadRefs([saved]);
    drafts.delete(c.id);
    comments = comments.map((x) => (x.id === c.id ? saved : x));
    render();
  } catch (err) {
    if ((err as Error).message !== 'locked') toast('Could not send the reply');
  } finally {
    button.disabled = false;
  }
}

function thread(c: Comment): HTMLElement {
  const send = h('button', { class: 'btn', type: 'button', onClick: () => sendReply(c, send) }, 'Reply');
  const box = h('textarea', {
    rows: 1, maxlength: 5000, placeholder: 'Reply', 'aria-label': `Reply to ${authorLabel(c.author)}`,
    onInput: () => {
      const id = drafts.get(c.id)?.id ?? `rep_${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      if (box.value) drafts.set(c.id, { id, text: box.value });
      else drafts.delete(c.id);
    },
    onKeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void sendReply(c, send); },
  });
  box.value = drafts.get(c.id)?.text ?? '';
  const by = (r: GrabbyReply) => {
    const { role, name } = replyBy(c, r, refs.get(c.author.sessionId));
    return h('span', null, name && h('strong', null, `${name} `), h('span', { class: `role ${role.toLowerCase()}` }, role));
  };
  return h('div', { class: 'thread' },
    ...(c.replies ?? []).map((r) => h('div', { class: 'reply' },
      h('div', { class: 'meta' },
        by(r),
        h('span', { title: new Date(r.createdAt).toLocaleString() }, timeAgo(r.createdAt)),
      ),
      h('div', { class: 'reply-text' }, r.text),
      attachments(r.attachments),
    )),
    h('div', { class: 'reply-box' }, box, send),
  );
}

async function remove(c: Comment): Promise<void> {
  if (!confirm('Delete this comment and its images? This cannot be undone.')) return;
  const res = await api(`/v1/comments/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
  if (!res.ok) return toast('Could not delete the comment');
  comments = comments.filter((x) => x.id !== c.id);
  render();
}

function lightbox(src: string, alt: string): void {
  const close = () => box.remove();
  const box = h('button', { class: 'lightbox', type: 'button', 'aria-label': 'Close screenshot', onClick: close }, h('img', { src, alt }));
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
  });
  document.body.appendChild(box);
  box.focus();
}

/** Calls `show` with an image's blob: URL: fetched with the token, since the CSP allows only 'self' and blob:. */
function loadImage(key: string, path: string, show: (url: string) => void, fail: () => void): void {
  const cached = shotUrls.get(key);
  if (cached) return show(cached);
  api(path)
    .then(async (res) => {
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      shotUrls.set(key, url);
      show(url);
    })
    .catch(fail);
}

/** Thumbnails of the images someone attached; each opens full size in a new tab. */
function attachments(list?: GrabbyAttachment[]): HTMLElement | null {
  if (!list?.length) return null;
  return h('div', { class: 'images' }, ...list.map((a, i) => {
    const alt = `Attached image ${i + 1} of ${list.length}`;
    const link = h('a', { class: 'image', target: '_blank', rel: 'noopener' }, 'Loading…');
    loadImage(`a:${a.id}`, `/v1/attachments/${encodeURIComponent(a.id)}`, (url) => {
      clear(link);
      link.setAttribute('href', url);
      link.setAttribute('aria-label', `${alt}, open full size in a new tab`);
      link.appendChild(h('img', { src: url, alt }));
    }, () => { clear(link); link.appendChild(document.createTextNode('Image unavailable')); });
    return link;
  }));
}

function screenshot(c: Comment): HTMLElement {
  const holder = h('button', { class: 'shot', type: 'button', 'aria-label': 'Enlarge screenshot', disabled: !c.screenshot }, c.screenshot ? 'Loading…' : 'No screenshot');
  if (!c.screenshot) return holder;
  const show = (url: string) => {
    clear(holder);
    const alt = `Screenshot of the ${c.target.tag} this comment is about`;
    holder.appendChild(h('img', { src: url, alt, loading: 'lazy' }));
    holder.addEventListener('click', () => lightbox(url, alt));
  };
  loadImage(c.id, `/v1/screenshots/${encodeURIComponent(c.id)}`, show,
    () => { clear(holder); holder.appendChild(document.createTextNode('Screenshot unavailable')); });
  return holder;
}

function card(c: Comment): HTMLElement {
  const src = c.target.source;
  const where = src?.file ? `${src.file}${src.line != null ? `:${src.line}` : ''}` : null;
  const el = h('article', { class: 'card', id: `c-${c.id}` },
    screenshot(c),
    h('div', { class: 'body' },
      h('div', { class: 'text' }, c.comment),
      attachments(c.attachments),
      h('div', { class: 'meta' },
        h('strong', null, authorLabel(c.author)),
        h('span', null, c.page.route || '/'),
        h('span', { title: new Date(c.createdAt).toLocaleString() }, timeAgo(c.createdAt)),
        c.status === 'resolved' && h('span', { class: 'status resolved' }, 'Resolved'),
      ),
      h('div', { class: 'target' },
        c.members?.length
          ? h('span', { class: 'chip group' }, `${c.members.length} elements`)
          : c.area && h('span', { class: 'chip group' }, 'Area'),
        h('span', { class: 'chip' }, `${c.members?.length ? 'in ' : ''}${c.target.kind} · <${c.target.tag}>`),
        c.target.component && h('span', { class: 'chip' }, c.target.component),
        where && h('code', { class: 'chip', title: 'Source file' }, where),
      ),
      c.members?.length ? h('ul', { class: 'members' }, ...c.members.map((m) => h('li', null,
        m.label || `<${m.tag}>`,
        m.source?.file ? h('code', null, ` ${m.source.file.split(/[\\/]/).pop()}${m.source.line != null ? `:${m.source.line}` : ''}`) : null,
      ))) : null,
      thread(c),
      h('div', { class: 'actions' },
        c.status === 'open'
          ? h('button', { class: 'btn', type: 'button', onClick: () => setStatus(c, 'resolved') }, 'Mark resolved')
          : h('button', { class: 'btn', type: 'button', onClick: () => setStatus(c, 'open') }, 'Reopen'),
        h('button', { class: 'btn link', type: 'button', onClick: () => copy(formatExport([{ ...c, screenshot: null }], 'detailed', { showIds: true }), 'Copied this comment for your AI agent') }, 'Copy for AI'),
        h('button', { class: 'btn link danger', type: 'button', onClick: () => remove(c) }, 'Delete'),
      ),
    ),
  );
  return el;
}

function render(): void {
  clear(app);
  const counts = { open: 0, resolved: 0, all: comments.length };
  for (const c of comments) counts[c.status]++;
  const tab = (value: Status, label: string) => h('button', {
    type: 'button', 'aria-pressed': String(status === value),
    onClick: () => { status = value; render(); },
  }, `${label} ${counts[value]}`);
  const site = meta?.projects[0]?.allowedOrigins.find((o) => !/localhost|127\.0\.0\.1/.test(o));

  app.appendChild(h('header', null, h('div', { class: 'bar' },
    h('div', { class: 'brand' }, 'Grabby inbox', site && h('small', null, site.replace(/^https?:\/\//, ''))),
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Show' }, tab('open', 'Open'), tab('resolved', 'Resolved'), tab('all', 'All')),
    h('button', { class: 'btn primary', type: 'button', onClick: copyAll }, 'Copy all for AI'),
  )));

  const list = comments.filter((c) => status === 'all' || c.status === status).reverse();
  const main = h('main', null);
  if (!list.length) {
    const link = feedbackLink();
    main.appendChild(h('div', { class: 'empty' },
      h('h2', null, status === 'resolved' ? 'Nothing resolved yet' : 'No feedback yet'),
      h('p', null, status === 'resolved' ? 'Comments you mark resolved show up here.' : 'Send reviewers this link. They click Comment, pick anything on the page, and type. No account needed.'),
      link && status !== 'resolved' && h('div', { class: 'share' },
        h('code', null, link),
        h('button', { class: 'btn', type: 'button', onClick: () => copy(link, 'Feedback link copied') }, 'Copy link'),
      ),
    ));
  }
  for (const c of list) main.appendChild(card(c));
  app.appendChild(main);

  const link = feedbackLink();
  app.appendChild(h('footer', null,
    link && h('button', { class: 'btn link', type: 'button', onClick: () => copy(link, 'Feedback link copied') }, 'Copy feedback link'),
    h('span', null, meta?.alerts.slack || meta?.alerts.webhook || meta?.alerts.email ? 'Alerts: on' : 'Alerts: off (npx @githumbi/grabby alerts --slack <url>)'),
    h('button', { class: 'btn link', type: 'button', onClick: forget }, 'Forget this browser'),
  ));

  if (focusId) {
    const target = document.getElementById(`c-${focusId}`);
    if (target) {
      target.scrollIntoView({ block: 'center' });
      target.classList.add('flash');
      setTimeout(() => target.classList.remove('flash'), 2400);
      focusId = null;
    }
  }
}

/** Needs Web Crypto, which plain http outside localhost lacks; those replies then read "Anonymous". */
async function loadRefs(list: Comment[]): Promise<void> {
  if (!crypto.subtle) return;
  await Promise.all(list.map(async ({ author, replies }) => {
    if (refs.has(author.sessionId) || !replies?.some((r) => r.author.ref && !r.author.name)) return;
    refs.set(author.sessionId, await publicRef(author.sessionId));
  }));
}

async function load(): Promise<void> {
  try {
    const [metaRes, listRes] = await Promise.all([api('/v1/meta'), api('/v1/comments?status=all&limit=500')]);
    if (!metaRes.ok || !listRes.ok) throw new Error('load');
    meta = await metaRes.json() as Meta;
    const next = ((await listRes.json()) as { comments: Comment[] }).comments;
    await loadRefs(next);
    // Auto-refresh only redraws when something changed, so the page doesn't jump.
    const signature = next.map((c) => `${c.id}:${c.status}:${c.updatedAt}:${c.screenshot ? 1 : 0}:${c.replies?.length ?? 0}:${attachmentsOf(c).length}`).join();
    if (signature === lastSignature && app.querySelector('main')) return;
    // Never redraw under someone typing a reply; the next refresh catches up.
    if (document.activeElement instanceof HTMLTextAreaElement) return;
    lastSignature = signature;
    comments = next;
    if (focusId && comments.find((c) => c.id === focusId)?.status === 'resolved') status = 'all';
    render();
  } catch (err) {
    if ((err as Error).message !== 'locked' && !comments.length) {
      clear(app);
      app.appendChild(h('p', { class: 'boot' }, 'Could not load feedback. Check your connection and reload.'));
    }
  }
}

readHash();
if (token) void load();
else renderLocked();

window.addEventListener('hashchange', () => { readHash(); if (token) void load(); });
setInterval(() => { if (token && document.visibilityState === 'visible') void load(); }, 30_000);
