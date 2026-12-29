import type { GrabbyAttachment, GrabbyReply } from '@githumbi/grabby/export';
import type { Approval, CommentStats, ListFilter, StoredComment } from './types';

export interface ScreenshotMeta {
  type: string;
  ext: string;
  width: number;
  height: number;
}

/**
 * Where a collector keeps comments, screenshots and a few settings. Every
 * method is async so the same handler works over a JSON file (Node) or a
 * database (Cloudflare D1).
 */
export interface Storage {
  list(filter?: ListFilter): Promise<StoredComment[]>;
  get(id: string): Promise<StoredComment | undefined>;
  /**
   * Inserts or updates by id. The browser's outbox retries, so the same
   * comment can arrive twice; an update is only accepted from the session
   * (and project) that created it. An update takes the new text, author and
   * pin (when one is sent), and keeps the status, approval, replies and
   * screenshot.
   */
  upsert(comment: StoredComment): Promise<'created' | 'updated' | 'forbidden'>;
  /**
   * Appends to the comment's thread, unless a reply with this id is already
   * there (browsers retry). `reopen` also sets the comment back to open.
   * Null when the comment is gone.
   */
  addReply(id: string, reply: GrabbyReply, opts?: { reopen?: boolean }): Promise<StoredComment | null>;
  setStatus(ids: string[], status: 'open' | 'resolved'): Promise<number>;
  /** Records or clears the reviewer's approval; the status stays as it is. Null when the comment is gone. */
  setApproved(id: string, approved: Approval | null): Promise<StoredComment | null>;
  remove(ids: string[]): Promise<number>;
  stats(projectId?: string): Promise<CommentStats>;

  /** Saves the image and records it on the comment; null when the comment is gone. */
  putScreenshot(id: string, data: Uint8Array, meta: ScreenshotMeta): Promise<StoredComment | null>;
  getScreenshot(id: string): Promise<Uint8Array | null>;

  /**
   * Saves an image and records it on the comment, or on one of its replies.
   * The same id on the same target replaces the image; 'full' when the target
   * already has MAX_ATTACHMENTS others. Null when the target is gone, or the
   * id is in use anywhere else.
   */
  putAttachment(commentId: string, aid: string, data: Uint8Array, meta: ScreenshotMeta, replyId?: string): Promise<StoredComment | 'full' | null>;
  /** An image and the comment it belongs to. Removed with its comment. */
  getAttachment(aid: string): Promise<{ commentId: string; data: Uint8Array } | null>;

  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string | null): Promise<void>;
  /** Sets `key` to `next` only if it currently equals `expected` (null = unset). */
  claimSetting(key: string, expected: string | null, next: string): Promise<boolean>;
}

/** Images one comment, or one reply, can hold. */
export const MAX_ATTACHMENTS = 3;

/** Every image on a comment, its own first, then its replies'. */
export function attachmentsOf(c: Pick<StoredComment, 'attachments' | 'replies'>): GrabbyAttachment[] {
  return [c, ...(c.replies ?? [])].flatMap((x) => x.attachments ?? []);
}

/**
 * Where an attachment goes: on the comment (`reply` -1) or its nth reply, in
 * place of the one at `index` (-1: a new one). An id already on another part of
 * the thread is refused, or one reviewer could replace another's image.
 */
export function attachmentSlot(c: StoredComment, aid: string, replyId?: string): { reply: number; index: number } | 'full' | null {
  const reply = replyId === undefined ? -1 : (c.replies ?? []).findIndex((r) => r.id === replyId);
  if (replyId !== undefined && reply < 0) return null;
  const list = (reply < 0 ? c : c.replies![reply]).attachments ?? [];
  const index = list.findIndex((a) => a.id === aid);
  if (index >= 0) return { reply, index };
  if (attachmentsOf(c).some((a) => a.id === aid)) return null;
  return list.length >= MAX_ATTACHMENTS ? 'full' : { reply, index };
}

/** What the collector records about an uploaded image. */
export const attachmentRecord = (aid: string, meta: ScreenshotMeta): GrabbyAttachment => (
  { id: aid, type: meta.type, width: meta.width, height: meta.height }
);

/** The session and project that wrote a comment are the only ones that may change it. */
export function mayUpdate(existing: StoredComment, incoming: StoredComment): boolean {
  return existing.author.sessionId === incoming.author.sessionId && existing.projectId === incoming.projectId;
}
