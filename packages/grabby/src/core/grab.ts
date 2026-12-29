import type {
  AreaBox,
  GrabbyOptions,
  GrabbyAPI,
  GrabbyAttachment,
  GrabbyComment,
  GrabbyReply,
  Plugin,
  ComponentResolver,
  SourceResolver,
  ThemeMode,
  DetailLevel,
} from './types';
import { createStore } from './store';
import { createOverlayRenderer } from './overlay/overlay-renderer';
import { createCrosshair } from './overlay/crosshair';
import { showToast, disposeToast, type ToastDetail } from './overlay/toast';
import { createElementPicker } from './picker/element-picker';
import { createKeyboardHandler } from './keyboard/keyboard-handler';
import { createPluginRegistry } from './plugins/plugin-registry';
import { createWebhookPlugin } from './plugins/webhook-plugin';
import { createThemeManager } from './toolbar/theme-manager';
import { createToolbarRenderer } from './toolbar/toolbar-renderer';
import { createCommentsPanel, isOpen } from './toolbar/comments-panel';
import { createCommentPopover } from './toolbar/comment-popover';
import { createCopySheet, type CopyMode } from './toolbar/copy-sheet';
import { createCoachMark } from './toolbar/coach-mark';
import { createOutbox, type Outbox, type SyncState } from './sync/outbox';
import { createThreads, type ThreadList } from './sync/threads';
import { createThreadPopover, type ThreadView } from './toolbar/thread-popover';
import { consumeDeepLink, queueOpen, type DeepLink } from './live/deep-link';
import { consumeFeedbackLink, startFeedbackSession, endFeedbackSession } from './live/activation';
import { getScreenshot } from './storage/screenshot-store';
import { createFreezeOverlay } from './overlay/freeze-overlay';
import { createMarkers } from './overlay/markers';
import { createGroupOutline, type GroupSpec } from './overlay/group-outline';
import { areaToBox, commonContainer, unionBox } from './picker/region';
import { describeArea, describeComment, describeElement, describeGroup } from './capture/describe';
import { showSelectFeedback, disposeFeedbackStyles } from './overlay/select-feedback';
import { TOOLBAR_TOAST_OFFSET } from './constants';
import { safeQuery } from './utils';
import { isUiNode, eventTarget, isEditableElement, disposeUiRoot, setStyleNonce } from './ui/root';
import { loadHistory, saveHistory, clearPersistedHistory, flushPendingWrite } from './storage/history-persistence';
import { putScreenshot, deleteScreenshots } from './storage/screenshot-store';
import { captureTarget, captureMember } from './capture/capture';
import type { PreparedImage } from './capture/image';
import { captureScreenshot, disposeScreenshotSandbox, type Screenshot } from './capture/screenshot';
import { authorLabel, formatExport } from './capture/export';
import { sanitizeRoute } from './capture/redact';
import { disposeStyleBaseline } from './capture/styles';
import { randomId, currentAuthor, loadIdentity, saveIdentity, clearIdentity, getSessionId, allSessionIds, setTeamToken } from './identity/session';
import { composeAdapters, DEFAULT_ADAPTERS } from './adapters';
import { isNoiseClass } from './capture/preview';

const MAX_COMMENTS = 200;
const LEVEL_KEY = 'grabby:v1:level';
/** How long an Undo stays on offer after comments are cleared or deleted. */
const UNDO_MS = 8000;
/** How often an open toolbar asks the collector for new replies. */
const THREADS_POLL_MS = 60_000;
/** Replies already opened in this browser, by comment id, so new ones can be flagged. */
const SEEN_KEY = 'grabby:v1:seen';
/** The collector returns at most this many comments; a full page may be missing some. */
const THREADS_PAGE = 500;
/** 3s for a page that has just loaded to render; 1.5s when it was already open. */
const ARRIVE_LOOKS = 10;
const HERE_LOOKS = 5;

function loadSeen(): Record<string, number> {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, number> : {};
  } catch {
    return {};
  }
}

function getDefaultOptions(): GrabbyOptions {
  return {
    // Alt/Option+G: the old Cmd/Ctrl+C default swallowed normal copying.
    activationKey: 'Alt+G',
    activationMode: 'toggle',
    keyHoldDuration: 0,
    enabled: true,
    enableInInputs: false,
    devOnly: true,
    showToolbar: true,
    themeMode: 'light',
    mode: 'local',
    persistHistory: true,
    copyOnComment: false,
    detailLevel: 'standard',
    screenshots: true,
    captureQueryParams: [],
  };
}

export function init(options?: Partial<GrabbyOptions>): GrabbyAPI {
  if (options?.mode === 'live' && !consumeFeedbackLink(options.projectKey)) {
    return createDormantApi(options);
  }
  return createGrabInstance(options);
}

/**
 * Live mode for a visitor who didn't open a feedback link: no UI and no
 * listeners. `show()` starts a feedback session and boots the real thing;
 * anything configured before that is replayed onto it. Undelivered comments
 * from an earlier visit are still sent in the background.
 */
function createDormantApi(options: Partial<GrabbyOptions>): GrabbyAPI {
  let real: GrabbyAPI | null = null;
  const queued: Array<(api: GrabbyAPI) => void> = [];
  const later = (fn: (api: GrabbyAPI) => void) => { if (real) fn(real); else queued.push(fn); };
  const flusher = options.server ? flushLeftovers(options) : null;

  const api: GrabbyAPI = {
    ...createNoopApi(),
    setOptions: (o) => later((a) => a.setOptions(o)),
    registerPlugin: (p) => later((a) => a.registerPlugin(p)),
    unregisterPlugin: (n) => later((a) => a.unregisterPlugin(n)),
    setComponentResolver: (r) => later((a) => a.setComponentResolver(r)),
    setSourceResolver: (r) => later((a) => a.setSourceResolver(r)),
    identify: (u) => later((a) => a.identify(u)),
    show() {
      if (real) { real.show(); return; }
      flusher?.dispose();
      startFeedbackSession();
      real = createGrabInstance(options);
      for (const fn of queued.splice(0)) fn(real);
      // From here on the dormant handle simply forwards.
      Object.assign(api, real);
    },
  };
  return api;
}

/** A comment without the given attachments, on itself and its replies. */
function withoutImages(c: GrabbyComment, ids: string[]): GrabbyComment {
  const strip = <T extends { attachments?: GrabbyAttachment[] }>(from: T): T =>
    (from.attachments ? { ...from, attachments: from.attachments.filter((a) => !ids.includes(a.id)) } : from);
  return { ...strip(c), ...(c.replies ? { replies: c.replies.map(strip) } : {}) };
}

/** Delivers comments queued on an earlier visit, without any UI. */
function flushLeftovers(options: Partial<GrabbyOptions>): Outbox | null {
  try {
    if (!localStorage.getItem('grabby:v1:outbox')) return null;
  } catch {
    return null;
  }
  let comments = loadHistory();
  return createOutbox({
    server: options.server!,
    projectKey: options.projectKey,
    getComment: (id) => comments.find((c) => c.id === id),
    getScreenshot,
    onState(id, state) {
      comments = comments.map((c) => (c.id === id ? { ...c, sync: state } : c));
      saveHistory(comments);
    },
    onImageFailed(id, image) {
      comments = comments.map((c) => (c.id === id ? withoutImages(c, [image]) : c));
      saveHistory(comments);
    },
  });
}

const COLLAPSED_KEY = 'grabby:v1:collapsed';

function loadCollapsed(): boolean {
  try { return sessionStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
}

function saveCollapsed(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(COLLAPSED_KEY, '1');
    else sessionStorage.removeItem(COLLAPSED_KEY);
  } catch { /* private mode: lasts for this page only */ }
}

