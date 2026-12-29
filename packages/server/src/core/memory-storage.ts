import type { GrabbyReply } from '@githumbi/grabby/export';
import { applyFilter, computeStats, type Approval, type ListFilter, type StoredComment } from './types';
import { attachmentRecord, attachmentSlot, mayUpdate, type ScreenshotMeta, type Storage } from './storage';

/** In-memory storage for tests, and the reference for the other backends. */
export class MemoryStorage implements Storage {
  private comments = new Map<string, StoredComment>();
  private shots = new Map<string, Uint8Array>();
  private images = new Map<string, { commentId: string; data: Uint8Array }>();
  private settings = new Map<string, string>();

  async list(filter: ListFilter = {}) {
    return applyFilter([...this.comments.values()], filter).map((c) => structuredClone(c));
  }

  async get(id: string) {
    const c = this.comments.get(id);
    return c && structuredClone(c);
  }

  async upsert(comment: StoredComment) {
    const existing = this.comments.get(comment.id);
    if (existing) {
      if (!mayUpdate(existing, comment)) return 'forbidden' as const;
      Object.assign(existing, { comment: comment.comment, updatedAt: comment.updatedAt, author: comment.author, ...(comment.pin ? { pin: comment.pin } : {}) });
      return 'updated' as const;
    }
    this.comments.set(comment.id, structuredClone(comment));
    return 'created' as const;
  }

  async addReply(id: string, reply: GrabbyReply, opts: { reopen?: boolean } = {}) {
    const c = this.comments.get(id);
    if (!c) return null;
    if (!c.replies?.some((r) => r.id === reply.id)) {
      c.replies = [...(c.replies ?? []), structuredClone(reply)];
      c.updatedAt = Date.now();
      if (opts.reopen) c.status = 'open';
    }
    return structuredClone(c);
  }

  async setStatus(ids: string[], status: 'open' | 'resolved') {
    let n = 0;
    for (const id of ids) {
      const c = this.comments.get(id);
      if (c && c.status !== status) {
        c.status = status;
        c.updatedAt = Date.now();
        n++;
      }
    }
    return n;
  }

  async setApproved(id: string, approved: Approval | null) {
    const c = this.comments.get(id);
    if (!c) return null;
    if (approved) c.approved = { ...approved };
    else delete c.approved;
    c.updatedAt = Date.now();
    return structuredClone(c);
  }

  async remove(ids: string[]) {
    let n = 0;
    for (const id of ids) {
      if (this.comments.delete(id)) n++;
      this.shots.delete(id);
      for (const [aid, image] of this.images) if (image.commentId === id) this.images.delete(aid);
    }
    return n;
  }

  async stats(projectId?: string) {
    return computeStats([...this.comments.values()].filter((c) => !projectId || c.projectId === projectId));
  }

  async putScreenshot(id: string, data: Uint8Array, meta: ScreenshotMeta) {
    const c = this.comments.get(id);
    if (!c) return null;
    this.shots.set(id, data.slice());
    c.screenshot = { url: `/v1/screenshots/${id}`, width: meta.width, height: meta.height };
    return structuredClone(c);
  }

  async getScreenshot(id: string) {
    return this.shots.get(id) ?? null;
  }

  async putAttachment(commentId: string, aid: string, data: Uint8Array, meta: ScreenshotMeta, replyId?: string) {
    const c = this.comments.get(commentId);
    const slot = c && attachmentSlot(c, aid, replyId);
    if (!c || !slot || (this.images.get(aid)?.commentId ?? commentId) !== commentId) return null;
    if (slot === 'full') return slot;
    const target = slot.reply < 0 ? c : c.replies![slot.reply];
    const list = target.attachments ??= [];
    list[slot.index < 0 ? list.length : slot.index] = attachmentRecord(aid, meta);
    this.images.set(aid, { commentId, data: data.slice() });
    return structuredClone(c);
  }

  async getAttachment(aid: string) {
    return this.images.get(aid) ?? null;
  }

  async getSetting(key: string) {
    return this.settings.get(key) ?? null;
  }

  async setSetting(key: string, value: string | null) {
    if (value === null) this.settings.delete(key);
    else this.settings.set(key, value);
  }

  async claimSetting(key: string, expected: string | null, next: string) {
    if ((this.settings.get(key) ?? null) !== expected) return false;
    this.settings.set(key, next);
    return true;
  }
}
