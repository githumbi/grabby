import { authorLabel, type GrabbyComment, type GrabbyReply } from '@githumbi/grabby/export';

/**
 * Who wrote a reply. The role comes from the collector; the name is whatever
 * they typed, so show both: a reviewer can call themselves "Team". The name
 * is null for a team reply without one. With shared comments the replier may
 * not be the comment's author, so the author's name is used only when the
 * reply's ref is theirs (`authorRef`), or when it is from before refs existed.
 */
export function replyBy(c: Pick<GrabbyComment, 'author'>, r: GrabbyReply, authorRef?: string): { role: 'Team' | 'Reviewer'; name: string | null } {
  const { role, name, ref } = r.author;
  if (role === 'team') return { role: 'Team', name: name || null };
  if (!name && (!ref || ref === authorRef)) return { role: 'Reviewer', name: authorLabel(c.author) };
  return { role: 'Reviewer', name: authorLabel({ name, anonymous: !name, sessionId: ref ?? '' }) };
}

/** The same in one phrase, e.g. "Reviewer Jane". */
export function replyLabel(c: Pick<GrabbyComment, 'author'>, r: GrabbyReply, authorRef?: string): string {
  const { role, name } = replyBy(c, r, authorRef);
  return name ? `${role} ${name}` : role;
}
