// zod/mini: same validation as the classic API, but tree-shakable, which keeps
// the Cloudflare Worker inside its size budget.
import * as z from 'zod/mini';
// Just English: z.locales.en() would bundle every language zod ships.
import { en } from 'zod/locales';
import type { GrabbyComment, CommentAuthor } from '@githumbi/grabby/export';

// Readable messages ("Too big: expected string to have <=5000 characters")
// instead of mini's bare "Invalid input".
z.config(en());

/*
 * Everything a browser sends is untrusted: anyone who can load the page can
 * post. Fields are capped, unknown fields are dropped, and the result is
 * rebuilt from scratch rather than stored as received.
 */

const MAX_COMMENT = 5000;
const MAX_TEXT = 300;
const MAX_PREVIEW = 400;
const MAX_SELECTOR = 500;
const MAX_FACTS = 16;
const MAX_STACK = 6;

/** Replies one comment's thread can hold. */
export const MAX_REPLIES = 100;

/** Shape of comment, reply and session ids. */
export const ID = /^[A-Za-z0-9_-]{8,64}$/;

const EMAIL = /^[^\s@<>(),;:"'\\[\]\u0000-\u001f\u007f]+@[^\s@<>(),;:"'\\[\].\u0000-\u001f\u007f]+(\.[^\s@<>(),;:"'\\[\].\u0000-\u001f\u007f]+)+$/;

/** One plain address, or undefined. Nothing that could smuggle in a second recipient or a header. */
export function parseEmail(value: unknown): string | undefined {
  const email = typeof value === 'string' && value.length <= 1000 ? value.trim() : '';
  return email.length <= 254 && EMAIL.test(email) ? email : undefined;
}

/** Line breaks and control characters become spaces; only the comment and reply texts may span lines. */
const flat = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');

const str = (max: number) => z.pipe(z.string(), z.transform((s: string) => flat(s).slice(0, max)));
const nullableStr = (max: number) => z.pipe(
  z.optional(z.nullable(z.string())),
  z.transform((s: string | null | undefined) => (s == null ? null : flat(s).slice(0, max))),
);
/** A name on one line, or null: a line break in one could pass for another entry in the text an agent reads. */
export const cleanName = (name: string | null): string | null => name?.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim() || null;
const personName = z.pipe(nullableStr(80), z.transform(cleanName));
const int = z.pipe(
  z.optional(z.nullable(z.int().check(z.minimum(0), z.maximum(10_000_000)))),
  z.transform((n: number | null | undefined) => n ?? null),
);
const coord = z.int().check(z.minimum(0), z.maximum(100_000));

const factsSchema = z.pipe(
  z.optional(z.record(z.string(), z.unknown())),
  z.transform((facts: Record<string, unknown> | undefined) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(facts ?? {}).slice(0, MAX_FACTS)) {
      if (typeof v === 'string' || typeof v === 'number') out[flat(k).slice(0, 40)] = flat(String(v)).slice(0, MAX_TEXT);
    }
    return out;
  }),
);

const stackEntry = z.object({ name: str(120), file: nullableStr(MAX_TEXT), line: int });

const MAX_MEMBERS = 20;
const kindSchema = z.enum(['action', 'field', 'text', 'media', 'container', 'section']);
const tagSchema = z.string().check(z.regex(/^[a-z][a-z0-9-]{0,40}$/i));
const sourceSchema = z.pipe(
  z.optional(z.nullable(z.object({ file: str(MAX_TEXT), line: int, column: int }))),
  z.transform((s: { file: string; line: number | null; column: number | null } | null | undefined) => s ?? null),
);
const fraction = z.number().check(z.minimum(0), z.maximum(1));

/** One element of a multi-element comment. */
const memberSchema = z.object({
  kind: kindSchema,
  tag: tagSchema,
  component: nullableStr(120),
  source: sourceSchema,
  selector: str(MAX_SELECTOR),
  preview: str(MAX_PREVIEW),
  label: z._default(z.optional(str(MAX_TEXT)), ''),
});

const commentSchema = z.object({
  id: z.string().check(z.regex(ID)),
  createdAt: z.int().check(z.positive()),
  updatedAt: z.optional(z.int().check(z.positive())),
  comment: z.string().check(z.trim(), z.minLength(1), z.maxLength(MAX_COMMENT)),
  author: z.object({
    name: personName,
    anonymous: z.boolean(),
    sessionId: z.string().check(z.regex(ID)),
    userId: nullableStr(120),
    // A mistyped address must not cost the reviewer their comment.
    email: z.pipe(z.optional(z.unknown()), z.transform(parseEmail)),
  }),
  page: z.object({
    route: str(MAX_TEXT),
    title: z._default(z.optional(str(200)), ''),
    viewport: z.tuple([coord, coord]),
  }),
  target: z.object({
    kind: kindSchema,
    tag: tagSchema,
    component: nullableStr(120),
    source: sourceSchema,
    stack: z.pipe(
      z._default(z.optional(z.array(stackEntry)), []),
      z.transform((s: Array<z.output<typeof stackEntry>>) => s.slice(0, MAX_STACK)),
    ),
    selector: str(MAX_SELECTOR),
    preview: str(MAX_PREVIEW),
    facts: factsSchema,
    extra: factsSchema,
  }),
  framework: z._default(z.optional(str(40)), 'HTML'),
  members: z.optional(z.array(memberSchema).check(z.maxLength(MAX_MEMBERS))),
  area: z.optional(z.object({ x: fraction, y: fraction, w: fraction, h: fraction })),
  pin: z.optional(z.object({ x: fraction, y: fraction })),
});

export const payloadSchema = z.object({ comment: commentSchema });

