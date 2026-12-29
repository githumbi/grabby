import { adoptSession, setTeamToken } from '../identity/session';

/**
 * Links into a thread carry their details after the #, which browsers never
 * send to a server:
 *
 *   #grabby-c=<comment id>   open this comment
 *   #grabby-s=<session id>   the reviewer's own key, from their reply email
 *   #grabby-team=<token>     the owner's team link
 *
 * They are read once, saved in this browser where needed, and taken out of
 * the address bar so a copied or bookmarked URL doesn't carry them.
 */

const OPEN_KEY = 'grabby:v1:open';
const ID_SHAPE = /^[A-Za-z0-9_-]{8,64}$/;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

export interface DeepLink {
  /** The comment to scroll to and open, if the link named one. */
  commentId: string | null;
  /** A team link was opened just now. */
  team: boolean;
  /** The comment was queued by the page before, which already sent the viewer here. */
  arrived?: true;
}

export function consumeDeepLink(): DeepLink {
  const out: DeepLink = { commentId: null, team: false };
  try {
    const hash = window.location.hash.replace(/^#/, '');
    if (hash.includes('grabby-')) {
      const rest: string[] = [];
      for (const part of hash.split('&')) {
        const eq = part.indexOf('=');
        const key = eq === -1 ? part : part.slice(0, eq);
        let value = eq === -1 ? '' : part.slice(eq + 1);
        try { value = decodeURIComponent(value); } catch { /* keep as written */ }
        if (key === 'grabby-c') { if (ID_SHAPE.test(value)) out.commentId = value; }
        else if (key === 'grabby-s') adoptSession(value);
        else if (key === 'grabby-team') { if (TOKEN_SHAPE.test(value)) { setTeamToken(value); out.team = true; } }
        else rest.push(part);
      }
      const url = new URL(window.location.href);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + (rest.length ? `#${rest.join('&')}` : ''));
    }
  } catch { /* unusual URL; nothing to read */ }
  // A comment picked from the list on another page of this site.
  try {
    const queued = window.sessionStorage.getItem(OPEN_KEY);
    if (queued) {
      window.sessionStorage.removeItem(OPEN_KEY);
      if (!out.commentId && ID_SHAPE.test(queued)) {
        out.commentId = queued;
        out.arrived = true;
      }
    }
  } catch { /* private mode */ }
  return out;
}

/** Open this comment after the next page load in this tab. */
export function queueOpen(commentId: string): void {
  try { window.sessionStorage.setItem(OPEN_KEY, commentId); } catch { /* private mode */ }
}
