import { authorLabel, type GrabbyComment, type GrabbyReply } from '@githumbi/grabby/export';

/**
 * Who wrote a reply. With shared comments that may not be the comment's
 * author, so their name is used only when the reply's ref is theirs
 * (`authorRef`), or when the reply is from before refs existed.
 */
export function replyLabel(c: Pick<GrabbyComment, 'author'>, r: GrabbyReply, authorRef?: string): string {
  const { role, name, ref } = r.author;
  if (role === 'team') return name || 'Team';
  if (!name && (!ref || ref === authorRef)) return authorLabel(c.author);
  return authorLabel({ name, anonymous: !name, sessionId: ref ?? '' });
}
