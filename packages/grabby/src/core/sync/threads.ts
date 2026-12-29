import type { GrabbyAttachment, GrabbyComment } from '../types';
import { allSessionIds, getTeamToken, setTeamToken } from '../identity/session';

export type ThreadRole = 'team' | 'reviewer';

export interface ThreadList {
  role: ThreadRole;
  comments: GrabbyComment[];
  /** A reviewer sees everyone's comments on this site. Missing on collectors that can't take an approval. */
  shared?: boolean;
  /** Public refs of this reviewer's sessions. */
  me?: string[];
  /** The collector takes images on comments and replies. */
  attachments?: boolean;
}

export interface ThreadsDeps {
  server: string;
  projectKey?: string;
  /** The saved team link stopped working (the owner made a new one). */
  onTeamRejected?(): void;
}

export interface Threads {
  /** Comments this browser may see, with their replies; null when the collector can't say. */
  load(): Promise<ThreadList | null>;
  /** Adds a reply; resolves with the updated comment, or null when it didn't go through. */
  reply(commentId: string, reply: { id: string; text: string; name?: string | null }): Promise<GrabbyComment | null>;
  /** Team only: mark a comment done, or open again. */
  setStatus(commentId: string, status: 'open' | 'resolved'): Promise<boolean>;
  /** Reviewer only: say a comment is done, or take that back; null when it didn't go through. */
  setApproved(commentId: string, approved: boolean, name: string | null): Promise<GrabbyComment | null>;
  /** Uploads an image to a reply, trying three times; false when it didn't go through. */
  putReplyImage(commentId: string, replyId: string, image: GrabbyAttachment, blob: Blob): Promise<boolean>;
  getImage(id: string): Promise<Blob | null>;
  isTeam(): boolean;
}

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

/**
 * Reads and writes comment threads on the collector. A reviewer is known by
 * the random session id their browser made on first use; the owner by the
 * team token saved from their team link.
 */
export function createThreads(deps: ThreadsDeps): Threads {
  const base = trimTrailingSlashes(deps.server);

  function headers(type?: string): Record<string, string> {
    const team = getTeamToken();
    return {
      ...(deps.projectKey ? { 'X-Grabby-Key': deps.projectKey } : {}),
      ...(team ? { Authorization: `Bearer ${team}` } : { 'X-Grabby-Session': allSessionIds().join(',') }),
      ...(type ? { 'Content-Type': type } : {}),
    };
  }

  async function call(path: string, init: { method?: string; body?: unknown; blob?: Blob; cache?: RequestCache } = {}): Promise<Response | null> {
    const send = () => fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      credentials: 'omit',
      cache: init.cache ?? 'no-store',
      headers: headers(init.blob ? init.blob.type : init.body !== undefined ? 'application/json' : undefined),
      ...(init.blob ? { body: init.blob } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    try {
      let res = await send();
      if (res.status === 401 && getTeamToken()) {
        // An old team link: carry on as an ordinary reviewer.
        setTeamToken(null);
        deps.onTeamRejected?.();
        res = await send();
      }
      return res;
    } catch {
      return null; // offline, or the collector is down
    }
  }

  /** Resolves with the updated comment. */
  async function post(commentId: string, route: string, body: unknown): Promise<GrabbyComment | null> {
    const res = await call(`/v1/comments/${encodeURIComponent(commentId)}/${route}`, { method: 'POST', body });
    if (!res?.ok) return null;
    try {
      return ((await res.json()) as { comment?: GrabbyComment }).comment ?? null;
    } catch {
      return null;
    }
  }

  return {
    async load() {
      const res = await call('/v1/threads');
      if (!res?.ok) return null;
      try {
        const body = await res.json() as Partial<ThreadList>;
        if (!Array.isArray(body.comments)) return null;
        return {
          role: body.role === 'team' ? 'team' : 'reviewer',
          comments: body.comments,
          ...(typeof body.shared === 'boolean' ? { shared: body.shared } : {}),
          me: Array.isArray(body.me) ? body.me : [],
          attachments: body.attachments === true,
        };
      } catch {
        return null;
      }
    },

    reply: (commentId, reply) => post(commentId, 'replies', { reply }),

    setApproved: (commentId, approved, name) => post(commentId, 'approval', { approved, ...(name ? { name } : {}) }),

    async setStatus(commentId, status) {
      const res = await call(`/v1/comments/${encodeURIComponent(commentId)}`, { method: 'PATCH', body: { status } });
      return !!res?.ok;
    },

    async putReplyImage(commentId, replyId, { id, width, height }, blob) {
      const path = `/v1/comments/${encodeURIComponent(commentId)}/attachments/${encodeURIComponent(id)}?w=${width}&h=${height}&reply=${encodeURIComponent(replyId)}`;
      for (let wait = 1000; ; wait *= 3) {
        const res = await call(path, { method: 'PUT', blob });
        if (res?.ok) return true;
        if (wait > 3000 || (res && res.status < 500 && res.status !== 429)) return false;
        await new Promise((r) => setTimeout(r, wait));
      }
    },

    async getImage(id) {
      const res = await call(`/v1/attachments/${encodeURIComponent(id)}`, { cache: 'default' });
      return res?.ok ? res.blob().catch(() => null) : null;
    },

    isTeam: () => !!getTeamToken(),
  };
}
