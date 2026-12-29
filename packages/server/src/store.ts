import { mkdirSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { writeFile, rename, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { GrabbyReply } from '@githumbi/grabby/export';
import { applyFilter, computeStats, type Approval, type ListFilter, type StoredComment } from './core/types';
import { attachmentRecord, attachmentSlot, attachmentsOf, mayUpdate, type ScreenshotMeta } from './core/storage';

export type { ListFilter, StoredComment } from './core/types';

const MAX_COMMENTS = 10_000;
const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' };

/**
 * A JSON file, rewritten atomically (temp file + rename) on every change and
 * with writes serialised, so a crash can't leave a half-written file. It has
 * no native dependencies, so `npx` and any container image just work. At
 * feedback volumes (thousands of comments, not millions) that's plenty.
 */
export class CommentStore {
  readonly dataDir: string;
  readonly shotsDir: string;
  readonly attachmentsDir: string;
  private readonly file: string;
  private comments: StoredComment[] = [];
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.shotsDir = path.join(dataDir, 'screenshots');
    this.attachmentsDir = path.join(dataDir, 'attachments');
    this.file = path.join(dataDir, 'comments.json');
    mkdirSync(this.shotsDir, { recursive: true });
    mkdirSync(this.attachmentsDir, { recursive: true });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { comments?: StoredComment[] };
      this.comments = Array.isArray(parsed.comments) ? parsed.comments : [];
    } catch {
      // Keep the unreadable file for inspection rather than overwriting it.
      const backup = `${this.file}.corrupt-${Date.now()}`;
      try { renameSync(this.file, backup); } catch { /* ignore */ }
      this.comments = [];
    }
  }

  /** Re-reads the file; used by processes that share a data dir. */
  reload(): void {
    this.load();
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify({ version: 1, comments: this.comments });
    this.writing = this.writing.then(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600 });
      await rename(tmp, this.file);
    }).catch((err) => {
      console.error('[grabby] failed to save comments:', (err as Error).message);
    });
    return this.writing;
  }

  list(filter: ListFilter = {}): StoredComment[] {
    return applyFilter(this.comments, filter);
  }

  get(id: string): StoredComment | undefined {
    return this.comments.find((c) => c.id === id);
  }

  /**
   * Inserts or updates by id. The browser's outbox retries, so the same
   * comment can arrive twice; an update is only accepted from the session
   * that created it.
   */
  async upsert(comment: StoredComment): Promise<'created' | 'updated' | 'forbidden'> {
    const existing = this.get(comment.id);
    if (existing) {
      if (!mayUpdate(existing, comment)) return 'forbidden';
      Object.assign(existing, {
        comment: comment.comment,
        updatedAt: comment.updatedAt,
        author: comment.author,
        ...(comment.pin ? { pin: comment.pin } : {}),
      });
      await this.persist();
      return 'updated';
    }
    // Ids become screenshot file names, and on macOS and Windows "A.webp" is
    // "a.webp": an id differing only in case could overwrite someone's image.
    const name = comment.id.toLowerCase();
    if (this.comments.some((c) => c.id.toLowerCase() === name)) return 'forbidden';
    this.comments.push(comment);
    this.trim();
    await this.persist();
    return 'created';
  }

  private trim(): void {
    if (this.comments.length <= MAX_COMMENTS) return;
    // Drop the oldest resolved comments first, then the oldest open ones.
    const excess = this.comments.length - MAX_COMMENTS;
    const byAge = [...this.comments].sort((a, b) =>
      (a.status === b.status ? 0 : a.status === 'resolved' ? -1 : 1) || a.receivedAt - b.receivedAt);
    const drop = new Set(byAge.slice(0, excess).map((c) => c.id));
    for (const c of this.comments) if (drop.has(c.id)) void this.deleteImages(c);
    this.comments = this.comments.filter((c) => !drop.has(c.id));
  }

  /** Appends to a comment's thread; a reply id already there changes nothing. */
  async addReply(id: string, reply: GrabbyReply, opts: { reopen?: boolean } = {}): Promise<StoredComment | null> {
    const c = this.get(id);
    if (!c) return null;
    if (!c.replies?.some((r) => r.id === reply.id)) {
      c.replies = [...(c.replies ?? []), reply];
      c.updatedAt = Date.now();
      if (opts.reopen) c.status = 'open';
      await this.persist();
    }
    return c;
  }

  async setStatus(ids: string[], status: 'open' | 'resolved'): Promise<number> {
    const wanted = new Set(ids);
    let n = 0;
    for (const c of this.comments) {
      if (wanted.has(c.id) && c.status !== status) {
        c.status = status;
        c.updatedAt = Date.now();
        n++;
      }
    }
    if (n) await this.persist();
    return n;
  }

  /** Records or clears the reviewer's approval, leaving the status alone. */
  async setApproved(id: string, approved: Approval | null): Promise<StoredComment | null> {
    const c = this.get(id);
    if (!c) return null;
    if (approved) c.approved = approved;
    else delete c.approved;
    c.updatedAt = Date.now();
    await this.persist();
    return c;
  }

  async remove(ids: string[]): Promise<number> {
    const wanted = new Set(ids);
    const removed = this.comments.filter((c) => wanted.has(c.id));
    this.comments = this.comments.filter((c) => !wanted.has(c.id));
    for (const c of removed) await this.deleteImages(c);
    if (removed.length) await this.persist();
    return removed.length;
  }

  async saveScreenshot(id: string, data: Buffer, ext: string, width: number, height: number): Promise<StoredComment | null> {
    const comment = this.get(id);
    if (!comment) return null;
    const name = `${id}.${ext}`;
    if (comment.screenshotFile && comment.screenshotFile !== name) await this.deleteShot(comment.screenshotFile);
    await writeFile(path.join(this.shotsDir, name), data, { mode: 0o600 });
    comment.screenshotFile = name;
    comment.screenshot = { url: `/v1/screenshots/${id}`, width, height };
    await this.persist();
    return comment;
  }

  screenshotPath(comment: StoredComment): string | null {
    return comment.screenshotFile ? path.join(this.shotsDir, comment.screenshotFile) : null;
  }

  async readScreenshot(comment: StoredComment): Promise<Buffer | null> {
    const file = this.screenshotPath(comment);
    if (!file) return null;
    try { return await readFile(file); } catch { return null; }
  }

  /** Always `${id}.${ext}` from a checked id and a type we identified; basename guards anyway. */
  private attachmentPath(a: { id: string; type: string }): string {
    return path.join(this.attachmentsDir, path.basename(`${a.id}.${EXT[a.type] ?? 'bin'}`));
  }

  async saveAttachment(commentId: string, aid: string, data: Buffer, meta: ScreenshotMeta, replyId?: string): Promise<StoredComment | 'full' | null> {
    const c = this.get(commentId);
    const slot = c && attachmentSlot(c, aid, replyId);
    if (!c || !slot) return null;
    if (slot === 'full') return slot;
    const target = slot.reply < 0 ? c : c.replies![slot.reply];
    const next = attachmentRecord(aid, meta);
    if (slot.index < 0) {
      // Ids become file names, and on macOS and Windows "A.webp" is "a.webp":
      // an id that differs only in case would overwrite someone else's image.
      const name = aid.toLowerCase();
      if (this.comments.some((x) => attachmentsOf(x).some((a) => a.id.toLowerCase() === name))) return null;
      // Recorded before the first await, so uploads at the same moment can't pass the limit.
      (target.attachments ??= []).push(next);
    }
    const mine = () => target.attachments?.findIndex((a) => a.id === aid) ?? -1;
    try {
      await writeFile(this.attachmentPath(next), data, { mode: 0o600 });
    } catch (err) {
      if (slot.index < 0) target.attachments!.splice(mine(), 1);
      throw err;
    }
    if (this.get(commentId) !== c) {
      await this.deleteFile(this.attachmentPath(next)); // the comment was deleted meanwhile
      return null;
    }
    const old = this.attachmentPath(target.attachments![mine()]);
    target.attachments![mine()] = next;
    if (old !== this.attachmentPath(next)) await this.deleteFile(old);
    await this.persist();
    return c;
  }

  async readAttachment(aid: string): Promise<{ commentId: string; data: Buffer } | null> {
    for (const c of this.comments) {
      const a = attachmentsOf(c).find((x) => x.id === aid);
      if (!a) continue;
      try { return { commentId: c.id, data: await readFile(this.attachmentPath(a)) }; } catch { return null; }
    }
    return null;
  }

  private async deleteImages(c: StoredComment): Promise<void> {
    if (c.screenshotFile) await this.deleteShot(c.screenshotFile);
    for (const a of attachmentsOf(c)) await this.deleteFile(this.attachmentPath(a));
  }

  private async deleteFile(file: string): Promise<void> {
    try { await unlink(file); } catch { /* already gone */ }
  }

  private async deleteShot(name: string): Promise<void> {
    // Names are always `${id}.${ext}` built by us; basename guards anyway.
    await this.deleteFile(path.join(this.shotsDir, path.basename(name)));
  }

  stats(projectId?: string) {
    return computeStats(this.comments.filter((c) => !projectId || c.projectId === projectId));
  }
}
