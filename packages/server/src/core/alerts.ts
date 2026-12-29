import type { GrabbyReply } from '@githumbi/grabby/export';
import { publicRef } from './crypto';
import { newCommentsEmail, oneLine, reviewerReplyEmail, who, type EmailSender } from './email';
import { replyBy, replyLabel } from './reply-label';
import type { Storage } from './storage';
import type { StoredComment } from './types';

export interface AlertTargets {
  slack?: string | null;
  webhook?: string | null;
  /** The owner's address. Only used when the collector can send email. */
  email?: string | null;
}

/** How alerts reach the owner by email, and where their links point. */
export interface AlertEmail {
  send: EmailSender;
  /** The page a comment was made on, opened at it; null when that can't be linked safely. */
  link: (c: StoredComment) => string | null;
}

const PENDING = 'alerts.pending';
const LAST_SENT = 'alerts.lastSentAt';
/** A claim older than this was left by a request that died; take it over. */
const STALE_MS = 2 * 60_000;

/** Slack incoming webhooks only; anything else is a generic JSON webhook. */
export function isSlackWebhook(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'hooks.slack.com';
  } catch {
    return false;
  }
}

export function isHttpsUrl(url: string): boolean {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

/** Slack mrkdwn escaping; also defuses <!channel> and <@user> mentions. */
function slackEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** `inbox` is null when the collector doesn't know its own trusted address; messages then carry no links. */
export function slackMessage(comments: StoredComment[], inbox: string | null): { text: string } {
  const head = `*${comments.length} new Grabby comment${comments.length === 1 ? '' : 's'}*${inbox ? ` · <${inbox}|Open the inbox>` : ''}`;
  const lines = comments.slice(0, 10).map((c) =>
    `• ${slackEscape(c.page.route)} · ${slackEscape(who(c))}: ${slackEscape(oneLine(c.comment, 140))}${inbox ? ` (<${inbox}#c=${c.id}|view>)` : ''}`);
  if (comments.length > 10) lines.push(`…and ${comments.length - 10} more`);
  return { text: [head, ...lines].join('\n') };
}

export function webhookPayload(comments: StoredComment[], inbox: string | null) {
  return {
    type: 'grabby.comments',
    version: 1,
    count: comments.length,
    inboxUrl: inbox,
    comments: comments.slice(0, 50).map((c) => ({
      id: c.id,
      url: inbox ? `${inbox}#c=${c.id}` : null,
      route: c.page.route,
      author: who(c),
      comment: oneLine(c.comment, 280),
      component: c.target.component,
      file: c.target.source?.file ?? null,
      line: c.target.source?.line ?? null,
    })),
  };
}

async function post(url: string, body: unknown, log: (m: string) => void): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
      // Not 'error', which Workers reject; a redirect then counts as a failure below.
      redirect: 'manual',
    });
    if (!res.ok) log(`[grabby] alert to ${new URL(url).host} failed: ${res.status}`);
    return res.ok;
  } catch (err) {
    log(`[grabby] alert to ${new URL(url).host} failed: ${(err as Error).message}`);
    return false;
  }
}

export async function sendAlerts(targets: AlertTargets, comments: StoredComment[], inbox: string | null, log: (m: string) => void, email?: AlertEmail): Promise<boolean> {
  const sends: Array<Promise<boolean>> = [];
  if (targets.slack && isSlackWebhook(targets.slack)) sends.push(post(targets.slack, slackMessage(comments, inbox), log));
  if (targets.webhook && isHttpsUrl(targets.webhook)) sends.push(post(targets.webhook, webhookPayload(comments, inbox), log));
  if (targets.email && email) sends.push(email.send(newCommentsEmail(targets.email, comments, email.link, inbox)));
  return (await Promise.all(sends)).some(Boolean);
}

/** A reviewer answered in a thread: tell the owner right away, everywhere they asked to be told. */
export async function sendReplyAlerts(targets: AlertTargets, c: StoredComment, reply: GrabbyReply, inbox: string | null, log: (m: string) => void, email?: AlertEmail): Promise<void> {
  const url = inbox ? `${inbox}#c=${c.id}` : null;
  const authorRef = await publicRef(c.author.sessionId);
  const sends: Array<Promise<boolean>> = [];
  if (targets.slack && isSlackWebhook(targets.slack)) {
    sends.push(post(targets.slack, {
      text: `*${slackEscape(replyLabel(c, reply, authorRef))} replied* · ${slackEscape(c.page.route)}: ${slackEscape(oneLine(reply.text, 280))}${url ? ` (<${url}|view>)` : ''}`,
    }, log));
  }
  if (targets.webhook && isHttpsUrl(targets.webhook)) {
    sends.push(post(targets.webhook, {
      type: 'grabby.reply', version: 1, inboxUrl: inbox,
      comment: { id: c.id, url, route: c.page.route, author: who(c), comment: oneLine(c.comment, 280) },
      reply: { id: reply.id, role: reply.author.role, author: replyBy(c, reply, authorRef).name, text: oneLine(reply.text, 280) },
    }, log));
  }
  if (targets.email && email) sends.push(email.send(reviewerReplyEmail(targets.email, c, reply, authorRef, email.link(c), inbox)));
  await Promise.all(sends);
}

/**
 * One message per burst: the first new comment claims a short wait, then
 * everything that arrived since the last alert goes out together. The claim
 * lives in storage so parallel requests (or Worker isolates) don't double up.
 */
export async function scheduleAlert(opts: {
  storage: Storage;
  targets: () => Promise<AlertTargets>;
  inbox: string | null;
  delayMs: number;
  waitUntil: (work: Promise<unknown>) => void;
  log: (m: string) => void;
  email?: AlertEmail;
}): Promise<void> {
  const targets = await opts.targets();
  if (!targets.slack && !targets.webhook && !(targets.email && opts.email)) return;
  const now = Date.now();
  const current = await opts.storage.getSetting(PENDING);
  if (current && now - Number(current) < STALE_MS) return; // an alert is already on its way
  if (!(await opts.storage.claimSetting(PENDING, current, String(now)))) return;

  opts.waitUntil((async () => {
    try {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      // "<time> <id> <id>…": the newest comment alerted, and every one alerted
      // from that same millisecond, so another saved in it still gets its alert.
      // Before 0.8 it held only the time; that millisecond then counts as done.
      const [at, ...sent] = (await opts.storage.getSetting(LAST_SENT))?.split(' ') ?? [];
      const last = Number(at) || now - 5000;
      const fresh = (await opts.storage.list({ status: 'all', since: last }))
        .filter((c) => c.receivedAt > last || (sent.length > 0 && !sent.includes(c.id)));
      if (fresh.length) {
        await sendAlerts(targets, fresh, opts.inbox, opts.log, opts.email);
        const newest = Math.max(...fresh.map((c) => c.receivedAt));
        const ids = fresh.filter((c) => c.receivedAt === newest).map((c) => c.id);
        await opts.storage.setSetting(LAST_SENT, [newest, ...(newest === last ? sent : []), ...ids].join(' '));
      }
    } finally {
      await opts.storage.setSetting(PENDING, null);
    }
  })());
}