declare const ngDevMode: unknown;
declare const process: { env: Record<string, string | undefined> };

/**
 * Best guess at whether the host app is a development build. Both checks are
 * written as bare identifiers on purpose: bundlers replace `ngDevMode` and
 * `process.env.NODE_ENV` with literals at build time, including inside
 * dependencies, and a property read off globalThis would never be replaced.
 */
export function isDevMode(): boolean {
  try {
    if (typeof ngDevMode !== 'undefined' && ngDevMode === false) return false;
  } catch { /* not an Angular build */ }
  try {
    if (process.env.NODE_ENV === 'production') return false;
  } catch { /* no process shim in this bundle */ }
  return true;
}

function loadLevel(fallback: DetailLevel): DetailLevel {
  try {
    const v = localStorage.getItem(LEVEL_KEY);
    if (v === 'compact' || v === 'standard' || v === 'detailed') return v;
  } catch { /* ignore */ }
  return fallback;
}

function saveLevel(level: DetailLevel): void {
  try { localStorage.setItem(LEVEL_KEY, level); } catch { /* ignore */ }
}

/** No-op API returned when devOnly is true and the app is in production. */
export function createNoopApi(): GrabbyAPI {
  const noop = () => {};
  return {
    activate: noop,
    deactivate: noop,
    toggle: noop,
    isActive: () => false,
    setOptions: noop,
    registerPlugin: noop,
    unregisterPlugin: noop,
    setComponentResolver: noop,
    setSourceResolver: noop,
    showToolbar: noop,
    hideToolbar: noop,
    setThemeMode: noop,
    getComments: () => [],
    exportComments: () => '',
    deleteComment: noop,
    clearComments: noop,
    identify: noop,
    show: noop,
    hide: noop,
    dispose: noop,
  };
}

