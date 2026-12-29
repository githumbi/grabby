import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHandler, type HandlerDeps, type Peer } from '../handler';
import { sendReplyAlerts } from '../alerts';
import { resendSender, type EmailMessage } from '../email';
import { MemoryStorage } from '../memory-storage';
import { publicRef, sha256Hex } from '../crypto';
import type { CollectorConfig } from '../config';
import { PK, PNG, SITE, SK, WEBP, incoming, stored } from './fixtures';

const REMOTE: Peer = { ip: '203.0.113.9', loopback: false, host: 'collector.example', origin: 'https://collector.example' };
const LOCAL: Peer = { ip: '127.0.0.1', loopback: true, host: 'localhost:3456' };
const MINE = 'sess_aaaaaaaaaaaa';
const OTHER = 'sess_bbbbbbbbbbbb';
const IK = 'ik_inboxinboxinboxinbox';

const team = { authorization: `Bearer ${SK}` };
const reviewer = (sessions = MINE) => ({ origin: SITE, 'x-grabby-key': PK, 'x-grabby-session': sessions });
const by = (sessionId: string, extra: Record<string, unknown> = {}) => ({ author: { name: 'Jane', anonymous: false, sessionId, ...extra } });

type Reply = { id: string; text: string; name?: string };
interface Body { role: string; shared?: boolean; me?: string[]; comments: Array<Record<string, unknown>>; comment: { status: string; replies: Array<{ id: string; text: string; author: unknown }> } }

let storage: MemoryStorage;
let sent: EmailMessage[];
let work: Promise<unknown>[];

