import { describe, it, expect, beforeEach } from 'vitest';
import type { Storage } from '../storage';
import { PNG, WEBP, stored } from './fixtures';

/** Behaviour every storage backend must share. Run it with a fresh backend per test. */
export function storageContract(name: string, make: () => Promise<Storage> | Storage) {
  describe(`${name} storage`, () => {
    let s: Storage;
    beforeEach(async () => { s = await make(); });

    it('creates, then updates only from the same session and project', async () => {
      const c = stored();
      expect(await s.upsert(c)).toBe('created');
      expect(await s.upsert({ ...c, comment: 'edited', updatedAt: c.updatedAt + 1 })).toBe('updated');
      expect(await s.upsert({ ...c, author: { ...c.author, sessionId: 'sess_attacker0000' } })).toBe('forbidden');
      expect(await s.upsert({ ...c, projectId: 'other' })).toBe('forbidden');
      expect((await s.get(c.id))?.comment).toBe('edited');
    });

    it('lists by status, route, author and project, oldest first, limit keeping the newest', async () => {
      const a = stored({ createdAt: 1, page: { route: '/a', title: '', viewport: [1, 1] } });
      const b = stored({ createdAt: 2, author: { name: null, anonymous: true, sessionId: 'bbbb2222-x' } });
      const c = stored({ createdAt: 3, projectId: 'other' });
      for (const x of [c, a, b]) await s.upsert(x);
      await s.setStatus([c.id], 'resolved');
      expect((await s.list()).map((x) => x.id)).toEqual([a.id, b.id]);
      expect((await s.list({ status: 'all' })).map((x) => x.id)).toEqual([a.id, b.id, c.id]);
      expect((await s.list({ status: 'resolved' })).map((x) => x.id)).toEqual([c.id]);
      expect((await s.list({ route: '/a' })).map((x) => x.id)).toEqual([a.id]);
      expect((await s.list({ author: 'jane', status: 'all' })).map((x) => x.id)).toEqual([a.id, c.id]);
      expect((await s.list({ author: 'bbbb' })).map((x) => x.id)).toEqual([b.id]);
      expect((await s.list({ projectId: 'other', status: 'all' })).map((x) => x.id)).toEqual([c.id]);
      expect((await s.list({ status: 'all', limit: 2 })).map((x) => x.id)).toEqual([b.id, c.id]);
    });

    it('changes status and deletes, counting only real changes', async () => {
      const a = stored();
      const b = stored();
      await s.upsert(a);
      await s.upsert(b);
      expect(await s.setStatus([a.id, 'cmt_missing_000'], 'resolved')).toBe(1);
      expect(await s.setStatus([a.id], 'resolved')).toBe(0);
      expect(await s.remove([b.id, 'cmt_missing_000'])).toBe(1);
      expect(await s.get(b.id)).toBeUndefined();
      const stats = await s.stats();
      expect(stats).toMatchObject({ total: 1, open: 0, resolved: 1 });
    });

    it('lists by the sessions that wrote the comments', async () => {
      const by = (sessionId: string) => stored({ author: { name: 'Jane', anonymous: false, sessionId } });
      const [a, b, c] = [by('sess_one_00000'), by('sess_two_00000'), by('sess_three_000')];
      for (const x of [a, b, c]) await s.upsert(x);
      expect((await s.list({ sessionIds: ['sess_one_00000', 'sess_three_000'] })).map((x) => x.id)).toEqual([a.id, c.id]);
      expect(await s.list({ sessionIds: ['sess_one'] })).toHaveLength(0);
      expect(await s.list({ sessionIds: [] })).toHaveLength(0);
    });

    it('appends replies once per id, in order, reopening only when asked', async () => {
      const c = stored();
      const reply = (id: string, role: 'team' | 'reviewer') => ({ id, createdAt: 5, text: `It's "${id}"`, author: { name: null, role } });
      expect(await s.addReply(c.id, reply('rep_00000001', 'team'))).toBeNull();
      await s.upsert(c);
      await s.setStatus([c.id], 'resolved');
      const first = await s.addReply(c.id, reply('rep_00000001', 'team'));
      expect(first).toMatchObject({ status: 'resolved', replies: [reply('rep_00000001', 'team')] });
      expect(first!.updatedAt).toBeGreaterThan(c.createdAt);
      await s.addReply(c.id, reply('rep_00000001', 'team'), { reopen: true });
      expect(await s.get(c.id)).toMatchObject({ status: 'resolved', replies: [{ id: 'rep_00000001' }] });
      await Promise.all([
        s.addReply(c.id, reply('rep_00000002', 'reviewer'), { reopen: true }),
        s.addReply(c.id, reply('rep_00000003', 'team')),
      ]);
      const after = await s.get(c.id);
      expect(after?.replies?.map((r) => r.id)).toEqual(['rep_00000001', 'rep_00000002', 'rep_00000003']);
      expect(after?.status).toBe('open');
      expect((await s.list({ status: 'open' })).map((x) => x.id)).toEqual([c.id]);
    });

    it('keeps replies, status, screenshot and pin through an edit, and takes a new email or pin', async () => {
      const c = stored({ pin: { x: 0.25, y: 0.5 } });
      await s.upsert(c);
      await s.putScreenshot(c.id, PNG, { type: 'image/png', ext: 'png', width: 10, height: 5 });
      await s.addReply(c.id, { id: 'rep_00000001', createdAt: 5, text: 'Which one?', author: { name: null, role: 'team' } });
      await s.setStatus([c.id], 'resolved');
      const { pin: _pin, ...edit } = c;
      void _pin;
      await s.upsert({ ...edit, comment: 'edited', author: { ...c.author, email: 'jane@example.com' } });
      expect(await s.get(c.id)).toMatchObject({
        comment: 'edited', status: 'resolved', pin: { x: 0.25, y: 0.5 }, author: { email: 'jane@example.com' },
        replies: [{ id: 'rep_00000001' }], screenshot: { width: 10 },
      });
      await s.upsert({ ...c, pin: { x: 1, y: 0 } });
      expect((await s.get(c.id))?.pin).toEqual({ x: 1, y: 0 });
    });

    it('records and clears an approval without touching the status, and keeps it through edits, replies and status changes', async () => {
      const c = stored();
      expect(await s.setApproved(c.id, { at: 5, by: 'Jane' })).toBeNull();
      await s.upsert(c);
      await s.setStatus([c.id], 'resolved');
      expect(await s.setApproved(c.id, { at: 5, by: null })).toMatchObject({ status: 'resolved', approved: { at: 5, by: null } });
      await s.upsert({ ...c, comment: 'edited' });
      await s.addReply(c.id, { id: 'rep_00000001', createdAt: 5, text: 'One more thing', author: { name: null, role: 'reviewer', ref: 'pub_0123456789abcdef' } }, { reopen: true });
      await s.setStatus([c.id], 'resolved');
      await s.setStatus([c.id], 'open');
      expect(await s.get(c.id)).toMatchObject({ comment: 'edited', approved: { at: 5, by: null }, replies: [{ author: { ref: 'pub_0123456789abcdef' } }] });
      expect(await s.setApproved(c.id, null)).not.toHaveProperty('approved');
      expect(await s.get(c.id)).not.toHaveProperty('approved');
    });

    it('stores a screenshot on its comment, and drops it with the comment', async () => {
      const c = stored();
      expect(await s.putScreenshot(c.id, PNG, { type: 'image/png', ext: 'png', width: 10, height: 5 })).toBeNull();
      await s.upsert(c);
      const saved = await s.putScreenshot(c.id, PNG, { type: 'image/png', ext: 'png', width: 10, height: 5 });
      expect(saved?.screenshot).toEqual({ url: `/v1/screenshots/${c.id}`, width: 10, height: 5 });
      expect(Array.from((await s.getScreenshot(c.id)) ?? [])).toEqual(Array.from(PNG));
      await s.remove([c.id]);
      expect(await s.getScreenshot(c.id)).toBeNull();
    });

    describe('attachments', () => {
      const png = { type: 'image/png', ext: 'png', width: 10, height: 5 };
      const webp = { type: 'image/webp', ext: 'webp', width: 7, height: 8 };
      const reply = (id: string) => ({ id, createdAt: 5, text: 'See this', author: { name: null, role: 'reviewer' as const } });
      const bytes = async (aid: string) => Array.from((await s.getAttachment(aid))?.data ?? []);

      it('stores images on a comment and on a reply, keeps them through edits, and drops them with the comment', async () => {
        const [c, other] = [stored(), stored()];
        expect(await s.putAttachment(c.id, 'att_00000001', PNG, png)).toBeNull();
        expect(await s.getAttachment('att_00000001')).toBeNull();
        await s.upsert(c);
        await s.upsert(other);
        await s.addReply(c.id, reply('rep_00000001'));
        await s.addReply(c.id, reply('rep_00000002'));
        expect(await s.putAttachment(c.id, 'att_00000009', PNG, png, 'rep_missing_0')).toBeNull();
        expect(await s.putAttachment(c.id, 'att_00000001', PNG, png)).toMatchObject({ attachments: [{ id: 'att_00000001', type: 'image/png', width: 10, height: 5 }] });
        await s.putAttachment(c.id, 'att_00000002', WEBP, webp, 'rep_00000002');
        await s.putAttachment(other.id, 'att_00000003', PNG, png);
        await s.upsert({ ...c, comment: 'edited' });
        await s.addReply(c.id, reply('rep_00000003'));
        const after = await s.get(c.id);
        expect(after?.attachments).toEqual([{ id: 'att_00000001', type: 'image/png', width: 10, height: 5 }]);
        expect(after?.replies?.map((r) => r.attachments)).toEqual([undefined, [{ id: 'att_00000002', type: 'image/webp', width: 7, height: 8 }], undefined]);
        expect((await s.getAttachment('att_00000002'))?.commentId).toBe(c.id);
        expect(await bytes('att_00000002')).toEqual(Array.from(WEBP));

        await s.remove([c.id]);
        expect(await s.getAttachment('att_00000001')).toBeNull();
        expect(await s.getAttachment('att_00000002')).toBeNull();
        expect(await bytes('att_00000003')).toEqual(Array.from(PNG));
      });

      it('replaces an image in place, and holds three per target even when they arrive together', async () => {
        const c = stored();
        await s.upsert(c);
        await s.addReply(c.id, reply('rep_00000001'));
        const ids = [1, 2, 3, 4, 5].map((n) => `att_0000000${n}`);
        const results = await Promise.all(ids.map((aid) => s.putAttachment(c.id, aid, PNG, png)));
        expect(results.filter((r) => r === 'full')).toHaveLength(2);
        const kept = (await s.get(c.id))!.attachments!.map((a) => a.id);
        expect(kept).toHaveLength(3);
        for (const aid of ids) expect(Boolean(await s.getAttachment(aid))).toBe(kept.includes(aid));
        await s.putAttachment(c.id, kept[1], WEBP, webp);
        expect((await s.get(c.id))?.attachments).toMatchObject([{ id: kept[0] }, { id: kept[1], type: 'image/webp', width: 7 }, { id: kept[2] }]);
        expect(await bytes(kept[1])).toEqual(Array.from(WEBP));
        expect(await s.putAttachment(c.id, 'att_reply_001', PNG, png, 'rep_00000001')).toMatchObject({ replies: [{ attachments: [{ id: 'att_reply_001' }] }] });
      });

      it('records a retry that arrives with the first try once', async () => {
        const c = stored();
        await s.upsert(c);
        await Promise.all([1, 2].map(() => s.putAttachment(c.id, 'att_00000001', PNG, png)));
        expect((await s.get(c.id))?.attachments).toHaveLength(1);
      });

      it('refuses an id already used on another comment or another part of the thread', async () => {
        const [c, other] = [stored(), stored()];
        for (const x of [c, other]) await s.upsert(x);
        await s.addReply(c.id, reply('rep_00000001'));
        await s.putAttachment(c.id, 'att_00000001', PNG, png);
        await s.putAttachment(c.id, 'att_00000002', PNG, png, 'rep_00000001');
        expect(await s.putAttachment(other.id, 'att_00000001', WEBP, webp)).toBeNull();
        expect(await s.putAttachment(other.id, 'att_00000002', WEBP, webp)).toBeNull();
        expect(await s.putAttachment(c.id, 'att_00000001', WEBP, webp, 'rep_00000001')).toBeNull();
        expect(await s.putAttachment(c.id, 'att_00000002', WEBP, webp)).toBeNull();
        for (const aid of ['att_00000001', 'att_00000002']) expect(await bytes(aid)).toEqual(Array.from(PNG));
        expect(await s.get(other.id)).not.toHaveProperty('attachments');
      });
    });

    it('keeps settings, and claims one only when it holds the expected value', async () => {
      expect(await s.getSetting('k')).toBeNull();
      expect(await s.claimSetting('k', null, 'one')).toBe(true);
      expect(await s.claimSetting('k', null, 'two')).toBe(false);
      expect(await s.claimSetting('k', 'one', 'two')).toBe(true);
      expect(await s.getSetting('k')).toBe('two');
      await s.setSetting('k', null);
      expect(await s.getSetting('k')).toBeNull();
    });
  });
}
