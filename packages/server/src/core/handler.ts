import { formatExport, type DetailLevel, type GrabbyReply } from '@githumbi/grabby/export';
import { trimTrailingSlashes, type CollectorConfig, type ProjectConfig } from './config';
import { publicRef, randomToken, safeEqual, sha256Hex } from './crypto';
import { isHttpsUrl, isSlackWebhook, scheduleAlert, sendAlerts, sendReplyAlerts, type AlertEmail, type AlertTargets } from './alerts';
import { API_HEADERS, LOOPBACK_HOST, RateLimiter, forLog, isLoopbackOrigin, json, readJson, readLimited, text } from './http-util';
import { teamReplyEmail, type EmailSender } from './email';
import { MAX_ATTACHMENTS, type Storage } from './storage';
import type { ListFilter, StoredComment } from './types';
import { ID, MAX_IMAGE_SIDE, MAX_REPLIES, cleanName, parseApprovalPayload, parseCommentPayload, parseEmail, parseReplyPayload, sniffImage, toStoredShape, uploadedImage } from './validate';
import { SERVER_VERSION } from './version';

const MAX_JSON_BYTES = 64 * 1024;
const DEFAULT_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const LOCAL_PROJECT = 'local';
/** Sessions one reviewer can ask for at once: their own, plus ones from email links. */
const MAX_SESSIONS = 5;
const MAX_THREADS = 500;

/** Who sent a request, as the runtime sees it. */
export interface Peer {
  ip: string;
  /** The TCP peer is this machine (never true on a hosted runtime). */
  loopback: boolean;
  /** The Host header. */
  host: string;
  /** scheme://host as the runtime saw it, when it knows (Workers do). */
  origin?: string;
  /** This request's own keep-alive for background work (a Worker's ctx.waitUntil). */
  waitUntil?: (work: Promise<unknown>) => void;
}

/** The inbox page, built by scripts/build-inbox.mjs. */
export interface InboxAssets {
  html: string;
  js: string;
  css: string;
  /** Content hash, so the assets can be cached forever. */
  hash: string;
}

export interface HandlerDeps {
  storage: Storage;
  /** Keeps background work (alerts) alive after the response; Workers pass ctx.waitUntil. */
  waitUntil?: (work: Promise<unknown>) => void;
  limits?: { maxImageBytes?: number };
  log?: (message: string) => void;
  /** Served at /inbox when present. */
  inbox?: InboxAssets;
  /** Alert targets from the environment; they win over ones saved through the API. */
  alerts?: AlertTargets;
  /** Sends reply emails and owner alerts; without it nothing is emailed. `owner` wins over the saved address. */
  email?: { send: EmailSender; owner?: string | null };
  /** How long to gather a burst of comments into one alert. Default 20 s. */
  alertDelayMs?: number;
  /** This collector's public address, for links in alerts (default: from the Host header). */
  publicUrl?: string;
}

export type RequestHandler = (req: Request, peer: Peer) => Promise<Response>;

/** Who is reading: the admin token, the inbox token, or this machine talking to a local server. */
export type ReadRole = 'admin' | 'inbox' | 'local';

export interface RouteContext {
  req: Request;
  url: URL;
  params: Record<string, string>;
  origin: string | null;
  peer: Peer;
}

/** Who is asking about a thread. A reviewer reaches comments from their own sessions, or their whole project's when comments are shared. */
type Reviewer = { role: 'reviewer'; project: string; sessions: string[] };
type ThreadRole = { role: 'team' } | Reviewer;

type Route = (ctx: RouteContext) => Promise<Response> | Response;