function setup(over: Partial<CollectorConfig> = {}, deps: Partial<HandlerDeps> = {}, peer = REMOTE) {
  const handle = createHandler({
    public: true, adminToken: SK, projects: [{ id: 'shop', name: 'Shop', publicKey: PK, allowedOrigins: [SITE] }], ...over,
  }, {
    storage, log: () => {}, alertDelayMs: 0, waitUntil: (p) => { work.push(p); },
    email: { send: async (m) => { sent.push(m); return true; }, owner: 'owner@example.com' }, ...deps,
  });
  const call = async (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => {
    const res = await handle(new Request(`https://collector.example${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), peer);
    while (work.length) await Promise.all(work.splice(0));
    return { status: res.status, headers: res.headers, body: await res.json() as Body };
  };
  /** Uploads or reads raw bytes. */
  const image = (method: string, path: string, headers: Record<string, string>, body?: string | Uint8Array) =>
    handle(new Request(`https://collector.example${path}`, { method, headers, body }), peer);
  return {
    call, image,
    threads: (headers?: Record<string, string>) => call('GET', '/v1/threads', headers),
    reply: (id: string, headers: Record<string, string>, reply: Partial<Reply> = {}) =>
      call('POST', `/v1/comments/${id}/replies`, headers, { reply: { id: 'rep_00000001', text: 'Which one?', ...reply } }),
  };
}

beforeEach(() => { storage = new MemoryStorage(); sent = []; work = []; });

describe('GET /v1/threads', () => {
  it('gives the team everything, and a reviewer only their own sessions, whatever the status', async () => {
    const { threads } = setup();
    const [a, b, c] = [stored(by(MINE)), stored(by(OTHER)), stored({ ...by(MINE), projectId: 'elsewhere' })];
    for (const x of [a, b, c]) await storage.upsert({ ...x, screenshotFile: 'x.webp' });
    await storage.setStatus([a.id], 'resolved');
    await storage.setSetting('inbox.tokenHash', await sha256Hex(IK));

    const ids = (r: { body: Body }) => r.body.comments.map((x) => x.id);
    const all = await threads(team);
    expect(all.body.role).toBe('team');
    expect(ids(all)).toEqual([a.id, b.id, c.id]);
    expect(all.body.comments[0].screenshotFile).toBeUndefined();
    expect(ids(await threads({ ...reviewer(), authorization: `Bearer ${IK}` }))).toEqual([a.id, b.id]);
    expect((await threads({ ...team, 'x-grabby-key': 'pk_unknown' })).status).toBe(401);

    const own = await threads(reviewer());
    expect(own.body.role).toBe('reviewer');
    expect(ids(own)).toEqual([a.id]);
    expect(own.headers.get('cache-control')).toBe('no-store');
    for (const key of ['origin', 'projectId', 'screenshotFile']) expect(own.body.comments[0]).not.toHaveProperty(key);
    expect(ids(await threads(reviewer(`${MINE},${OTHER}`)))).toEqual([a.id, b.id]);
  });

  it('refuses anyone else', async () => {
    const { threads } = setup();
    expect((await threads()).status).toBe(401);
    expect((await threads({ origin: SITE, 'x-grabby-key': PK })).status).toBe(401);
    expect((await threads({ authorization: 'Bearer nope' })).status).toBe(401);
    expect((await threads({ origin: SITE, 'x-grabby-session': MINE })).status).toBe(401);
    expect((await threads({ ...reviewer(), origin: 'https://evil.example' })).status).toBe(403);
    expect((await threads(reviewer('short'))).status).toBe(401);
    expect((await threads(reviewer(Array(6).fill(MINE).join()))).status).toBe(401);
  });

  it('on a local collector is the team without a session, and a reviewer with one', async () => {
    const { threads } = setup({ public: false, adminToken: '' }, {}, LOCAL);
    await storage.upsert(stored({ ...by(MINE), projectId: 'local' }));
    await storage.upsert(stored({ ...by(OTHER), projectId: 'local' }));
    const page = { origin: 'http://localhost:5173' };
    expect((await threads(page)).body).toMatchObject({ role: 'team', comments: [{}, {}] });
    const own = await threads({ ...page, 'x-grabby-session': MINE });
    expect(own.body.role).toBe('reviewer');
    expect(own.body.comments).toHaveLength(1);
    expect((await threads({ origin: 'https://evil.example' })).status).toBe(401);
  });
});

describe('POST /v1/comments/:id/replies', () => {
  it('emails the reviewer a link to their comment when the team replies', async () => {
    const { reply } = setup();
    const c = stored({ ...by(MINE, { email: 'jane@example.com' }), page: { route: '/pricing?tab=a', title: '', viewport: [1, 1] } });
    await storage.upsert(c);
    const res = await reply(c.id, team, { text: '<img src=x>', name: 'Acme\nBcc: x' });
    expect(res.status).toBe(201);
    expect(res.body.comment.replies).toMatchObject([{ id: 'rep_00000001', text: '<img src=x>', author: { role: 'team' } }]);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('jane@example.com');
    expect(sent[0].subject).toBe('Acme Bcc: x replied to your comment on shop.example');
    expect(sent[0].text).toContain(`${SITE}/pricing?tab=a&grabby=${PK}#grabby-c=${c.id}&grabby-s=${MINE}`);
    expect(sent[0].html).toContain('&lt;img src=x&gt;');
    expect(sent[0].html).not.toContain('<img');
  });

  it('never links to a site outside the project, or a route that leads off it', async () => {
    const { reply } = setup();
    const page = (route: string) => ({ route, title: '', viewport: [1, 1] as [number, number] });
    const email = by(MINE, { email: 'jane@example.com' });
    for (const over of [{ origin: 'https://evil.example' }, { origin: 'http://localhost:3000' }, { origin: null }, { page: page('@evil.example/') }, { page: page('.evil.example/') }]) {
      const c = stored({ ...email, ...over });
      await storage.upsert(c);
      await reply(c.id, team);
      expect(sent.pop()?.text).not.toContain('http');
    }
    const c = stored({ ...email, page: page('//evil.example/') });
    await storage.upsert(c);
    await reply(c.id, team);
    expect(sent.pop()?.text).toContain(`${SITE}//evil.example/?grabby=`);
  });

  it('lets a reviewer answer only their own comment, reopening it and telling the owner', async () => {
    const { reply } = setup();
    const c = stored(by(MINE, { email: 'jane@example.com' }));
    const elsewhere = stored({ ...by(MINE), projectId: 'elsewhere' });
    await storage.upsert(c);
    await storage.upsert(elsewhere);
    await storage.setStatus([c.id], 'resolved');

    const blocked = await reply(c.id, reviewer(OTHER));
    const missing = await reply('cmt_missing_000', reviewer(OTHER));
    expect([blocked.status, blocked.body]).toEqual([404, missing.body]);
    expect((await reply(elsewhere.id, reviewer())).status).toBe(404);
    expect((await reply(c.id, {})).status).toBe(401);
    expect((await storage.get(c.id))?.replies).toBeUndefined();
    expect(sent).toHaveLength(0);

    const ok = await reply(c.id, reviewer(`${OTHER},${MINE}`), { text: 'The blue one', name: 'Someone else' });
    expect(ok.status).toBe(201);
    expect(ok.body.comment).toMatchObject({ status: 'open', replies: [{ text: 'The blue one', author: { name: 'Jane', role: 'reviewer' } }] });
    expect(ok.body.comment).not.toHaveProperty('projectId');
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com']);
    expect(sent[0].subject).toBe('Reviewer Jane replied on /pricing');
    expect(sent[0].text).toContain(`${SITE}/pricing?grabby=${PK}#grabby-c=${c.id}\n`);
    expect(sent[0].text).toContain(`https://collector.example/inbox#c=${c.id}`);
    expect(sent[0].text).not.toContain(MINE);
  });

  it('adds a retried reply once, without a second email or reopening', async () => {
    const { reply } = setup();
    const c = stored(by(MINE));
    await storage.upsert(c);
    expect((await reply(c.id, reviewer())).status).toBe(201);
    await storage.setStatus([c.id], 'resolved');
    const again = await reply(c.id, reviewer());
    expect(again.status).toBe(200);
    expect(again.body.comment).toMatchObject({ status: 'resolved', replies: [{ id: 'rep_00000001' }] });
    expect(sent).toHaveLength(1);
  });

  it('validates the reply and stops at 100', async () => {
    const { reply } = setup();
    const c = stored({ ...by(MINE), replies: Array.from({ length: 100 }, (_, i) => ({ id: `rep_full_${i}`, createdAt: 1, text: 'x', author: { name: null, role: 'team' as const } })) });
    await storage.upsert(c);
    expect((await reply(c.id, team, { text: ' ' })).status).toBe(400);
    expect((await reply(c.id, team, { id: 'x' })).status).toBe(400);
    expect((await reply(c.id, team)).status).toBe(409);
  });
});

describe('shared comments', () => {
  const shared = { sharedThreads: true };
  const NAMED = { name: 'Sam', anonymous: false };

  it('says who is asking, and that comments are not shared, by default', async () => {
    const { threads } = setup();
    await storage.upsert(stored(by(OTHER)));
    const res = await threads(reviewer(`${MINE},sess_cccccccccccc`));
    expect(res.body).toMatchObject({ role: 'reviewer', shared: false, comments: [] });
    expect(res.body.me).toEqual([`pub_${(await sha256Hex(MINE)).slice(0, 16)}`, await publicRef('sess_cccccccccccc')]);
  });

  it('shows the whole project without any other browser\'s key, email or account', async () => {
    const { threads, call } = setup(shared);
    const mine = stored(by(MINE, { email: 'jane@example.com' }));
    const theirs = stored(by(OTHER, { email: 'sam@example.com', userId: 'user-7' }));
    for (const c of [mine, theirs, stored({ ...by(OTHER), projectId: 'elsewhere' })]) await storage.upsert(c);
    const res = await threads(reviewer());
    expect(res.body).toMatchObject({ role: 'reviewer', shared: true, me: [await publicRef(MINE)] });
    expect(res.body.comments.map((c) => c.id)).toEqual([mine.id, theirs.id]);
    expect(res.body.comments[0].author).toEqual(mine.author);
    expect(res.body.comments[1].author).toEqual({ name: 'Jane', anonymous: false, sessionId: await publicRef(OTHER) });
    for (const secret of [OTHER, 'sam@example.com', 'user-7']) expect(JSON.stringify(res.body)).not.toContain(secret);
    const replied = await call('POST', `/v1/comments/${theirs.id}/replies`, reviewer(), { reply: { id: 'rep_00000001', text: 'Same here' } });
    const approved = await call('POST', `/v1/comments/${theirs.id}/approval`, reviewer(), { approved: true });
    for (const r of [replied, approved]) expect(JSON.stringify(r.body)).not.toContain(OTHER);
    expect((await threads(team)).body.comments[1].author).toEqual(theirs.author);
  });

  it('does not let the public ref edit, delete or attach to someone else\'s comment', async () => {
    const { call } = setup(shared);
    const c = incoming({ author: { ...NAMED, sessionId: OTHER } });
    const page = { origin: SITE, 'x-grabby-key': PK };
    expect((await call('POST', '/v1/comments', page, { comment: c })).status).toBe(201);
    const before = await storage.get(c.id);
    for (const session of [await publicRef(OTHER), MINE]) {
      expect((await call('DELETE', `/v1/comments/${c.id}`, reviewer(session))).status).toBe(404);
      expect((await call('POST', '/v1/comments', page, { comment: { ...c, comment: 'changed', author: { ...NAMED, sessionId: session } } })).status).toBe(409);
      expect((await call('PUT', `/v1/comments/${c.id}/screenshot`, reviewer(session), WEBP)).status).toBe(404);
      expect((await call('PATCH', `/v1/comments/${c.id}`, reviewer(session), { status: 'resolved' })).status).toBe(401);
    }
    expect(await storage.get(c.id)).toEqual(before);
  });

  it('does not credit an unnamed reply to another anonymous reviewer in alerts', async () => {
    const posts: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => { posts.push(String(init.body)); return new Response('ok'); });
    try {
      const alerts = { slack: 'https://hooks.slack.com/services/x', webhook: 'https://hooks.example/x' };
      const c = stored(by(OTHER, { name: null, anonymous: true }));
      const log = () => {};
      const mail = { send: async (m: EmailMessage) => { sent.push(m); return true; }, link: () => null };
      const answer = async (session: string) => {
        posts.length = 0;
        const ref = await publicRef(session);
        await sendReplyAlerts({ ...alerts, email: 'owner@example.com' }, c, { id: 'rep_00000001', createdAt: 1, text: 'hi', author: { name: null, role: 'reviewer', ref } }, null, log, mail);
        return { ref, slack: posts[0], webhook: JSON.parse(posts[1]).reply, mail: sent.at(-1)! };
      };
      const author = `Anonymous ${OTHER.slice(0, 4)}`;

      const other = await answer(MINE);
      const label = `Anonymous ${other.ref.slice(4, 8)}`;
      expect(other.webhook).toMatchObject({ role: 'reviewer', author: label });
      expect(other.slack).toContain(`*Reviewer ${label} replied*`);
      expect(other.mail.subject).toBe(`Reviewer ${label} replied on /pricing`);
      expect(other.mail.text).toContain(`${author}'s comment`);

      const own = await answer(OTHER);
      expect(own.webhook).toMatchObject({ author });
      expect(own.mail.text).toContain('Their comment');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lets a reviewer answer anyone in the project under their own name, reopening the comment', async () => {
    const { reply } = setup(shared);
    const theirs = stored(by(OTHER));
    const mine = stored(by(MINE));
    const elsewhere = stored({ ...by(OTHER), projectId: 'elsewhere' });
    for (const c of [theirs, mine, elsewhere]) await storage.upsert(c);
    await storage.setStatus([theirs.id], 'resolved');
    const ref = await publicRef(MINE);

    const res = await reply(theirs.id, reviewer(), { name: ` ${'S'.repeat(90)}` });
    expect(res.body.comment).toMatchObject({ status: 'open', replies: [{ author: { name: 'S'.repeat(79), role: 'reviewer', ref } }] });
    await reply(theirs.id, reviewer(), { id: 'rep_00000002', name: 'Sam' });
    expect(sent.at(-1)?.subject).toBe('Reviewer Sam replied on /pricing');
    // On their own comment the name stays, and the ref is the session that wrote it.
    const own = await reply(mine.id, reviewer(`${OTHER},${MINE}`), { name: 'Someone else' });
    expect(own.body.comment.replies[0].author).toEqual({ name: 'Jane', role: 'reviewer', ref });
    expect((await reply(elsewhere.id, reviewer())).status).toBe(404);
    expect((await reply(mine.id, team, { id: 'rep_00000003' })).body.comment.replies[1].author).not.toHaveProperty('ref');
  });
});

describe('POST /v1/comments/:id/approval', () => {
  const approve = (call: ReturnType<typeof setup>['call'], id: string, headers: Record<string, string>, body: unknown = { approved: true }) =>
    call('POST', `/v1/comments/${id}/approval`, headers, body);

  it('marks and unmarks a reviewer\'s own comment, leaving the status to the team', async () => {
    const { call, reply } = setup();
    const c = stored(by(MINE));
    await storage.upsert(c);
    const first = await approve(call, c.id, reviewer());
    expect(first.status).toBe(200);
    expect(first.body.comment).toMatchObject({ status: 'open', approved: { at: expect.any(Number), by: 'Jane' } });
    expect(first.body.comment).not.toHaveProperty('projectId');
    // A retry changes nothing.
    expect((await approve(call, c.id, reviewer(), { approved: true, name: 'Sam' })).body).toEqual(first.body);

    await call('PATCH', `/v1/comments/${c.id}`, team, { status: 'resolved' });
    await call('PATCH', `/v1/comments/${c.id}`, team, { status: 'open' });
    await reply(c.id, reviewer());
    expect((await storage.get(c.id))?.approved).toMatchObject({ by: 'Jane' });

    const off = await approve(call, c.id, reviewer(), { approved: false });
    expect(off.body.comment).not.toHaveProperty('approved');
    expect((await approve(call, c.id, reviewer(), { approved: false })).status).toBe(200);
  });

  it('reaches other comments only when they are shared, and never another project', async () => {
    const theirs = stored(by(OTHER));
    const elsewhere = stored({ ...by(OTHER), projectId: 'elsewhere' });
    await storage.upsert(theirs);
    await storage.upsert(elsewhere);
    const { call } = setup();
    expect((await approve(call, theirs.id, reviewer())).status).toBe(404);
    const open = setup({ sharedThreads: true });
    expect((await approve(open.call, elsewhere.id, reviewer())).status).toBe(404);
    expect((await approve(open.call, theirs.id, reviewer(), { approved: true, name: 'Sam' })).body.comment).toMatchObject({ approved: { by: 'Sam' } });
  });

  it('credits the author only with their own approval, and keeps the approver\'s ref', async () => {
    const { call } = setup({ sharedThreads: true });
    const theirs = stored(by(OTHER));
    const mine = stored(by(MINE));
    for (const c of [theirs, mine]) await storage.upsert(c);
    const ref = await publicRef(MINE);
    await approve(call, theirs.id, reviewer());
    expect((await storage.get(theirs.id))?.approved).toEqual({ at: expect.any(Number), by: null, ref });
    // Their own session counts wherever it is in the list.
    await approve(call, mine.id, reviewer(`sess_cccccccccccc,${MINE}`));
    expect((await storage.get(mine.id))?.approved).toEqual({ at: expect.any(Number), by: 'Jane', ref });
  });

  it('is for reviewers, with a valid body', async () => {
    const { call } = setup();
    const c = stored(by(MINE));
    await storage.upsert(c);
    expect((await approve(call, c.id, team)).status).toBe(403);
    expect((await approve(call, c.id, {})).status).toBe(401);
    expect((await approve(call, c.id, { ...reviewer(), origin: 'https://evil.example' })).status).toBe(403);
    for (const body of [{}, { approved: 'yes' }, { approved: true, name: 7 }]) expect((await approve(call, c.id, reviewer(), body)).status).toBe(400);
    expect(await storage.get(c.id)).not.toHaveProperty('approved');
  });
});

describe('attachments', () => {
  const shared = { sharedThreads: true };
  type Image = ReturnType<typeof setup>['image'];
  const put = async (image: Image, id: string, aid: string, headers: Record<string, string>, query = '', body: string | Uint8Array = PNG) =>
    (await image('PUT', `/v1/comments/${id}/attachments/${aid}?w=30&h=20${query}`, headers, body)).status;
  const get = (image: Image, aid: string, headers: Record<string, string>) => image('GET', `/v1/attachments/${aid}`, headers);

  it('is advertised, and takes images only from uploads, never from the JSON', async () => {
    const { threads, call, reply } = setup();
    expect((await threads(team)).body).toMatchObject({ attachments: true });
    expect((await threads(reviewer())).body).toMatchObject({ attachments: true });
    const attachments = [{ id: 'att_00000001', type: 'text/html', width: 1, height: 1 }];
    const c = incoming({ attachments });
    await call('POST', '/v1/comments', { origin: SITE, 'x-grabby-key': PK }, { comment: c });
    await reply(c.id, reviewer(), { attachments } as never);
    const saved = await storage.get(c.id);
    expect(saved).not.toHaveProperty('attachments');
    expect(saved?.replies?.[0]).not.toHaveProperty('attachments');
  });

  it('lets only the author attach to a comment, known by the bytes, three at most', async () => {
    const { image, threads } = setup(shared);
    const c = stored(by(MINE));
    const elsewhere = stored({ ...by(MINE), projectId: 'elsewhere' });
    for (const x of [c, elsewhere]) await storage.upsert(x);
    for (const who of [OTHER, await publicRef(MINE)]) expect(await put(image, c.id, 'att_00000001', reviewer(who))).toBe(404);
    expect(await put(image, elsewhere.id, 'att_00000001', reviewer())).toBe(404);
    expect(await put(image, 'cmt_missing_000', 'att_00000001', reviewer())).toBe(404);
    expect(await put(image, c.id, 'att_00000001', {})).toBe(401);
    expect(await put(image, c.id, 'att_00000001', { ...reviewer(), origin: 'https://evil.example' })).toBe(403);
    expect(await put(image, c.id, 'short', reviewer())).toBe(400);
    expect(await put(image, c.id, '..%2f..%2fx', reviewer())).toBe(404);
    expect(await put(image, c.id, 'att_00000001', reviewer(), '', '<svg onload=alert(1)>')).toBe(415);
    const huge = PNG.slice();
    huge.set([0x75, 0x30], 18); // 30,000 pixels wide in a few bytes
    expect(await put(image, c.id, 'att_00000001', reviewer(), '', huge)).toBe(415);
    expect((await image('PUT', `/v1/comments/${c.id}/screenshot`, reviewer(), huge)).status).toBe(415);
    expect(await put(image, c.id, 'att_00000001', reviewer(), '', new Uint8Array(2 * 1024 * 1024 + 1))).toBe(413);
    expect(await put(image, c.id, 'att_00000001', reviewer(), '&reply=')).toBe(404);
    expect(await storage.get(c.id)).not.toHaveProperty('attachments');

    expect(await put(image, c.id, 'att_00000001', reviewer(`${OTHER},${MINE}`))).toBe(200);
    expect(await put(image, c.id, 'att_00000002', reviewer())).toBe(200);
    expect(await put(image, c.id, 'att_00000003', reviewer())).toBe(200);
    expect(await put(image, c.id, 'att_00000004', reviewer())).toBe(409);
    expect(await put(image, c.id, 'att_00000001', reviewer(), '', WEBP)).toBe(200);
    expect((await threads(reviewer())).body.comments[0].attachments).toMatchObject([
      { id: 'att_00000001', type: 'image/webp', width: 30, height: 20 }, { id: 'att_00000002', type: 'image/png' }, { id: 'att_00000003' },
    ]);
  });

  it('lets only a reply\'s own author attach to it, and the team only to team replies', async () => {
    const { image, reply } = setup(shared);
    const c = stored(by(OTHER));
    await storage.upsert(c);
    await reply(c.id, reviewer(), { id: 'rep_mine_0001' });
    await reply(c.id, reviewer(OTHER), { id: 'rep_other_001' });
    await reply(c.id, team, { id: 'rep_team_0001' });
    expect(await put(image, c.id, 'att_theirs_01', reviewer(OTHER))).toBe(200);

    for (const id of ['rep_other_001', 'rep_team_0001', 'rep_missing_0']) expect(await put(image, c.id, 'att_mine_0001', reviewer(), `&reply=${id}`)).toBe(404);
    // The author of the reply under a public ref, which anyone in the project can see.
    expect(await put(image, c.id, 'att_mine_0001', reviewer(await publicRef(MINE)), '&reply=rep_mine_0001')).toBe(404);
    // Their own reply can't be used to replace someone else's image.
    expect(await put(image, c.id, 'att_theirs_01', reviewer(), '&reply=rep_mine_0001', WEBP)).toBe(404);
    expect((await get(image, 'att_theirs_01', team)).headers.get('content-type')).toBe('image/png');
    expect(await put(image, c.id, 'att_mine_0001', reviewer(), '&reply=rep_mine_0001')).toBe(200);

    expect(await put(image, c.id, 'att_team_0001', team)).toBe(400);
    expect(await put(image, c.id, 'att_team_0001', team, '&reply=rep_mine_0001')).toBe(404);
    expect(await put(image, c.id, 'att_team_0001', team, '&reply=rep_team_0001')).toBe(200);
    expect((await storage.get(c.id))?.replies?.map((r) => r.attachments?.map((a) => a.id))).toEqual([['att_mine_0001'], undefined, ['att_team_0001']]);

    // Once comments are no longer shared, the thread is out of reach again.
    const closed = setup();
    expect(await put(closed.image, c.id, 'att_mine_0002', reviewer(), '&reply=rep_mine_0001')).toBe(404);
    expect((await get(closed.image, 'att_mine_0001', reviewer())).status).toBe(404);
  });

  it('serves an image to the team and to reviewers who may see its comment', async () => {
    const { image, call } = setup();
    const c = stored(by(MINE));
    const elsewhere = stored({ ...by(OTHER), projectId: 'elsewhere' });
    for (const x of [c, elsewhere]) await storage.upsert(x);
    await put(image, c.id, 'att_00000001', reviewer());
    await storage.putAttachment(elsewhere.id, 'att_elsewhere', PNG, { type: 'image/png', ext: 'png', width: 1, height: 1 });
    for (const headers of [team, reviewer()]) {
      const res = await get(image, 'att_00000001', headers);
      expect(res.status).toBe(200);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
      expect(Object.fromEntries(res.headers)).toMatchObject({
        'content-type': 'image/png', 'cache-control': 'private, max-age=3600', 'content-disposition': 'inline',
        'x-content-type-options': 'nosniff', vary: expect.stringContaining('X-Grabby-Session'),
      });
    }
    const blocked = await get(image, 'att_00000001', reviewer(OTHER));
    const missing = await get(image, 'att_missing_0', reviewer(OTHER));
    expect([blocked.status, await blocked.json()]).toEqual([404, await missing.json()]);
    expect((await get(image, 'att_00000001', {})).status).toBe(401);
    const open = setup(shared);
    expect((await get(open.image, 'att_00000001', reviewer(OTHER))).status).toBe(200);
    expect((await get(open.image, 'att_elsewhere', reviewer(OTHER))).status).toBe(404);

    await call('DELETE', `/v1/comments/${c.id}`, reviewer());
    expect((await get(image, 'att_00000001', team)).status).toBe(404);
  });

  it('limits uploads per address', async () => {
    const { image } = setup();
    const c = stored(by(MINE));
    await storage.upsert(c);
    for (let i = 0; i < 20; i++) expect(await put(image, c.id, 'att_00000001', reviewer())).toBe(200);
    expect(await put(image, c.id, 'att_00000001', reviewer())).toBe(429);
  });
});

describe('owner alerts by email', () => {
  it('sends one email per burst, to the saved address when none is configured', async () => {
    const send = async (m: EmailMessage) => { sent.push(m); return true; };
    const { call } = setup({}, { email: { send } });
    expect((await call('PUT', '/v1/admin/alerts', team, { email: 'a@example.com, b@example.com' })).status).toBe(400);
    expect((await call('PUT', '/v1/admin/alerts', team, { email: 'owner@example.com' })).status).toBe(200);
    expect((await call('GET', '/v1/admin/alerts', team)).body).toMatchObject({ email: 'owner@example.com', canEmail: true });
    await call('POST', '/v1/comments', { origin: SITE, 'x-grabby-key': PK }, { comment: incoming({ comment: 'Fix <this>' }) });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'owner@example.com', subject: 'Jane commented on /pricing' });
    expect(sent[0].html).toContain('Fix &lt;this&gt;');
  });
});

describe('resendSender', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('posts the message with the key, and reports a refusal without throwing', async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    const logs: string[] = [];
    const send = resendSender('re_test', 'Acme <feedback@example.com>', (m) => { logs.push(m); });
    const msg = { to: 'jane@example.com', subject: 's', text: 't', html: 'h' };
    expect(await send(msg)).toBe(true);
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer re_test' });
    expect(JSON.parse(String(init.body))).toEqual({ ...msg, from: 'Acme <feedback@example.com>', to: ['jane@example.com'] });
    fetched.mockResolvedValueOnce(new Response('no', { status: 422 }));
    expect(await send(msg)).toBe(false);
    expect(logs.join()).not.toContain('jane@example.com');
  });
});
