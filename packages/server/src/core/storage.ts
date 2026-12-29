import type { GrabbyReply } from '@githumbi/grabby/export';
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

  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string | null): Promise<void>;
  /** Sets `key` to `next` only if it currently equals `expected` (null = unset). */
  claimSetting(key: string, expected: string | null, next: string): Promise<boolean>;
}

/** The session and project that wrote a comment are the only ones that may change it. */
export function mayUpdate(existing: StoredComment, incoming: StoredComment): boolean {
  return existing.author.sessionId === incoming.author.sessionId && existing.projectId === incoming.projectId;
}