export function createGrabInstance(options?: Partial<GrabbyOptions>): GrabbyAPI {
  const defaults = getDefaultOptions();
  const merged: GrabbyOptions = { ...defaults, ...options };

  const live = merged.mode === 'live';
  // Live mode is meant for production builds; local mode stays out of them.
  if (!live && merged.devOnly && !isDevMode()) {
    return createNoopApi();
  }
  const identityMode = merged.identity ?? (live ? 'ask' : 'none');
  let identifiedUser: { id?: string; name: string } | null = null;

  // Threads: replies under a comment, kept by the collector (live mode only).
  const deepLink: DeepLink = live ? consumeDeepLink() : { commentId: null, team: false };
  /** A comment to scroll to and open once it is on the page (from a link, or the list). */
  let openWhenReady: string | null = deepLink.commentId;
  let openTries = 0;
  /** Looks (300ms apart) for its element on the right page before the thread opens without one. */
  let openLooks = ARRIVE_LOOKS;
  /** Already sent to that comment's page once; a site that redirects must not be sent there again. */
  let openMoved = !!deepLink.arrived;
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  /** The collector answered /v1/threads; older collectors don't, and nothing changes for them. */
  let threadsOn = false;
  /** The collector takes images on comments and replies. */
  let imagesOn = false;
  /** Images attached on this page that the collector doesn't list yet, by attachment id. */
  const localImages = new Map<string, Blob>();
  /** Replies whose images are on their way right now. */
  let replyUploads = 0;
  /** Other people's comments, for the team or on a site with shared comments. They stay in memory. */
  let remote: GrabbyComment[] = [];
  /** Reviewers see everyone's comments here; undefined when the collector is too old to say (or take an approval). */
  let shared: boolean | undefined;
  /** Public refs of this reviewer's sessions, to tell their replies from other people's. */
  let myRefs: string[] = [];
  let seen = loadSeen();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  const threads = live && merged.server
    ? createThreads({
      server: merged.server,
      projectKey: merged.projectKey,
      onTeamRejected() {
        dropRemote();
        showToast('This team link no longer works. Open the latest one.');
      },
    })
    : null;

  setStyleNonce(merged.styleNonce);
  const store = createStore(merged);

  // Seed comments from localStorage (if enabled)
  if (merged.persistHistory) {
    const persisted = loadHistory();
    if (persisted.length > 0) {
      store.state.toolbar = { ...store.state.toolbar, comments: persisted };
    }
  }

  // Reviewers on a live site may not be developers: name elements in plain words.
  const overlay = createOverlayRenderer({ plainLabels: live });
  const groupOutline = createGroupOutline();
  const crosshair = createCrosshair();
  const freezeOverlay = createFreezeOverlay();
  const pluginRegistry = createPluginRegistry();
  const themeManager = createThemeManager();
  const coachMark = createCoachMark();
  let outbox: Outbox | null = null;

  // Adapters are tried per element, so a late-mounting app or a page mixing
  // frameworks still resolves. Explicit resolvers (setComponentResolver)
  // replace them.
  const adapters = composeAdapters(merged.adapters ?? DEFAULT_ADAPTERS);
  let componentResolver: ComponentResolver | null = adapters.resolveComponent;
  let sourceResolver: SourceResolver | null = adapters.resolveSource;
  const cleanClasses = (list: string[]) => adapters.cleanClasses(list.filter((c) => !isNoiseClass(c)));

  // The element being commented on and its screenshot, captured the moment
  // it was clicked, before anything on the page can change.
  let selectedElement: Element | null = null;
  let selectedPin: { x: number; y: number } | undefined;
  // A multi-element or area selection (selectedElement is then the element around it).
  let selectedMembers: Element[] | null = null;
  let selectedArea: AreaBox | null = null;
  // Elements of multi-element comments made in this page view, for their marker's hover.
  const commentedMembers = new Map<string, Element[]>();
  let pendingShot: Promise<Screenshot | null> | null = null;
  // Elements commented on in this page view, so markers survive selectors
  // that change between renders (generated ids, say).
  const commentedElements = new Map<string, Element>();
  /** The comment whose thread or edit box was opened from its marker (not the list). */
  let editingFromMarker: string | null = null;
  let level = loadLevel(merged.detailLevel);
  // Close shrinks the toolbar to a corner button; remembered for the tab.
  let collapsed = loadCollapsed();

  // Screenshot deletions wait out the Undo window.
  const pendingShotDeletes = new Map<string, ReturnType<typeof setTimeout>>();

  themeManager.apply(store.state.toolbar.themeMode);
  updateToastOffset();

  function comments(): GrabbyComment[] {
    return store.state.toolbar.comments;
  }

  /** Everything this person may see: their own comments and, for the team or when shared, everyone else's. */
  function allComments(): GrabbyComment[] {
    if (!remote.length) return [...comments()];
    return [...comments(), ...remote].sort((a, b) => b.createdAt - a.createdAt);
  }

  function setComments(next: GrabbyComment[]): void {
    store.state.toolbar = { ...store.state.toolbar, comments: next };
    toolbar.update(store.state);
    commentsPanel.refresh(allComments());
    refreshThread();
  }

  function isOwn(c: GrabbyComment): boolean {
    return comments().some((x) => x.id === c.id);
  }

  // --- Threads ---
  function myRole(): 'team' | 'reviewer' {
    return threads?.isTeam() ? 'team' : 'reviewer';
  }

  function seesEveryone(): boolean {
    return myRole() === 'team' || shared === true;
  }

  /** Written by this reviewer. Replies from before refs existed are by the comment's author. */
  function isMyReply(c: GrabbyComment, r: GrabbyReply): boolean {
    return r.author.role === 'reviewer' && (r.author.ref ? myRefs.includes(r.author.ref) : isOwn(c));
  }

  function replyLabel(c: GrabbyComment, r: GrabbyReply): string {
    const { role, ref, name } = r.author;
    if (role === 'team') return name ?? 'Team';
    if (isMyReply(c, r)) return 'You';
    if (!name && !ref) return authorLabel(c.author);
    return authorLabel({ name, anonymous: !name, sessionId: ref ?? '' });
  }

  /** Someone replied since this thread was last opened here. */
  function isUnread(c: GrabbyComment): boolean {
    const replies = c.replies;
    if (!threadsOn || !replies?.length) return false;
    const last = replies[replies.length - 1];
    const fromMe = myRole() === 'team' ? last.author.role === 'team' : isMyReply(c, last);
    return !fromMe && replies.length > (seen[c.id] ?? 0);
  }

  function markSeen(c: GrabbyComment): void {
    const n = c.replies?.length ?? 0;
    if ((seen[c.id] ?? 0) === n) return;
    // Forget comments that no longer exist, so this never grows without bound.
    const known = new Set(allComments().map((x) => x.id));
    seen = Object.fromEntries(Object.entries(seen).filter(([id]) => known.has(id)));
    seen[c.id] = n;
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* storage unavailable */ }
    toolbar.update(store.state);
    markers.refresh();
  }

  const threadSig = (c: GrabbyComment) => JSON.stringify([c.status, c.approved, c.attachments ?? [], c.replies ?? []]);

  /** A local comment with the collector's status, approval and replies. */
  function withThread(local: GrabbyComment, server: GrabbyComment): GrabbyComment {
    const { replies: _old, approved: _was, attachments: _had, ...rest } = local;
    void _old; void _was; void _had;
    return { ...rest, status: server.status, ...collectorFields(withPendingImages(server, local)) };
  }

  /**
   * The collector's comment plus the images in `local` that are still on their
   * way to it. The ones that have arrived give up their local copy. A reply's
   * images aren't queued, so after a reload the unsent ones are gone.
   */
  function withPendingImages(server: GrabbyComment, local: GrabbyComment): GrabbyComment {
    const join = <T extends { attachments?: GrabbyAttachment[] }>(to: T, from: T | undefined, reply: boolean): T => {
      const listed = to.attachments ?? [];
      const mine = (from?.attachments ?? []).filter((a) => a.localId);
      dropImages(mine.filter((a) => listed.some((x) => x.id === a.id && !x.localId)).map((a) => a.id));
      const pending = mine.filter((a) => !listed.some((x) => x.id === a.id) && (!reply || localImages.has(a.id)));
      return pending.length ? { ...to, attachments: [...listed, ...pending] } : to;
    };
    return {
      ...join(server, local, false),
      ...(server.replies ? { replies: server.replies.map((r) => join(r, local.replies?.find((x) => x.id === r.id), true)) } : {}),
    };
  }

  // --- Attached images ---
  /** Keeps an image here until the collector lists it. */
  function keepImage({ blob, width, height }: PreparedImage): GrabbyAttachment {
    const id = randomId();
    localImages.set(id, blob);
    return { id, type: blob.type, width, height, localId: id };
  }

  function dropImages(ids: string[]): void {
    for (const id of ids) localImages.delete(id);
    void deleteScreenshots(ids);
  }

  const localImage = async (id: string) => localImages.get(id) ?? await getScreenshot(id);

  async function loadImage({ id }: GrabbyAttachment): Promise<Blob | null> {
    return await localImage(id) ?? await threads?.getImage(id) ?? null;
  }

  function imagesFailed(ids: string[]): void {
    dropImages(ids);
    remote = remote.map((c) => withoutImages(c, ids));
    setComments(comments().map((c) => withoutImages(c, ids)));
    showToast('The image couldn\'t be sent');
  }

  async function sendReplyImages(commentId: string, replyId: string, images: GrabbyAttachment[]): Promise<void> {
    replyUploads++;
    const failed: string[] = [];
    // One at a time, so they keep their order.
    for (const a of images) {
      if (!await threads!.putReplyImage(commentId, replyId, a, localImages.get(a.id)!)) failed.push(a.id);
    }
    replyUploads--;
    if (disposed) return;
    if (failed.length) imagesFailed(failed);
    loadThreads();
  }

  /** What only the collector writes. */
  function collectorFields(c: GrabbyComment): Pick<GrabbyComment, 'attachments' | 'replies' | 'approved'> {
    return {
      ...(c.attachments?.length ? { attachments: c.attachments } : {}),
      ...(c.replies?.length ? { replies: c.replies } : {}),
      ...(c.approved ? { approved: c.approved } : {}),
    };
  }

  /** A comment as the collector holds it, turned into one this browser can keep. */
  function fromServer(c: GrabbyComment, own: boolean): GrabbyComment {
    return {
      id: c.id, createdAt: c.createdAt, updatedAt: c.updatedAt, status: c.status, comment: c.comment,
      author: c.author, page: c.page, target: c.target, screenshot: null, framework: c.framework,
      ...(own ? { sync: 'sent' as const } : {}),
      ...(c.pin ? { pin: c.pin } : {}),
      ...(c.members?.length ? { members: c.members } : {}),
      ...(c.area ? { area: c.area } : {}),
      ...collectorFields(c),
    };
  }

  /**
   * Brings this browser in line with the collector: replies and Done arrive
   * on the reviewer's comments, comments from an earlier visit (or another
   * device) come back, ones the team removed go, and whoever may see everyone's gets them.
   */
  function applyThreads(list: ThreadList): void {
    // Dots, badge and tabs depend on these even when no comment changed.
    const modeChanged = !threadsOn || shared !== list.shared;
    threadsOn = true;
    shared = list.shared;
    myRefs = list.me ?? [];
    imagesOn = list.attachments === true;
    if (list.comments.length) coachMark.dismiss();
    const sessions = new Set(allSessionIds());
    const byId = new Map(list.comments.map((c) => [c.id, c]));
    const complete = list.comments.length < THREADS_PAGE;
    const now = Date.now();
    let changed = false;

    const kept: GrabbyComment[] = [];
    for (const c of comments()) {
      const server = byId.get(c.id);
      if (server) {
        const merged = withThread(c, server);
        if (threadSig(c) !== threadSig(merged)) {
          changed = true;
          kept.push(merged);
        } else kept.push(c);
        continue;
      }
      // Sent a while ago and gone from the collector: the team removed it.
      const removedByTeam = complete && c.sync === 'sent' && !outbox?.isQueued(c.id) && now - c.updatedAt > 60_000;
      if (removedByTeam) {
        changed = true;
        commentedElements.delete(c.id);
        commentedMembers.delete(c.id);
      } else kept.push(c);
    }

    const have = new Set(kept.map((c) => c.id));
    let latest: GrabbyComment | null = null;
    for (const c of list.comments) {
      if (have.has(c.id) || !sessions.has(c.author.sessionId) || outbox?.isQueued(c.id)) continue;
      kept.push(fromServer(c, true));
      have.add(c.id);
      changed = true;
      if (!latest || c.createdAt > latest.createdAt) latest = c;
    }
    // Their own comments on a new device say who they are, so don't ask again. Only when
    // comments come back, not on every load: "Change name" must keep asking.
    if (latest && list.role !== 'team' && shouldAskIdentity()) {
      const { name, anonymous } = latest.author;
      saveIdentity({ name, anonymous });
    }

    // Their own that aren't in `have` are being deleted.
    const others = seesEveryone() ? list.comments.filter((c) => !have.has(c.id) && !sessions.has(c.author.sessionId)).map((c) => {
      const known = remote.find((x) => x.id === c.id);
      return fromServer(known ? withPendingImages(c, known) : c, false);
    }) : [];
    const othersChanged = others.length !== remote.length || others.some((c, i) => c.id !== remote[i].id || threadSig(c) !== threadSig(remote[i]) || c.comment !== remote[i].comment);
    remote = others;

    if (changed) {
      setComments(kept.sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_COMMENTS));
    } else if (othersChanged || modeChanged) {
      refreshViews();
    }
    scheduleOpen(0);
  }

  function loadThreads(): void {
    if (!threads || disposed) return;
    void threads.load().then((list) => {
      // A team list still on its way when the viewer left team view is dropped.
      if (list && !disposed && (list.role !== 'team' || threads.isTeam())) applyThreads(list);
    });
  }

  function refreshViews(): void {
    toolbar.update(store.state);
    commentsPanel.refresh(allComments());
    markers.refresh();
    refreshThread();
  }

  /** No longer the team here: other people's comments go. */
  function dropRemote(): void {
    remote = [];
    shared = undefined;
    refreshViews();
  }

  /** One comment came back from the collector (after a reply, say). */
  function applyOne(server: GrabbyComment): void {
    if (isOwn(server)) {
      setComments(comments().map((c) => (c.id === server.id ? withThread(c, server) : c)));
    } else {
      remote = remote.map((c) => (c.id === server.id ? withThread(c, server) : c));
      refreshViews();
    }
  }

  /** The name this person's replies go out with. */
  function myName(): string | null {
    return myRole() === 'team' ? identifiedUser?.name ?? loadIdentity()?.name ?? null : authorNow().name;
  }

  function threadView(c: GrabbyComment): ThreadView {
    const team = myRole() === 'team';
    const mine = isOwn(c);
    const identity = loadIdentity();
    return {
      comment: c,
      heading: describeComment(c),
      mine,
      team,
      // A comment still on its way has nothing on the collector to reply to yet.
      canReply: threadsOn && (c.sync === undefined || c.sync === 'sent'),
      canAttach: imagesOn,
      // On their own comment a reviewer's reply carries the comment's name.
      askName: (team || (identityMode === 'ask' && !mine)) && !identifiedUser && !identity?.name,
      canApprove: shared !== undefined,
      replyLabel: (r) => replyLabel(c, r),
      // On another device the name may only be known from the comment itself.
      me: myName() ?? (mine ? c.author.name : null),
    };
  }

  /** Keeps an open thread in step with fresh data, or closes it when its comment is gone. */
  function refreshThread(): void {
    const id = threadPopover.openId();
    if (!id) return;
    const current = allComments().find((c) => c.id === id);
    if (!current) {
      threadPopover.hide();
      endMarkerEdit();
      return;
    }
    markSeen(current);
    threadPopover.update(threadView(current));
  }

  /** Closes everything else and outlines what the comment is about. */
  function focusComment(comment: GrabbyComment, element: Element | null, hint?: string) {
    closeAllPopovers();
    doDeactivate(true);
    editingFromMarker = comment.id;
    // An element that is gone leaves nothing to outline.
    const group = element && groupSpecFor(comment, element);
    if (group) groupOutline.show(group.spec, group.label);
    else if (element) overlay.show(element, comment.target.component, null, [], hint);
    return group;
  }

  function openThread(comment: GrabbyComment, element: Element | null, marker: Element | null): void {
    openWhenReady = null;
    focusComment(comment, element, '');
    markSeen(comment);
    threadPopover.show(threadView(comment), marker ?? element);
  }

  /** Without threads (dev mode, older collectors): the comment's text in the comment box. */
  function openEdit(comment: GrabbyComment, element: Element | null, marker: Element | null): void {
    const spec = focusComment(comment, element)?.spec;
    commentPopover.show({
      anchor: element ?? marker,
      anchorBox: spec ? ('area' in spec ? areaToBox(spec.element, spec.area) : unionBox(spec.elements)) : null,
      initialValue: comment.comment,
      mode: 'edit',
      entryId: comment.id,
      writer: comment.author.name,
      heading: comment.members?.length || comment.area ? describeComment(comment) : undefined,
    });
  }

  function currentRoute(): string {
    return sanitizeRoute(location, store.state.options.captureQueryParams);
  }

  /** Opens a comment's thread, on its own page if that isn't this one. */
  function requestOpen(id: string): void {
    openWhenReady = id;
    openTries = 0;
    openMoved = false;
    openLooks = HERE_LOOKS;
    scheduleOpen(0);
  }

  /** Goes to the page a comment was left on. */
  function goToPage(comment: GrabbyComment): void {
    openMoved = true;
    openTries = 0;
    openLooks = ARRIVE_LOOKS;
    try {
      const to = new URL(comment.page.route, location.href);
      // The route comes from the collector: never follow it off this site (or into javascript:).
      if (to.origin !== location.origin) return;
      // A hash-only change keeps this page and its timer; anything else reloads, and the queue carries on.
      if (!to.hash || to.pathname + to.search !== location.pathname + location.search) queueOpen(comment.id);
      location.assign(to.href);
    } catch { /* not a usable route */ }
  }

  /**
   * Opens the comment a link (or the list) asked for. Its marker may not be
   * there yet (the page is still rendering, or the threads haven't loaded),
   * so this looks again for a moment. When the element is gone from its page,
   * the thread opens without it: a reply on it must still be readable.
   */
  function scheduleOpen(delay: number): void {
    if (!openWhenReady || openTimer || disposed) return;
    openTimer = setTimeout(() => {
      openTimer = null;
      const id = openWhenReady;
      if (!id) return;
      const comment = allComments().find((c) => c.id === id);
      if (comment && comment.page.route !== currentRoute()) {
        if (!openMoved) goToPage(comment);
      } else if (comment) {
        if (collapsed) expandToolbar();
        if (!store.state.toolbar.visible) api.showToolbar();
        const found = markers.find(id);
        if (found?.element && !found.button.hidden) {
          openWhenReady = null;
          found.element.scrollIntoView({ block: 'center' });
          // Let the marker settle on the scrolled page before anchoring to it.
          requestAnimationFrame(() => requestAnimationFrame(() => {
            if (disposed) return;
            const again = markers.find(id);
            openThread(comment, again?.element ?? found.element, again?.button ?? found.button);
          }));
          return;
        }
        if (openLooks-- <= 0) {
          openThread(comment, null, null);
          return;
        }
      }
      if (++openTries < 25) scheduleOpen(300);
      else openWhenReady = null;
    }, delay);
  }

  /** Something the reviewer would lose, or that hasn't reached the team yet. */
  function hasUnsentWork(): boolean {
    return commentPopover.hasDraft() || threadPopover.hasDraft() || (!!outbox && (replyUploads > 0 || comments().some((c) => c.sync === 'pending'
      || (c.attachments?.some((a) => a.localId) && outbox!.isQueued(c.id)))));
  }

  function exportText(list: GrabbyComment[], lvl: DetailLevel): string {
    const text = formatExport(list, lvl, { origin: location.host });
    return pluginRegistry.callTransformHook(text, list);
  }

  function authorNow(): GrabbyComment['author'] {
    if (identityMode === 'anonymous') return { name: null, anonymous: true, sessionId: getSessionId() };
    if (identifiedUser) {
      return { name: identifiedUser.name, anonymous: false, sessionId: getSessionId(), ...(identifiedUser.id ? { userId: identifiedUser.id } : {}) };
    }
    return currentAuthor(loadIdentity());
  }

  /** Ask for a name only when we'd otherwise have to guess. */
  function shouldAskIdentity(): boolean {
    return identityMode === 'ask' && !identifiedUser && !loadIdentity();
  }

  function identityLabel(): string | null {
    if (identityMode !== 'ask') return null;
    if (identifiedUser) return identifiedUser.name;
    const stored = loadIdentity();
    if (!stored) return null;
    return stored.anonymous || !stored.name ? 'anonymous' : stored.name;
  }

  function setSync(id: string, state: SyncState): void {
    const current = comments().find((c) => c.id === id);
    if (!current || current.sync === state) return;
    if (live && state === 'sent') showToast('Feedback sent. Thank you!');
    if (live && state === 'failed') showToast('Your feedback couldn\'t be sent. Please try again later.');
    setComments(comments().map((c) => (c.id === id ? { ...c, sync: state } : c)));
  }

  function toastDetail(c: GrabbyComment): ToastDetail {
    return {
      componentName: c.target.component,
      filePath: c.target.source?.file ?? null,
      line: c.target.source?.line ?? null,
      column: c.target.source?.column ?? null,
    };
  }

  // --- Saving a new comment ---
  interface SaveExtras {
    pin?: { x: number; y: number };
    members?: Element[] | null;
    area?: AreaBox | null;
    images?: PreparedImage[];
  }

  function saveComment(element: Element, text: string, shot: Promise<Screenshot | null> | null, extras: SaveExtras = {}): GrabbyComment {
    const { pin, members, area } = extras;
    const images = extras.images?.map(keepImage);
    const deps = { componentResolver, sourceResolver, cleanClasses };
    const now = Date.now();
    const comment: GrabbyComment = {
      id: randomId(),
      createdAt: now,
      updatedAt: now,
      status: 'open',
      comment: text,
      author: authorNow(),
      page: {
        route: sanitizeRoute(location, store.state.options.captureQueryParams),
        title: document.title,
        viewport: [window.innerWidth, window.innerHeight],
      },
      target: captureTarget(element, deps),
      screenshot: null,
      framework: adapters.frameworkFor(element),
      ...(outbox ? { sync: 'pending' as const } : {}),
      ...(pin ? { pin } : {}),
      ...(members?.length ? { members: members.map((el) => captureMember(el, deps)) } : {}),
      ...(area ? { area } : {}),
      ...(images?.length ? { attachments: images } : {}),
    };
    // Also on disk, so they still go out on the next visit.
    for (const a of images ?? []) void putScreenshot(a.id, localImages.get(a.id)!);
    commentedElements.set(comment.id, element);
    if (members?.length) commentedMembers.set(comment.id, members);

    setComments([comment, ...comments()].slice(0, MAX_COMMENTS));
    pluginRegistry.callHook('onComment', comment, element);
    outbox?.send(comment.id);

    if (shot) void attachScreenshot(comment.id, shot);

    const count = comments().length;
    if (live) {
      showToast('Thanks! Sending your feedback…');
      return comment;
    }
    const copyAction = { label: count === 1 ? 'Copy' : `Copy all ${count}`, onClick: openCopySheet, primary: true };
    if (store.state.options.copyOnComment) {
      void writeClipboard(exportText([comment], level)).then((ok) => {
        showToast(ok ? 'Comment saved and copied' : 'Comment saved (clipboard blocked)', {
          detail: toastDetail(comment),
          actions: count > 1 ? [copyAction] : [],
        });
      });
    } else {
      showToast(count === 1 ? 'Comment saved' : `Comment saved · ${count} total`, {
        detail: toastDetail(comment),
        actions: [copyAction],
      });
    }
    return comment;
  }

  async function attachScreenshot(id: string, shot: Promise<Screenshot | null>): Promise<void> {
    const result = await shot;
    if (!result) return;
    await putScreenshot(id, result.blob);
    const current = comments().find((c) => c.id === id);
    if (!current) {
      // Deleted while the screenshot was rendering.
      void deleteScreenshots([id]);
      return;
    }
    const updated: GrabbyComment = { ...current, screenshot: { localId: id, width: result.width, height: result.height } };
    setComments(comments().map((c) => (c.id === id ? updated : c)));
    pluginRegistry.callHook('onScreenshot', updated, result.blob);
    outbox?.sendScreenshot(id);
  }

  // --- Removing comments, with Undo ---
  /**
   * `withdraw`: the reviewer is discarding these, so take them back off the
   * collector too (after the Undo window). Off for clears that only tidy this
   * browser, like Copy & clear.
   */
  function removeComments(ids: string[], message: string | null, withdraw = false): void {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const before = comments();
    const removed = before.filter((c) => idSet.has(c.id));
    for (const id of ids) {
      commentedElements.delete(id);
      commentedMembers.delete(id);
    }
    setComments(before.filter((c) => !idSet.has(c.id)));

    // Only comments from a live session (they carry a sync state) ever went
    // to a collector.
    const withdrawn = withdraw && outbox ? removed.filter((c) => c.sync !== undefined) : [];
    // remove() drops queued sends (a screenshot, say); Undo must redo those.
    const hadQueued = new Set(withdrawn.filter((c) => outbox!.isQueued(c.id)).map((c) => c.id));
    for (const c of withdrawn) outbox!.remove(c.id, c.author.sessionId, message ? UNDO_MS + 500 : 0);

    const shotIds = removed.flatMap((c) => [c.screenshot, ...(c.attachments ?? [])].flatMap((i) => i?.localId ?? []));
    const key = randomId();
    pendingShotDeletes.set(key, setTimeout(() => {
      pendingShotDeletes.delete(key);
      dropImages(shotIds);
    }, UNDO_MS + 500));

    if (!message) return;
    showToast(message, {
      duration: UNDO_MS,
      actions: [{
        label: 'Undo',
        onClick: () => {
          clearTimeout(pendingShotDeletes.get(key));
          pendingShotDeletes.delete(key);
          const present = new Set(comments().map((c) => c.id));
          // Cancel the server delete; if it already went (the page was left
          // and came back), or the comment hadn't arrived yet, send it again.
          const resend = new Set(withdrawn
            .filter((c) => !present.has(c.id) && (!outbox!.cancelRemove(c.id) || c.sync !== 'sent' || hadQueued.has(c.id)))
            .map((c) => c.id));
          const back = removed
            .filter((c) => !present.has(c.id))
            .map((c) => (resend.has(c.id) ? { ...c, sync: 'pending' as const } : c));
          const restored = [...back, ...comments()]
            .sort((a, b) => b.createdAt - a.createdAt);
          setComments(restored);
          for (const id of resend) outbox?.send(id);
          showToast(`Restored ${removed.length} comment${removed.length === 1 ? '' : 's'}`);
        },
      }],
    });
  }

  // --- Clipboard ---
  async function writeClipboard(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      pluginRegistry.callHook('onCopyError', err instanceof Error ? err : new Error(String(err)));
      return false;
    }
  }

  function openCopySheet(): void {
    const list = comments();
    if (list.length === 0) {
      showToast('No comments to copy yet');
      return;
    }
    closeAllPopovers();
    copySheet.open({
      count: list.length,
      level,
      render: (lvl) => exportText(list, lvl),
    });
  }

  function isAnyToolbarElement(el: Element): boolean {
    return isUiNode(el) || freezeOverlay.isFreezeElement(el);
  }

  /**
   * Closing the comment box any way other than Save or Cancel (opening the
   * comments list, clicking outside) drops the half-made comment and its
   * held element, so the picker follows the mouse again.
   */
  function hideCommentPopover(): void {
    commentPopover.hide();
    threadPopover.hide();
    endMarkerEdit();
    if (picker.isHolding()) {
      clearSelection();
      picker.release();
    }
  }

  function clearSelection(): void {
    selectedElement = null;
    selectedPin = undefined;
    selectedMembers = null;
    selectedArea = null;
    pendingShot = null;
  }

  function endMarkerEdit(): void {
    if (!editingFromMarker) return;
    editingFromMarker = null;
    overlay.hide();
    groupOutline.hide();
  }

  /** Where in `el` a point is, as fractions of its box (for the marker). */
  function pinIn(el: Element, point: { x: number; y: number }): { x: number; y: number } {
    const rect = el.getBoundingClientRect();
    const frac = (v: number, start: number, size: number) => (size > 0 ? Math.min(1, Math.max(0, (v - start) / size)) : 0.5);
    return {
      x: Math.round(frac(point.x, rect.left, rect.width) * 1000) / 1000,
      y: Math.round(frac(point.y, rect.top, rect.height) * 1000) / 1000,
    };
  }

  /** The green outline for a saved multi-element or area comment, if its elements are on the page. */
  function groupSpecFor(comment: GrabbyComment, element: Element | null): { spec: GroupSpec; label: string } | null {
    if (comment.area && element) return { spec: { element, area: comment.area }, label: 'Area' };
    if (!comment.members?.length) return null;
    const known = commentedMembers.get(comment.id)?.filter((el) => el.isConnected);
    const elements = known?.length ? known : comment.members.flatMap((m) => safeQuery(m.selector) ?? []);
    return elements.length ? { spec: { elements }, label: `${comment.members.length} elements` } : null;
  }

  /** Opens the comment box for a multi-element or area selection. */
  function beginGroupComment(container: Element, point: { x: number; y: number }, spec: GroupSpec, heading: string, label: string, clip: { left: number; top: number; right: number; bottom: number } | null): void {
    selectedElement = container;
    selectedPin = pinIn(container, point);
    pendingShot = store.state.options.screenshots ? captureScreenshot(container, clip ?? undefined) : null;
    coachMark.dismiss();
    picker.hold(container, { spec, label });
    commentPopover.show({
      anchor: container,
      anchorBox: clip,
      mode: 'new',
      askIdentity: shouldAskIdentity(),
      writer: authorNow().name,
      canAttach: imagesOn,
      heading,
    });
  }

  function closeAllPopovers(): void {
    commentsPanel.hide();
    hideCommentPopover();
    copySheet.close();
  }

  // --- Picker ---
  const picker = createElementPicker({
    overlay,
    crosshair,
    groupOutline,
    getComponentResolver: () => componentResolver,
    getSourceResolver: () => sourceResolver,
    isToolbarElement: isAnyToolbarElement,
    getFreezeElement: () => freezeOverlay.getElement(),
    onHover(element) {
      store.state.hoveredElement = element;
      if (element) {
        pluginRegistry.callHook('onElementHover', element);
      }
    },
    onSelect(element, point) {
      selectedElement = element;
      selectedPin = pinIn(element, point);
      pendingShot = store.state.options.screenshots ? captureScreenshot(element) : null;
      pluginRegistry.callHook('onElementSelect', element);
      coachMark.dismiss();
      showSelectFeedback(element);
      // Keep the highlight on this element while the comment is written.
      picker.hold(element);
      commentPopover.show({ anchor: element, mode: 'new', askIdentity: shouldAskIdentity(), writer: authorNow().name, canAttach: imagesOn });
    },
    onSelectGroup(elements, point) {
      selectedMembers = elements;
      const heading = describeGroup(elements.map(describeElement));
      for (const el of elements) pluginRegistry.callHook('onElementSelect', el);
      beginGroupComment(commonContainer(elements), point, { elements }, heading, `${elements.length} elements`, unionBox(elements));
    },
    onSelectArea(container, area, point) {
      selectedArea = area;
      pluginRegistry.callHook('onElementSelect', container);
      beginGroupComment(container, point, { element: container, area }, describeArea(describeElement(container)), 'Area', areaToBox(container, area));
    },
  });

  // --- Numbered markers on commented elements (current page only) ---
  const markers = createMarkers({
    getComments: allComments,
    currentRoute,
    hint: () => (threadsOn ? 'Click to open' : 'Click to edit'),
    isUnread,
    isMine: isOwn,
    isOpen: (c) => editingFromMarker === c.id,
    findElement(comment) {
      const known = commentedElements.get(comment.id);
      if (known?.isConnected) return known;
      return safeQuery(comment.target.selector);
    },
    onHover(comment, element) {
      // Never disturb the highlight of a comment being written or edited.
      if (picker.isHolding() || editingFromMarker || commentPopover.isVisible() || threadPopover.isVisible()) return;
      const group = comment ? groupSpecFor(comment, element) : null;
      if (group) groupOutline.show(group.spec, group.label);
      else if (comment && element) overlay.show(element, comment.target.component, null, []);
      else {
        overlay.hide();
        groupOutline.hide();
      }
    },
    onOpen(comment, element, marker) {
      // Mid-way through a new comment: finish that one first.
      if (picker.isHolding()) return;
      if (threadsOn) openThread(comment, element, marker);
      else openEdit(comment, element, marker);
    },
  });

  /** Markers show while the toolbar is open; collapsing or hiding it hides them. */
  function updateMarkers(): void {
    markers.setVisible(store.state.toolbar.visible && !collapsed && store.state.options.enabled);
  }

  function doActivate(): void {
    if (!store.state.options.enabled) return;
    if (store.state.active) return;
    openWhenReady = null; // a thread still on its way must not interrupt a new comment

    if (store.state.toolbar.visible === false && store.state.options.showToolbar) {
      store.state.toolbar = { ...store.state.toolbar, visible: true };
      toolbar.show();
    }

    if (collapsed) expandToolbar();
    closeAllPopovers();
    store.state.active = true;
    picker.activate();
    pluginRegistry.callHook('onActivate');
    toolbar.update(store.state);
  }

  function doDeactivate(force = false): void {
    if (!store.state.active) return;

    // Don't deactivate if the page is frozen — the user explicitly asked to
    // keep selection mode alive.
    if (!force && store.state.frozen) return;

    store.state.active = false;
    store.state.frozen = false;
    freezeOverlay.hide();
    picker.deactivate();
    pluginRegistry.callHook('onDeactivate');
    toolbar.update(store.state);
  }

  function toggleFreeze(): void {
    store.state.frozen = !store.state.frozen;
    if (store.state.frozen) {
      freezeOverlay.show(store.state.hoveredElement);
    } else {
      freezeOverlay.hide();
    }
    toolbar.update(store.state);
  }

  // --- Toolbar ---
  const toolbar = createToolbarRenderer({
    onSelectionMode() {
      if (store.state.active) {
        doDeactivate(true);
      } else {
        doActivate();
      }
    },

    onHistory() {
      hideCommentPopover();
      copySheet.close();
      if (commentsPanel.isVisible()) {
        commentsPanel.hide();
      } else {
        commentsPanel.show(allComments());
      }
    },

    onEnableToggle() {
      closeAllPopovers();
      const newEnabled = !store.state.options.enabled;
      store.state.options = { ...store.state.options, enabled: newEnabled };
      if (!newEnabled) {
        doDeactivate(true);
      }
      toolbar.update(store.state);
    },

    // Close collapses the toolbar into a round button in the bottom-right
    // corner instead of removing it, so nothing is lost and it's one click
    // back. Comments keep sending while it's collapsed.
    onDismiss: collapseToolbar,
    onExpand: expandToolbar,

    onRetry: retryFailed,
  }, live
    ? { label: 'Comment', dismissLabel: 'Hide toolbar', expandLabel: 'Leave feedback', hideEnable: true, review: !!merged.server, count: () => allComments().filter(isOpen).length, unread: () => allComments().filter(isUnread).length }
    : { dismissLabel: 'Hide toolbar', expandLabel: 'Open Grabby toolbar' });

  /** Queues the comments that couldn't be sent again, and sends everything waiting now. */
  function retryFailed(): void {
    const ids = comments().filter((c) => c.sync === 'failed').map((c) => c.id);
    setComments(comments().map((c) => (c.sync === 'failed' ? { ...c, sync: 'pending' as const } : c)));
    for (const id of ids) outbox?.send(id);
    outbox?.flush();
  }

  function collapseToolbar(): void {
    closeAllPopovers();
    coachMark.dismiss();
    doDeactivate(true);
    collapsed = true;
    toolbar.collapse();
    saveCollapsed(true);
    updateToastOffset();
    updateMarkers();
  }

  function expandToolbar(): void {
    collapsed = false;
    toolbar.expand();
    saveCollapsed(false);
    updateToastOffset();
    updateMarkers();
  }

  // --- Comments panel ---
  const commentsPanel = createCommentsPanel({
    onHover(comment) {
      const el = comment ? safeQuery(comment.target.selector) : null;
      if (el && comment) {
        overlay.show(el, comment.target.component, null, []);
      } else {
        overlay.hide();
      }
    },

    onEdit(comment, rowEl) {
      overlay.hide();
      if (threadsOn) {
        commentsPanel.hide();
        requestOpen(comment.id);
        return;
      }
      const el = safeQuery(comment.target.selector);
      commentsPanel.hide();
      commentPopover.show({
        anchor: el ?? rowEl,
        initialValue: comment.comment,
        mode: 'edit',
        entryId: comment.id,
        writer: comment.author.name,
      });
    },

    onDelete(comment) {
      overlay.hide();
      removeComments([comment.id], 'Comment deleted', true);
    },

    onCopyAll() {
      overlay.hide();
      openCopySheet();
    },

    onClearAll() {
      overlay.hide();
      const n = comments().length;
      removeComments(comments().map((c) => c.id), `Cleared ${n} comment${n === 1 ? '' : 's'}`, true);
      commentsPanel.hide();
    },

    onChangeIdentity() {
      clearIdentity();
      commentsPanel.refresh(allComments());
      showToast('We\'ll ask for your name on your next comment');
    },

    onLeaveTeam() {
      setTeamToken(null);
      dropRemote();
      loadThreads();
    },
  }, {
    variant: live ? 'live' : 'local',
    showSync: !!merged.server,
    identityLabel,
    threads: () => threadsOn,
    team: () => threadsOn && myRole() === 'team',
    isUnread,
    replyLabel,
    isMine: isOwn,
    ...(live ? { currentRoute } : {}),
  });

  /** Saves a comment's new text, here and on the collector. */
  function saveEdit(id: string, text: string): void {
    setComments(comments().map((c) =>
      c.id === id ? { ...c, comment: text, updatedAt: Date.now(), ...(outbox ? { sync: 'pending' as const } : {}) } : c,
    ));
    // The server treats a re-send from the same session as an edit.
    outbox?.send(id);
    showToast('Comment updated');
  }

  // --- Thread under a comment (live) ---
  const threadPopover = createThreadPopover({
    loadImage,
    async onReply(comment, text, name, images) {
      if (!threads) return false;
      if (name) saveIdentity({ name, anonymous: false });
      const replyId = randomId();
      const updated = await threads.reply(comment.id, { id: replyId, text, name: myName() });
      if (!updated) {
        showToast('Your reply couldn\'t be sent. Please try again.');
        return false;
      }
      const attachments = images.map(keepImage);
      applyOne(attachments.length
        ? { ...updated, replies: updated.replies?.map((r) => (r.id === replyId ? { ...r, attachments } : r)) }
        : updated);
      if (attachments.length) void sendReplyImages(comment.id, replyId, attachments);
      showToast('Reply sent');
      return true;
    },
    async onStatus(comment, status) {
      if (!threads || !(await threads.setStatus(comment.id, status))) {
        showToast('That didn\'t save. Please try again.');
        return false;
      }
      applyOne({ ...comment, status });
      showToast(status === 'resolved' ? 'Marked as done' : 'Reopened');
      return true;
    },
    async onApprove(comment, approved) {
      const updated = await threads?.setApproved(comment.id, approved, myName());
      if (!updated) {
        showToast('That didn\'t save. Please try again.');
        return false;
      }
      applyOne(updated);
      showToast(approved ? 'Marked as done' : 'No longer marked as done');
      return true;
    },
    onEdit: (comment, text) => saveEdit(comment.id, text),
    onDelete(comment) {
      endMarkerEdit();
      removeComments([comment.id], 'Comment deleted', true);
    },
    onClose: endMarkerEdit,
  });

  // --- Copy sheet ---
  const copySheet = createCopySheet({
    async onCopy(text: string, mode: CopyMode): Promise<boolean> {
      const list = comments();
      const ok = await writeClipboard(text);
      if (!ok) return false;
      pluginRegistry.callHook('onCopySuccess', text, list);
      const noun = `${list.length} comment${list.length === 1 ? '' : 's'}`;
      if (mode === 'clear') {
        removeComments(list.map((c) => c.id), `Copied and cleared ${noun}`);
      } else {
        showToast(`Copied ${noun}`);
      }
      return true;
    },
    onLevelChange(next) {
      level = next;
      saveLevel(next);
    },
  });

  // --- Comment popover ---
  const commentPopover = createCommentPopover({
    onSubmit(value, ctx, identity) {
      if (identity) saveIdentity({ name: identity.name, anonymous: !identity.name });
      if (ctx.mode === 'new') {
        const element = selectedElement;
        const extras = { pin: selectedPin, members: selectedMembers, area: selectedArea, images: ctx.images };
        const shot = pendingShot;
        clearSelection();
        if (element) saveComment(element, value, shot, extras);
        doDeactivate(true);
        return;
      }
      if (!ctx.entryId) return;
      saveEdit(ctx.entryId, value);
      if (editingFromMarker) endMarkerEdit();
      else commentsPanel.show(allComments());
    },
    onCancel(ctx) {
      if (ctx.mode === 'new') {
        clearSelection();
        doDeactivate(true);
        return;
      }
      if (editingFromMarker) endMarkerEdit();
      else commentsPanel.show(allComments());
    },
    onDelete(ctx) {
      endMarkerEdit();
      if (ctx.entryId) removeComments([ctx.entryId], 'Comment deleted', true);
    },
  });

  // --- Close popovers on outside click ---
  function handleDocumentClick(e: MouseEvent): void {
    const target = eventTarget(e);
    if (!target) return;
    if (isAnyToolbarElement(target)) return;
    if (commentsPanel.isVisible() || commentPopover.isVisible() || threadPopover.isVisible() || copySheet.isVisible()) {
      closeAllPopovers();
    }
  }
  document.addEventListener('click', handleDocumentClick);

  // A refresh can land between a comment and its batched write, which would
  // lose it. pagehide covers reload and close; visibilitychange covers the
  // mobile case where pagehide isn't guaranteed to run.
  function handlePageHide(): void {
    flushPendingWrite();
    outbox?.flushOnExit();
  }
  function handleVisibilityChange(): void {
    if (document.visibilityState === 'hidden') flushPendingWrite();
    // Back on this tab: a reply may have arrived meanwhile.
    else if (store.state.toolbar.visible) loadThreads();
  }
  window.addEventListener('pagehide', handlePageHide);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Closing the tab mid-comment, or before comments reach the team, gets the
  // browser's own "Leave site?" prompt.
  function handleBeforeUnload(e: BeforeUnloadEvent): void {
    if (!live || !hasUnsentWork()) return;
    e.preventDefault();
    e.returnValue = '';
  }
  window.addEventListener('beforeunload', handleBeforeUnload);

  function updateToastOffset(): void {
    // The collapsed button sits in the corner, clear of centred toasts.
    if (store.state.toolbar.visible && !collapsed) {
      document.documentElement.style.setProperty('--grabby-toast-bottom', TOOLBAR_TOAST_OFFSET);
    } else {
      document.documentElement.style.removeProperty('--grabby-toast-bottom');
    }
  }

  // --- Freeze key handler (F key during selection mode) ---
  function handleFreezeKey(e: KeyboardEvent): void {
    if (e.key.toLowerCase() !== 'f' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (isEditableElement(eventTarget(e))) return;
    if (!store.state.active) return;
    e.preventDefault();
    toggleFreeze();
  }
  document.addEventListener('keydown', handleFreezeKey, true);

  // --- Escape closes the panel, or leaves selection mode ---
  function handleEscapeKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (isEditableElement(eventTarget(e))) return;
    if (commentPopover.isVisible() || threadPopover.isVisible() || copySheet.isVisible()) return;
    if (commentsPanel.isVisible()) {
      commentsPanel.hide();
      e.preventDefault();
      return;
    }
    if (!store.state.active) return;
    e.preventDefault();
    doDeactivate(true);
  }
  document.addEventListener('keydown', handleEscapeKey, true);

  const keyboard = createKeyboardHandler({
    getActivationKey: () => store.state.options.activationKey,
    getActivationMode: () => store.state.options.activationMode,
    getKeyHoldDuration: () => store.state.options.keyHoldDuration,
    getEnableInInputs: () => store.state.options.enableInInputs,
    onActivate: doActivate,
    onDeactivate: () => doDeactivate(),
    isActive: () => store.state.active,
  });

  const api: GrabbyAPI = {
    activate: doActivate,
    deactivate: () => doDeactivate(true),

    toggle(): void {
      if (store.state.active) {
        doDeactivate(true);
      } else {
        doActivate();
      }
    },

    isActive(): boolean {
      return store.state.active;
    },

    setOptions(opts: Partial<GrabbyOptions>): void {
      store.state.options = { ...store.state.options, ...opts };
    },

    registerPlugin(plugin: Plugin): void {
      if (plugin.options) {
        store.state.options = { ...store.state.options, ...plugin.options };
      }
      if (plugin.theme) {
        themeManager.applyOverrides(plugin.theme);
      }
      pluginRegistry.register(plugin, api);
    },

    unregisterPlugin(name: string): void {
      pluginRegistry.unregister(name);
    },

    setComponentResolver(resolver: ComponentResolver): void {
      componentResolver = resolver;
    },

    setSourceResolver(resolver: SourceResolver): void {
      sourceResolver = resolver;
    },

    showToolbar(): void {
      store.state.toolbar = { ...store.state.toolbar, visible: true };
      toolbar.show();
      toolbar.update(store.state);
      updateToastOffset();
    },

    hideToolbar(): void {
      closeAllPopovers();
      store.state.toolbar = { ...store.state.toolbar, visible: false };
      toolbar.hide();
      updateToastOffset();
    },

    setThemeMode(mode: ThemeMode): void {
      store.state.toolbar = { ...store.state.toolbar, themeMode: mode };
      themeManager.apply(mode);
      toolbar.update(store.state);
    },

    getComments(): GrabbyComment[] {
      return [...comments()];
    },

    exportComments(opts = {}): string {
      const ids = opts.ids ? new Set(opts.ids) : null;
      const list = ids ? comments().filter((c) => ids.has(c.id)) : comments();
      return exportText(list, opts.level ?? level);
    },

    deleteComment(id: string): void {
      removeComments([id], null, true);
    },

    clearComments(): void {
      removeComments(comments().map((c) => c.id), null);
    },

    identify(user) {
      identifiedUser = user && user.name ? { id: user.id, name: user.name.slice(0, 80) } : null;
      commentsPanel.refresh(allComments());
    },

    show() {
      if (live) startFeedbackSession();
      api.showToolbar();
    },

    hide() {
      if (live) endFeedbackSession();
      api.hideToolbar();
    },

    dispose(): void {
      disposed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (openTimer) clearTimeout(openTimer);
      threadPopover.dispose();
      flushPendingWrite();
      doDeactivate(true);
      document.removeEventListener('click', handleDocumentClick);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('keydown', handleFreezeKey, true);
      document.removeEventListener('keydown', handleEscapeKey, true);
      keyboard.dispose();
      picker.dispose();
      overlay.dispose();
      crosshair.dispose();
      freezeOverlay.dispose();
      markers.dispose();
      groupOutline.dispose();
      disposeToast();
      disposeFeedbackStyles();
      pluginRegistry.dispose();
      closeAllPopovers();
      toolbar.dispose();
      commentsPanel.dispose();
      commentPopover.dispose();
      copySheet.dispose();
      coachMark.dispose();
      outbox?.dispose();
      themeManager.dispose();
      disposeStyleBaseline();
      disposeScreenshotSandbox();
      document.documentElement.style.removeProperty('--grabby-toast-bottom');
      disposeUiRoot();
    },
  };

  if (store.state.options.enabled) {
    keyboard.start();
  }

  // Locally the toolbar appears when selection mode is first used. A live
  // feedback session shows it straight away, with first-visit tips.
  store.state.toolbar = { ...store.state.toolbar, visible: false };
  // Collapsed earlier in this tab: stay collapsed across pages.
  if (collapsed) toolbar.collapse();
  if (live && merged.showToolbar) {
    api.showToolbar();
    // Someone following a link, or back for another round, has been here before.
    if (!collapsed && !deepLink.commentId && !deepLink.team && !comments().length) coachMark.maybeShow();
  }

  store.subscribe((state, key) => {
    if (key === 'options') {
      if (state.options.enabled) {
        keyboard.start();
      } else {
        keyboard.stop();
        doDeactivate(true);
      }
    }
    if (key === 'options') updateMarkers();
    if (key === 'toolbar') {
      updateToastOffset();
      updateMarkers();
      markers.refresh();
      if (state.options.persistHistory) {
        if (state.toolbar.comments.length > 0) {
          saveHistory(state.toolbar.comments);
        } else {
          clearPersistedHistory();
        }
      }
    }
  });

  if (merged.server) {
    outbox = createOutbox({
      server: merged.server,
      projectKey: merged.projectKey,
      getComment: (id) => comments().find((c) => c.id === id),
      getScreenshot: localImage,
      onState: (id, state) => setSync(id, state),
      onImageFailed: (id, image) => { if (comments().some((c) => c.id === id)) imagesFailed([image]); },
    });
  }

  if (merged.webhookUrl) {
    api.registerPlugin(createWebhookPlugin(merged.webhookUrl));
  }

  // The toolbar may already be showing (a live session); show its markers.
  updateMarkers();

  if (threads) {
    loadThreads();
    pollTimer = setInterval(() => {
      if (store.state.toolbar.visible && !collapsed && document.visibilityState !== 'hidden') loadThreads();
    }, THREADS_POLL_MS);
    if (deepLink.team) showToast('Team view is on');
  }

  return api;
}