export function createHandler(config: CollectorConfig, deps: HandlerDeps): RequestHandler {
  const { storage } = deps;
  const log = deps.log ?? ((m: string) => console.error(m));
  const maxImageBytes = deps.limits?.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const writeLimit = new RateLimiter(60);
  const sessionLimit = new RateLimiter(30);
  const shotLimit = new RateLimiter(20);
  const attachLimit = new RateLimiter(20);
  const readLimit = new RateLimiter(240);
  const fallbackWaitUntil = deps.waitUntil ?? ((work: Promise<unknown>) => { work.catch(() => {}); });

  /** Where this collector is reachable, for links in the inbox-token reply (an admin call). */
  function baseUrl(peer: Peer): string {
    if (deps.publicUrl) return trimTrailingSlashes(deps.publicUrl);
    if (peer.origin) return peer.origin;
    return `${config.public ? 'https' : 'http'}://${peer.host}`;
  }

  const PUBLIC_URL_SETTING = 'publicUrl';
  const HOST_SHAPE = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/;

  /**
   * The address alert links point at. Never the Host header of the request
   * that triggered the alert: anyone with the public key could forge it and
   * turn the owner's Slack link into a phishing link. Trusted sources only:
   * GRABBY_PUBLIC_URL, the runtime's own URL (Workers only get requests for
   * their real hostname), a local collector's checked loopback Host, or the
   * address recorded during an authenticated admin call.
   */
  async function alertBase(peer: Peer): Promise<string | null> {
    if (deps.publicUrl) return trimTrailingSlashes(deps.publicUrl);
    if (peer.origin) return peer.origin;
    if (!config.public) return `http://${peer.host}`;
    return storage.getSetting(PUBLIC_URL_SETTING);
  }

  async function alertTargets(): Promise<AlertTargets> {
    return {
      slack: deps.alerts?.slack || await storage.getSetting('alerts.slack'),
      webhook: deps.alerts?.webhook || await storage.getSetting('alerts.webhook'),
      email: deps.email?.owner || await storage.getSetting('alerts.email'),
    };
  }

  /**
   * The page a comment was made on, opened at that comment. The origin and
   * route came from a browser, so a link is only built for a site this
   * collector is set up for, and only if the route can't lead off it.
   */
  function pageLink(c: StoredComment, withSession: boolean): string | null {
    const project = config.projects.find((p) => p.id === c.projectId);
    if (!c.origin || !c.page.route.startsWith('/')) return null;
    if (!project?.allowedOrigins.includes(c.origin) && (config.public || !isLoopbackOrigin(c.origin))) return null;
    let url: URL;
    try { url = new URL(c.origin + c.page.route); } catch { return null; }
    if (url.origin !== c.origin || !/^https?:$/.test(url.protocol)) return null;
    if (project?.publicKey) url.searchParams.set('grabby', project.publicKey);
    url.hash = `grabby-c=${c.id}${withSession ? `&grabby-s=${c.author.sessionId}` : ''}`;
    return url.href;
  }

  const alertEmail: AlertEmail | undefined = deps.email && { send: deps.email.send, link: (c) => pageLink(c, false) };

  function projectForKey(key: string | null): ProjectConfig | null {
    if (!key) return null;
    return config.projects.find((p) => p.publicKey && safeEqual(p.publicKey, key)) ?? null;
  }

  function originAllowedAnywhere(origin: string): boolean {
    return config.projects.some((p) => p.allowedOrigins.includes(origin));
  }

  /** Origins that get CORS headers back. Nothing else can read responses. */
  function corsAllowed(origin: string | null): boolean {
    if (!origin) return false;
    if (originAllowedAnywhere(origin)) return true;
    return !config.public && isLoopbackOrigin(origin);
  }

  /** Which project a write belongs to, or why it's refused. */
  function authorizeWrite(ctx: RouteContext): { project: string } | { status: number; error: string } {
    const project = projectForKey(ctx.req.headers.get('x-grabby-key'));
    if (config.public) {
      if (!project) return { status: 401, error: 'Unknown or missing project key' };
      if (!ctx.origin || !project.allowedOrigins.includes(ctx.origin)) {
        return { status: 403, error: 'This site is not in the project\'s allowedOrigins' };
      }
      return { project: project.id };
    }
    if (ctx.origin && !isLoopbackOrigin(ctx.origin) && !originAllowedAnywhere(ctx.origin)) {
      return { status: 403, error: 'Origin not allowed' };
    }
    return { project: project?.id ?? LOCAL_PROJECT };
  }

  /** Reading needs the admin or inbox token, except from this machine to a local server. */
  async function authorizeRead(ctx: RouteContext): Promise<ReadRole | null> {
    const auth = ctx.req.headers.get('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (token && config.adminToken && safeEqual(token, config.adminToken)) return 'admin';
    if (token.startsWith('ik_')) {
      const hash = await storage.getSetting('inbox.tokenHash');
      if (hash && safeEqual(await sha256Hex(token), hash)) return 'inbox';
    }
    if (config.public) return null;
    return ctx.peer.loopback && (!ctx.origin || isLoopbackOrigin(ctx.origin)) ? 'local' : null;
  }

  /** For the thread routes: the team, a reviewer with their sessions, or why neither. */
  async function authorizeThread(ctx: RouteContext): Promise<ThreadRole | { status: number; error: string }> {
    const header = ctx.req.headers.get('x-grabby-session');
    const read = await authorizeRead(ctx);
    // On this machine a page with a session is a reviewer, as it is on a live site.
    if (read && (read !== 'local' || header === null)) return { role: 'team' };
    const sessions = (header ?? '').split(',').map((s) => s.trim());
    if (sessions.length > MAX_SESSIONS || !sessions.every((s) => ID.test(s))) {
      return { status: 401, error: 'A team token or a reviewer session is required' };
    }
    const auth = authorizeWrite(ctx);
    return 'error' in auth ? auth : { role: 'reviewer', project: auth.project, sessions };
  }

  function publicView(c: StoredComment) {
    const { screenshotFile: _file, ...rest } = c;
    void _file;
    return rest;
  }

  const owns = (who: Reviewer, c: StoredComment) => who.sessions.some((s) => safeEqual(s, c.author.sessionId));

  /** Whether a reviewer may see and answer this comment. Editing, deleting and screenshots always need its own session. */
  const reaches = (who: Reviewer, c: StoredComment) => c.projectId === who.project && (Boolean(config.sharedThreads) || owns(who, c));

  /**
   * A comment as a reviewer may see it. A session id is what lets a browser
   * edit and delete its comments, so someone else's is replaced by its public
   * ref, and their email and account id are left out.
   */
  async function reviewerView(c: StoredComment, who: Reviewer) {
    const { origin: _origin, projectId: _project, ...rest } = publicView(c);
    void _origin; void _project;
    if (owns(who, c)) return rest;
    const { name, anonymous, sessionId } = c.author;
    return { ...rest, author: { name, anonymous, sessionId: await publicRef(sessionId) } };
  }

  const threadView = async (c: StoredComment, who: ThreadRole) => (who.role === 'team' ? publicView(c) : reviewerView(c, who));

  /* ── routes ──────────────────────────────────────────────────────────── */

  async function postComment(ctx: RouteContext): Promise<Response> {
    if (!writeLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const auth = authorizeWrite(ctx);
    if ('error' in auth) return json(auth.status, { error: auth.error });

    const read = await readJson(ctx.req, MAX_JSON_BYTES);
    if (!read.ok) return json(read.status, { error: read.error });
    const body = read.body;
    if (body && typeof body === 'object' && (body as { website?: unknown }).website) {
      return json(202, { ok: true }); // honeypot field: a bot filled it in
    }
    const parsed = parseCommentPayload(body);
    if (!parsed.ok) return json(400, { error: parsed.error });
    if (!sessionLimit.allow(parsed.comment.author.sessionId)) return json(429, { error: 'Too many requests' });

    const stored: StoredComment = {
      ...toStoredShape(parsed.comment),
      status: 'open',
      screenshot: null,
      projectId: auth.project,
      receivedAt: Date.now(),
      origin: ctx.origin,
    };
    const result = await storage.upsert(stored);
    if (result === 'forbidden') return json(409, { error: 'A comment with this id already exists' });
    const who = stored.author.anonymous ? 'anonymous' : stored.author.name ?? 'anonymous';
    log(`[grabby] ${result === 'created' ? 'comment' : 'update'} from ${forLog(who)} on ${forLog(stored.page.route)}`);
    if (result === 'created') {
      const waitUntil = ctx.peer.waitUntil ?? fallbackWaitUntil;
      const base = await alertBase(ctx.peer);
      waitUntil(scheduleAlert({
        storage, targets: alertTargets, inbox: base ? `${base}/inbox` : null,
        delayMs: deps.alertDelayMs ?? 20_000, waitUntil, log, email: alertEmail,
      }).catch((err) => log(`[grabby] alert failed: ${forLog((err as Error).message)}`)));
    }
    return json(result === 'created' ? 201 : 200, { ok: true, id: stored.id });
  }

  async function putScreenshot(ctx: RouteContext): Promise<Response> {
    if (!shotLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const auth = authorizeWrite(ctx);
    if ('error' in auth) return json(auth.status, { error: auth.error });
    const comment = await storage.get(ctx.params.id);
    const session = ctx.req.headers.get('x-grabby-session');
    // Only the browser session that wrote the comment may attach its image.
    if (!comment || comment.projectId !== auth.project || !session || !safeEqual(session, comment.author.sessionId)) {
      return json(404, { error: 'No such comment' });
    }
    const raw = await readLimited(ctx.req, maxImageBytes);
    if (raw === 'too-large') return json(413, { error: `Screenshot too large (${(maxImageBytes / 1024 / 1024).toFixed(1)} MB max)` });
    const image = uploadedImage(raw);
    if (!image) return json(415, { error: `Screenshots must be WebP, PNG or JPEG, at most ${MAX_IMAGE_SIDE} pixels a side` });
    await storage.putScreenshot(comment.id, raw, { ...image, ...dimensions(ctx.url) });
    return json(200, { ok: true });
  }

  /** The size a browser says its image has: a display hint, so only bounded. */
  function dimensions(url: URL): { width: number; height: number } {
    const dim = (v: string | null) => Math.max(0, Math.min(10_000, Number.parseInt(v ?? '0', 10) || 0));
    return { width: dim(url.searchParams.get('w')), height: dim(url.searchParams.get('h')) };
  }

  /**
   * Whether this caller wrote the comment (no `replyId`) or that reply. A
   * reply stores only its author's public ref, so it is compared with refs
   * worked out here from the caller's real sessions.
   */
  async function mayAttach(who: ThreadRole, c: StoredComment, replyId: string | null): Promise<boolean> {
    if (replyId === null) return who.role === 'reviewer' && c.projectId === who.project && owns(who, c);
    const author = c.replies?.find((r) => r.id === replyId)?.author;
    if (!author || author.role !== who.role) return false;
    if (who.role === 'team') return true;
    const { ref } = author;
    return reaches(who, c) && ref !== undefined && (await Promise.all(who.sessions.map(publicRef))).some((r) => safeEqual(r, ref));
  }

  /** An image on a comment or reply, from whoever wrote it. Anything else looks like a missing comment. */
  async function putAttachment(ctx: RouteContext): Promise<Response> {
    if (!attachLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const who = await authorizeThread(ctx);
    if ('error' in who) return json(who.status, { error: who.error });
    const { id, aid } = ctx.params;
    if (!ID.test(aid)) return json(400, { error: 'Invalid attachment id' });
    const replyId = ctx.url.searchParams.get('reply');
    if (who.role === 'team' && replyId === null) return json(400, { error: 'The team attaches images to its replies: add ?reply=<id>' });
    const comment = await storage.get(id);
    if (!comment || !(await mayAttach(who, comment, replyId))) return json(404, { error: 'No such comment' });

    const raw = await readLimited(ctx.req, maxImageBytes);
    if (raw === 'too-large') return json(413, { error: `Image too large (${(maxImageBytes / 1024 / 1024).toFixed(1)} MB max)` });
    const image = uploadedImage(raw);
    if (!image) return json(415, { error: `Images must be WebP, PNG or JPEG, at most ${MAX_IMAGE_SIDE} pixels a side` });
    const saved = await storage.putAttachment(id, aid, raw, { ...image, ...dimensions(ctx.url) }, replyId ?? undefined);
    if (saved === 'full') return json(409, { error: `At most ${MAX_ATTACHMENTS} images` });
    return saved ? json(200, { ok: true }) : json(404, { error: 'No such comment' });
  }

  /** For the team, and reviewers who may see the comment the image belongs to. */
  async function getAttachment(ctx: RouteContext): Promise<Response> {
    if (!readLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const who = await authorizeThread(ctx);
    if ('error' in who) return json(who.status, { error: who.error });
    const found = await storage.getAttachment(ctx.params.aid);
    const comment = found && who.role === 'reviewer' ? await storage.get(found.commentId) : null;
    if (!found || (who.role === 'reviewer' && (!comment || !reaches(who, comment)))) return json(404, { error: 'No such image' });
    // A cached copy is only for the caller it was sent to.
    return imageResponse(found.data, { Vary: 'Origin, Authorization, X-Grabby-Key, X-Grabby-Session' });
  }

  /** The type comes from the bytes, never from what was claimed at upload. */
  function imageResponse(data: Uint8Array, headers: Record<string, string> = {}): Response {
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': sniffImage(data)?.type ?? 'application/octet-stream',
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': 'inline',
        ...headers,
      },
    });
  }

  /**
   * A reviewer deleting a comment they already sent. Same rules as attaching
   * a screenshot: the project key, an allowed origin, and the browser session
   * that wrote the comment. Anyone else gets the same 404 as a missing id.
   */
  async function deleteOwnComment(ctx: RouteContext): Promise<Response> {
    if (!writeLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const auth = authorizeWrite(ctx);
    if ('error' in auth) return json(auth.status, { error: auth.error });
    const comment = await storage.get(ctx.params.id);
    const session = ctx.req.headers.get('x-grabby-session');
    if (!comment || comment.projectId !== auth.project || !session || !safeEqual(session, comment.author.sessionId)) {
      return json(404, { error: 'No such comment' });
    }
    await storage.remove([comment.id]);
    log(`[grabby] comment withdrawn on ${forLog(comment.page.route)}`);
    return json(200, { ok: true });
  }

  async function getThreads(ctx: RouteContext): Promise<Response> {
    if (!readLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const who = await authorizeThread(ctx);
    if ('error' in who) return json(who.status, { error: who.error });
    const noStore = { 'Cache-Control': 'no-store' };
    if (who.role === 'reviewer') {
      const shared = Boolean(config.sharedThreads);
      const list = await storage.list({ status: 'all', projectId: who.project, ...(shared ? {} : { sessionIds: who.sessions }), limit: MAX_THREADS });
      return json(200, {
        role: 'reviewer', shared, attachments: true,
        me: await Promise.all(who.sessions.map(publicRef)),
        comments: await Promise.all(list.map((c) => reviewerView(c, who))),
      }, noStore);
    }
    const key = ctx.req.headers.get('x-grabby-key');
    const project = projectForKey(key);
    if (key && !project && config.public) return json(401, { error: 'Unknown project key' });
    const all = await storage.list({ status: 'all', projectId: project?.id ?? (key ? LOCAL_PROJECT : undefined), limit: MAX_THREADS });
    return json(200, { role: 'team', attachments: true, comments: all.map(publicView) }, noStore);
  }

  async function postReply(ctx: RouteContext): Promise<Response> {
    if (!writeLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const who = await authorizeThread(ctx);
    if ('error' in who) return json(who.status, { error: who.error });
    const read = await readJson(ctx.req, MAX_JSON_BYTES);
    if (!read.ok) return json(read.status, { error: read.error });
    const parsed = parseReplyPayload(read.body);
    if (!parsed.ok) return json(400, { error: parsed.error });

    const comment = await storage.get(ctx.params.id);
    // Someone else's comment looks exactly like a missing one.
    if (!comment || (who.role === 'reviewer' && !reaches(who, comment))) return json(404, { error: 'No such comment' });
    const { id, text: body, name } = parsed.reply;
    if (comment.replies?.some((r) => r.id === id)) return json(200, { ok: true, comment: await threadView(comment, who) });
    const own = who.role === 'reviewer' && owns(who, comment);
    const session = who.role === 'team' ? null : own ? comment.author.sessionId : who.sessions[0];
    if (session && !sessionLimit.allow(session)) return json(429, { error: 'Too many requests' });
    if ((comment.replies?.length ?? 0) >= MAX_REPLIES) return json(409, { error: 'This thread is full' });

    const reply: GrabbyReply = {
      id, createdAt: Date.now(), text: body,
      author: { name: own ? cleanName(comment.author.name) : name, role: who.role, ...(session ? { ref: await publicRef(session) } : {}) },
    };
    const saved = await storage.addReply(comment.id, reply, { reopen: who.role === 'reviewer' });
    if (!saved) return json(404, { error: 'No such comment' });
    log(`[grabby] ${who.role} reply on ${forLog(saved.page.route)}`);
    (ctx.peer.waitUntil ?? fallbackWaitUntil)(announceReply(ctx.peer, saved, reply)
      .catch((err) => log(`[grabby] reply alert failed: ${forLog((err as Error).message)}`)));
    return json(201, { ok: true, comment: await threadView(saved, who) });
  }

  /** A reviewer marking a comment as done, or taking that back. The team still decides when it is resolved. */
  async function postApproval(ctx: RouteContext): Promise<Response> {
    if (!writeLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const who = await authorizeThread(ctx);
    if ('error' in who) return json(who.status, { error: who.error });
    if (who.role === 'team') return json(403, { error: 'Only a reviewer can approve; the team resolves comments' });
    const read = await readJson(ctx.req, 4096);
    if (!read.ok) return json(read.status, { error: read.error });
    const parsed = parseApprovalPayload(read.body);
    if (!parsed.ok) return json(400, { error: parsed.error });

    const comment = await storage.get(ctx.params.id);
    if (!comment || !reaches(who, comment)) return json(404, { error: 'No such comment' });
    // A retry keeps the first approval's time and name.
    if (Boolean(comment.approved) === parsed.approved) return json(200, { ok: true, comment: await reviewerView(comment, who) });
    const own = owns(who, comment);
    const saved = await storage.setApproved(comment.id, parsed.approved ? {
      at: Date.now(),
      by: parsed.name ?? (own ? cleanName(comment.author.name) : null),
      ref: await publicRef(own ? comment.author.sessionId : who.sessions[0]),
    } : null);
    if (!saved) return json(404, { error: 'No such comment' });
    log(`[grabby] ${parsed.approved ? 'approved' : 'approval withdrawn'} on ${forLog(saved.page.route)}`);
    return json(200, { ok: true, comment: await reviewerView(saved, who) });
  }

  /** A team reply goes to the reviewer; a reviewer's goes to the owner. */
  async function announceReply(peer: Peer, c: StoredComment, reply: GrabbyReply): Promise<void> {
    if (reply.author.role === 'team') {
      if (deps.email && c.author.email) await deps.email.send(teamReplyEmail(c.author.email, c, reply, pageLink(c, true)));
      return;
    }
    const base = await alertBase(peer);
    await sendReplyAlerts(await alertTargets(), c, reply, base ? `${base}/inbox` : null, log, alertEmail);
  }

  function listFilter(url: URL): ListFilter {
    const raw = url.searchParams.get('status');
    const status: ListFilter['status'] = raw === 'resolved' || raw === 'all' ? raw : 'open';
    return {
      status,
      author: url.searchParams.get('author') ?? undefined,
      route: url.searchParams.get('route') ?? undefined,
      since: Number(url.searchParams.get('since')) || undefined,
      projectId: url.searchParams.get('project') ?? undefined,
      limit: Math.min(1000, Number(url.searchParams.get('limit')) || 500),
    };
  }

  const readRoute = (fn: (ctx: RouteContext, role: ReadRole) => Promise<Response> | Response): Route => async (ctx) => {
    if (!readLimit.allow(ctx.peer.ip)) return json(429, { error: 'Too many requests' });
    const role = await authorizeRead(ctx);
    if (!role) return json(401, { error: 'Admin token required' });
    return fn(ctx, role);
  };

  /** Setup and settings: the admin token, or this machine on a local collector. Never the inbox token. */
  const adminRoute = (fn: (ctx: RouteContext) => Promise<Response> | Response): Route => readRoute((ctx, role) => (
    role === 'inbox' ? json(403, { error: 'The inbox link can\'t change settings' }) : fn(ctx)
  ));

  const routes: Array<{ method: string; pattern: RegExp; keys: string[]; handler: Route }> = [];
  function route(method: string, path: string, handler: Route): void {
    const keys: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return '([A-Za-z0-9_-]{1,64})'; })}$`);
    routes.push({ method, pattern, keys, handler });
  }

  route('GET', '/health', () => json(200, { ok: true, version: SERVER_VERSION, public: config.public }));
  route('POST', '/v1/comments', postComment);
  route('POST', '/grab', postComment);
  route('PUT', '/v1/comments/:id/screenshot', putScreenshot);
  route('PUT', '/v1/comments/:id/attachments/:aid', putAttachment);
  route('GET', '/v1/attachments/:aid', getAttachment);
  route('GET', '/v1/threads', getThreads);
  route('POST', '/v1/comments/:id/replies', postReply);
  route('POST', '/v1/comments/:id/approval', postApproval);

  route('GET', '/v1/comments', readRoute(async (ctx) => (
    json(200, { comments: (await storage.list(listFilter(ctx.url))).map(publicView) })
  )));
  route('GET', '/v1/comments/:id', readRoute(async (ctx) => {
    const c = await storage.get(ctx.params.id);
    return c ? json(200, { comment: publicView(c) }) : json(404, { error: 'No such comment' });
  }));
  route('PATCH', '/v1/comments/:id', readRoute(async (ctx) => {
    const read = await readJson(ctx.req, 4096);
    const status = read.ok ? (read.body as { status?: unknown } | null)?.status : undefined;
    if (status !== 'open' && status !== 'resolved') return json(400, { error: 'status must be "open" or "resolved"' });
    const n = await storage.setStatus([ctx.params.id], status);
    return n ? json(200, { ok: true }) : json(404, { error: 'No such comment' });
  }));
  route('DELETE', '/v1/comments/:id', async (ctx) => {
    // A reviewer deleting their own comment sends the project key and their
    // session; anything else is the team (admin/inbox token, or local).
    if (ctx.req.headers.get('x-grabby-session') !== null) return deleteOwnComment(ctx);
    return readRoute(async () => {
      const n = await storage.remove([ctx.params.id]);
      return n ? json(200, { ok: true }) : json(404, { error: 'No such comment' });
    })(ctx);
  });
  route('POST', '/v1/comments/bulk', readRoute(async (ctx) => {
    const read = await readJson(ctx.req, MAX_JSON_BYTES);
    if (!read.ok) return json(read.status, { error: read.error });
    const body = (read.body ?? {}) as { ids?: unknown; action?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 1000) : [];
    if (body.action === 'resolve' || body.action === 'reopen') {
      return json(200, { ok: true, changed: await storage.setStatus(ids, body.action === 'resolve' ? 'resolved' : 'open') });
    }
    if (body.action === 'delete') return json(200, { ok: true, changed: await storage.remove(ids) });
    return json(400, { error: 'action must be resolve, reopen or delete' });
  }));
  route('GET', '/v1/screenshots/:id', readRoute(async (ctx) => {
    const data = await storage.getScreenshot(ctx.params.id);
    return data ? imageResponse(data) : json(404, { error: 'No screenshot' });
  }));
  route('GET', '/v1/export', readRoute(async (ctx) => {
    const level = (['compact', 'standard', 'detailed'] as const).find((l) => l === ctx.url.searchParams.get('level')) ?? 'standard';
    const list = await storage.list(listFilter(ctx.url));
    const out = formatExport(list, level as DetailLevel, { showIds: ctx.url.searchParams.get('ids') === '1' });
    return text(200, out || '# UI feedback · 0 comments', { 'Content-Type': 'text/markdown; charset=utf-8' });
  }));

  route('GET', '/v1/meta', readRoute(async (_ctx, role) => {
    const targets = await alertTargets();
    return json(200, {
      version: SERVER_VERSION,
      public: config.public,
      role,
      projects: config.projects.map((p) => ({ id: p.id, name: p.name, publicKey: p.publicKey, allowedOrigins: p.allowedOrigins })),
      alerts: { slack: Boolean(targets.slack), webhook: Boolean(targets.webhook), email: Boolean(deps.email && targets.email) },
    });
  }));

  /** A new private inbox link; the previous one stops working. */
  route('POST', '/v1/admin/inbox-token', adminRoute(async (ctx) => {
    const token = randomToken('ik', 24);
    await storage.setSetting('inbox.tokenHash', await sha256Hex(token));
    // An admin just reached us at this address; remember it for alert links.
    if (config.public && !deps.publicUrl && !ctx.peer.origin && HOST_SHAPE.test(ctx.peer.host)) {
      await storage.setSetting(PUBLIC_URL_SETTING, `https://${ctx.peer.host}`);
    }
    return json(200, { token, url: `${baseUrl(ctx.peer)}/inbox#k=${token}` });
  }));

  route('GET', '/v1/admin/alerts', adminRoute(async () => {
    const targets = await alertTargets();
    return json(200, {
      slack: targets.slack ?? null, webhook: targets.webhook ?? null, email: targets.email ?? null,
      // False until the collector has an email service: a saved address then does nothing yet.
      canEmail: Boolean(deps.email),
      fromEnv: { slack: Boolean(deps.alerts?.slack), webhook: Boolean(deps.alerts?.webhook), email: Boolean(deps.email?.owner) },
    });
  }));
  route('PUT', '/v1/admin/alerts', adminRoute(async (ctx) => {
    const read = await readJson(ctx.req, 4096);
    if (!read.ok) return json(read.status, { error: read.error });
    const body = (read.body ?? {}) as { slack?: unknown; webhook?: unknown; email?: unknown };
    if (body.slack !== undefined) {
      if (body.slack !== null && (typeof body.slack !== 'string' || !isSlackWebhook(body.slack))) {
        return json(400, { error: 'slack must be a https://hooks.slack.com/… incoming webhook URL, or null' });
      }
      await storage.setSetting('alerts.slack', body.slack);
    }
    if (body.webhook !== undefined) {
      if (body.webhook !== null && (typeof body.webhook !== 'string' || !isHttpsUrl(body.webhook))) {
        return json(400, { error: 'webhook must be an https:// URL, or null' });
      }
      await storage.setSetting('alerts.webhook', body.webhook);
    }
    if (body.email !== undefined) {
      const email = body.email === null ? null : parseEmail(body.email);
      if (email === undefined) return json(400, { error: 'email must be one email address, or null' });
      await storage.setSetting('alerts.email', email);
    }
    return json(200, { ok: true });
  }));
  route('POST', '/v1/admin/alerts/test', adminRoute(async (ctx) => {
    const now = Date.now();
    const sample = {
      id: 'cmt_test_alert', createdAt: now, updatedAt: now, receivedAt: now, status: 'open', screenshot: null, projectId: 'test', origin: null,
      comment: 'This is a test alert from Grabby. New feedback will look like this.',
      author: { name: 'Grabby', anonymous: false, sessionId: 'test' },
      page: { route: '/', title: '', viewport: [0, 0] },
      target: { kind: 'action', tag: 'button', component: null, source: null, stack: [], selector: '', preview: '', facts: {}, extra: {} },
      framework: 'HTML',
    } as StoredComment;
    const base = await alertBase(ctx.peer);
    const sent = await sendAlerts(await alertTargets(), [sample], base ? `${base}/inbox` : null, log, alertEmail);
    return sent ? json(200, { ok: true }) : json(400, { error: 'No alert target is set, or it did not accept the message' });
  }));

  if (deps.inbox) {
    const inbox = deps.inbox;
    const INBOX_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    const page = (body: string, type: string, cache: string) => () => new Response(body, {
      status: 200,
      headers: { 'Content-Type': type, 'Cache-Control': cache, 'Content-Security-Policy': INBOX_CSP, 'X-Robots-Tag': 'noindex, nofollow' },
    });
    const immutable = 'public, max-age=31536000, immutable';
    const html = inbox.html.replace(/__HASH__/g, inbox.hash);
    route('GET', '/inbox', page(html, 'text/html; charset=utf-8', 'no-store'));
    route('GET', '/', () => new Response(null, { status: 302, headers: { Location: '/inbox' } }));
    routes.push(
      { method: 'GET', pattern: new RegExp(`^/inbox/app\\.${inbox.hash}\\.js$`), keys: [], handler: page(inbox.js, 'text/javascript; charset=utf-8', immutable) },
      { method: 'GET', pattern: new RegExp(`^/inbox/app\\.${inbox.hash}\\.css$`), keys: [], handler: page(inbox.css, 'text/css; charset=utf-8', immutable) },
    );
  }

  async function dispatch(req: Request, peer: Peer, origin: string | null): Promise<Response> {
    // A local server only answers to local host names. This is what stops
    // DNS rebinding: evil.example re-pointed at 127.0.0.1 still sends
    // "Host: evil.example".
    if (!config.public && !LOOPBACK_HOST.test(peer.host)) return json(421, { error: 'Unexpected Host header' });
    if (req.method === 'OPTIONS') return new Response(null, { status: corsAllowed(origin) ? 204 : 403 });

    let url: URL;
    try { url = new URL(req.url); } catch { return json(400, { error: 'Bad URL' }); }

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.pattern.exec(url.pathname);
      if (!m) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => { params[k] = m[i + 1]; });
      try {
        return await r.handler({ req, url, params, origin, peer });
      } catch (err) {
        log(`[grabby] request failed: ${forLog((err as Error).message)}`);
        return json(500, { error: 'Internal server error' });
      }
    }
    return json(404, { error: 'Not found' });
  }

  return async (req, peer) => {
    const originHeader = req.headers.get('origin');
    const origin = originHeader && originHeader !== 'null' ? originHeader : null;
    const res = await dispatch(req, peer, origin);
    for (const [k, v] of Object.entries(API_HEADERS)) if (!res.headers.has(k)) res.headers.set(k, v);
    if (corsAllowed(origin)) {
      res.headers.set('Access-Control-Allow-Origin', origin!);
      res.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Grabby-Key, X-Grabby-Session');
      res.headers.set('Access-Control-Max-Age', '600');
    }
    return res;
  };
}