export type IncomingComment = z.output<typeof commentSchema>;

export function parseCommentPayload(body: unknown):
  | { ok: true; comment: IncomingComment }
  | { ok: false; error: string } {
  const result = payloadSchema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { ok: false, error: `Invalid comment: ${issue.path.join('.') || 'body'} ${issue.message}` };
  }
  return { ok: true, comment: result.data.comment };
}

const replySchema = z.object({
  reply: z.object({
    id: z.string().check(z.regex(ID)),
    text: z.string().check(z.trim(), z.minLength(1), z.maxLength(MAX_COMMENT)),
    name: personName,
  }),
});

export function parseReplyPayload(body: unknown):
  | { ok: true; reply: { id: string; text: string; name: string | null } }
  | { ok: false; error: string } {
  const result = replySchema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { ok: false, error: `Invalid reply: ${issue.path.join('.') || 'body'} ${issue.message}` };
  }
  const { id, text, name } = result.data.reply;
  return { ok: true, reply: { id, text, name } };
}

const approvalSchema = z.object({ approved: z.boolean(), name: personName });

export function parseApprovalPayload(body: unknown):
  | { ok: true; approved: boolean; name: string | null }
  | { ok: false; error: string } {
  const result = approvalSchema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { ok: false, error: `Invalid approval: ${issue.path.join('.') || 'body'} ${issue.message}` };
  }
  return { ok: true, approved: result.data.approved, name: result.data.name };
}

/** Rebuilds a stored comment from validated input; the server owns status and screenshot. */
export function toStoredShape(c: IncomingComment): Omit<GrabbyComment, 'status' | 'screenshot'> {
  const author: CommentAuthor = {
    name: c.author.anonymous ? null : c.author.name,
    anonymous: c.author.anonymous || !c.author.name,
    sessionId: c.author.sessionId,
    ...(c.author.userId ? { userId: c.author.userId } : {}),
    ...(c.author.email ? { email: c.author.email } : {}),
  };
  return {
    id: c.id,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt ?? c.createdAt,
    comment: c.comment,
    author,
    page: { route: c.page.route, title: c.page.title, viewport: c.page.viewport },
    target: {
      kind: c.target.kind,
      tag: c.target.tag.toLowerCase(),
      component: c.target.component,
      source: c.target.source,
      stack: c.target.stack,
      selector: c.target.selector,
      preview: c.target.preview,
      facts: c.target.facts,
      extra: c.target.extra,
    },
    framework: c.framework,
    ...(c.members?.length
      ? { members: c.members.map((m) => ({ kind: m.kind, tag: m.tag.toLowerCase(), component: m.component, source: m.source, selector: m.selector, preview: m.preview, label: m.label })) }
      : {}),
    ...(c.area ? { area: { x: c.area.x, y: c.area.y, w: c.area.w, h: c.area.h } } : {}),
    ...(c.pin ? { pin: { x: c.pin.x, y: c.pin.y } } : {}),
  };
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

const IMAGE_SIGNATURES: Array<{ type: string; ext: string; test: (b: Uint8Array) => boolean }> = [
  { type: 'image/webp', ext: 'webp', test: (b) => b.length > 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP' },
  { type: 'image/png', ext: 'png', test: (b) => b.length > 8 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  { type: 'image/jpeg', ext: 'jpg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];

/** Identifies an image by its bytes, never by the Content-Type the client claims. */
export function sniffImage(bytes: Uint8Array): { type: string; ext: string } | null {
  const match = IMAGE_SIGNATURES.find((s) => s.test(bytes));
  return match ? { type: match.type, ext: match.ext } : null;
}

/** Longest side of a stored image. The toolbar sends 1600 at most. */
export const MAX_IMAGE_SIDE = 4096;

/** An image's size in pixels from its own header, or null when that can't be read. */
function imageSize(b: Uint8Array): [number, number] | null {
  const at = (i: number) => b[i] ?? 0;
  const be16 = (i: number) => at(i) * 256 + at(i + 1);
  const le16 = (i: number) => at(i) + at(i + 1) * 256;
  if (at(0) === 0x89) return ascii(b, 12, 16) === 'IHDR' ? [be16(16) * 65536 + be16(18), be16(20) * 65536 + be16(22)] : null;
  if (at(0) === 0xff) {
    // Segment by segment to the frame header; anything out of order is refused.
    for (let i = 2; i + 9 < b.length && at(i) === 0xff;) {
      const marker = at(i + 1);
      if (marker === 0xff) { i += 1; continue; }
      if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xda)) return null;
      if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [be16(i + 7), be16(i + 5)];
      i += 2 + be16(i + 2);
    }
    return null;
  }
  switch (ascii(b, 12, 16)) {
    case 'VP8 ': return at(23) === 0x9d && at(24) === 0x01 && at(25) === 0x2a ? [le16(26) & 0x3fff, le16(28) & 0x3fff] : null;
    case 'VP8L': return at(20) === 0x2f ? [(le16(21) & 0x3fff) + 1, ((le16(22) >> 6) | ((at(24) & 0x0f) << 10)) + 1] : null;
    case 'VP8X': return [le16(24) + at(26) * 65536 + 1, le16(27) + at(29) * 65536 + 1];
    default: return null;
  }
}

/**
 * sniffImage, for an upload: also refuses an image whose header gives no size
 * or a huge one, since a small file can take gigabytes to show.
 */
export function uploadedImage(bytes: Uint8Array): { type: string; ext: string } | null {
  const image = sniffImage(bytes);
  return image && imageSize(bytes)?.every((n) => n > 0 && n <= MAX_IMAGE_SIDE) ? image : null;
}
