import type { GrabbyReply } from '@githumbi/grabby/export';
import type { StoredComment } from './types';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Resolves to false (never throws) when the message didn't go out. */
export type EmailSender = (msg: EmailMessage) => Promise<boolean>;

const MAX_SUBJECT = 150;
const MAX_QUOTE = 500;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Single-line and capped, so user text can't add headers or flood a subject. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function who(c: StoredComment): string {
  return !c.author.anonymous && c.author.name ? c.author.name : `Anonymous ${c.author.sessionId.replace(/-/g, '').slice(0, 4)}`;
}

/** Who wrote a reviewer's reply; with shared comments that may not be the comment's author. */
export function replier(c: StoredComment, reply: GrabbyReply): string {
  return reply.author.name === c.author.name ? who(c) : reply.author.name ?? 'Someone';
}

/** Sends through Resend (https://resend.com). `from` must be on a domain verified there. */
export function resendSender(apiKey: string, from: string, log: (m: string) => void): EmailSender {
  return async (msg) => {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
        signal: AbortSignal.timeout(10_000),
        // Not 'error', which Workers reject; a redirect then counts as a failure below.
        redirect: 'manual',
      });
      if (!res.ok) log(`[grabby] email failed: Resend answered ${res.status}`);
      return res.ok;
    } catch (err) {
      log(`[grabby] email failed: ${(err as Error).message}`);
      return false;
    }
  };
}

interface Section {
  /** Who and where, e.g. "Jane on /pricing". */
  label: string;
  text: string;
  link?: { href: string; label: string } | null;
}

/** Plain text and HTML from the same parts; the HTML escapes every one of them. */
function compose(to: string, subject: string, sections: Section[], footer: Array<{ href: string; label: string }> = []): EmailMessage {
  const text = [
    ...sections.map((s) => [`${s.label}:`, s.text, ...(s.link ? [`${s.link.label}: ${s.link.href}`] : [])].join('\n')),
    ...footer.map((f) => `${f.label}: ${f.href}`),
  ].join('\n\n');
  const a = (l: { href: string; label: string }) => `<a href="${escapeHtml(l.href)}" style="color:#2563eb;font-weight:600">${escapeHtml(l.label)}</a>`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;font:16px/1.5 -apple-system,'Segoe UI',Roboto,sans-serif;color:#16181d"><div style="max-width:560px">${
    sections.map((s) => `<div style="margin:0 0 24px"><div style="font-size:14px;color:#5d6573">${escapeHtml(s.label)}</div><div style="margin:4px 0 8px;white-space:pre-wrap">${escapeHtml(s.text)}</div>${s.link ? a(s.link) : ''}</div>`).join('')
  }${footer.map((f) => `<div style="font-size:14px">${a(f)}</div>`).join('')}</div></body></html>`;
  return { to, subject: oneLine(subject, MAX_SUBJECT), text, html };
}

const quote = (t: string) => (t.length > MAX_QUOTE ? `${t.slice(0, MAX_QUOTE - 1)}…` : t);
const footerFor = (inbox: string | null, id?: string) => (inbox ? [{ href: id ? `${inbox}#c=${id}` : inbox, label: 'Open the inbox' }] : []);

/** To the reviewer: the team answered their comment. `link` opens the page at it. */
export function teamReplyEmail(to: string, c: StoredComment, reply: GrabbyReply, link: string | null): EmailMessage {
  const from = reply.author.name ? oneLine(reply.author.name, 80) : 'The team';
  const site = link ? ` on ${new URL(link).host}` : '';
  return compose(to, `${from} replied to your comment${site}`, [
    { label: `${from} replied`, text: reply.text, link: link ? { href: link, label: 'View and reply' } : null },
    { label: 'Your comment', text: quote(c.comment) },
  ]);
}

/** To the owner: a reviewer answered in a thread. */
export function reviewerReplyEmail(to: string, c: StoredComment, reply: GrabbyReply, link: string | null, inbox: string | null): EmailMessage {
  return compose(to, `${replier(c, reply)} replied on ${c.page.route}`, [
    { label: `${replier(c, reply)} replied on ${oneLine(c.page.route, 140)}`, text: reply.text, link: link ? { href: link, label: 'View on the page' } : null },
    { label: replier(c, reply) === who(c) ? 'Their comment' : `${who(c)}'s comment`, text: quote(c.comment) },
  ], footerFor(inbox, c.id));
}

/** To the owner: one message for a burst of new comments. */
export function newCommentsEmail(to: string, comments: StoredComment[], link: (c: StoredComment) => string | null, inbox: string | null): EmailMessage {
  const first = comments[0];
  const subject = comments.length === 1 ? `${who(first)} commented on ${first.page.route}` : `${comments.length} new Grabby comments`;
  const sections = comments.slice(0, 10).map((c): Section => {
    const href = link(c);
    return { label: `${who(c)} on ${oneLine(c.page.route, 140)}`, text: quote(c.comment), link: href ? { href, label: 'View on the page' } : null };
  });
  if (comments.length > 10) sections.push({ label: 'And', text: `${comments.length - 10} more` });
  return compose(to, subject, sections, footerFor(inbox));
}
