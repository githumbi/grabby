import { describe, it, expect } from 'vitest';
import { parseApprovalPayload, parseCommentPayload, parseEmail, parseReplyPayload, toStoredShape, uploadedImage } from '../validate';
import { incoming } from './fixtures';

const member = (selector: string) => ({
  kind: 'action', tag: 'BUTTON', component: 'Actions', source: { file: 'src/Actions.tsx', line: 12, column: 3 },
  selector, preview: '<button>Approve</button>', label: 'Button "Approve"',
});

describe('multi-element and area comments', () => {
  it('keeps the elements of a group comment', () => {
    const parsed = parseCommentPayload({ comment: incoming({ members: [member('#approve'), member('#reject')] }) });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const stored = toStoredShape(parsed.comment);
    expect(stored.members?.map((m) => [m.selector, m.tag, m.label])).toEqual([['#approve', 'button', 'Button "Approve"'], ['#reject', 'button', 'Button "Approve"']]);
    expect(stored.area).toBeUndefined();
  });

  it('keeps an area as fractions', () => {
    const parsed = parseCommentPayload({ comment: incoming({ area: { x: 0.1, y: 0.2, w: 0.5, h: 0.25 } }) });
    expect(parsed.ok && toStoredShape(parsed.comment).area).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.25 });
  });

  it('rejects too many elements and areas outside the element', () => {
    expect(parseCommentPayload({ comment: incoming({ members: Array.from({ length: 21 }, (_, i) => member(`#b${i}`)) }) }).ok).toBe(false);
    expect(parseCommentPayload({ comment: incoming({ area: { x: 0, y: 0, w: 2, h: 1 } }) }).ok).toBe(false);
  });

  it('stores an ordinary comment without them', () => {
    const parsed = parseCommentPayload({ comment: incoming() });
    expect(parsed.ok && 'members' in toStoredShape(parsed.comment)).toBe(false);
  });
});

describe('emails, pins and replies', () => {
  it('accepts one plain address and nothing that could address anyone else', () => {
    expect(parseEmail('  jane@example.com ')).toBe('jane@example.com');
    for (const bad of ['jane', 'jane@localhost', 'a@example.com, b@example.com', 'a@example.com\nBcc: b@example.com', 'Jane <jane@example.com>', 'a@b@example.com', `${'a'.repeat(250)}@example.com`, 5, null]) {
      expect(parseEmail(bad), String(bad)).toBeUndefined();
    }
  });

  it('drops a bad email but keeps the comment, and keeps a pin', () => {
    const shape = (author: object, extra = {}) => {
      const parsed = parseCommentPayload({ comment: incoming({ author: { ...incoming().author, ...author }, ...extra }) });
      if (!parsed.ok) throw new Error(parsed.error);
      return toStoredShape(parsed.comment);
    };
    expect(shape({ email: 'jane@example.com' }, { pin: { x: 0.5, y: 1 } })).toMatchObject({ author: { email: 'jane@example.com' }, pin: { x: 0.5, y: 1 } });
    expect('email' in shape({ email: 'nope' }).author).toBe(false);
    expect('email' in shape({ email: { a: 1 } }).author).toBe(false);
    expect(parseCommentPayload({ comment: incoming({ pin: { x: 2, y: 0 } }) }).ok).toBe(false);
  });

  it('keeps every name on one line', () => {
    const name = ' Sam (team)\r\n\t - team\u2028reply\u0000from\u0085Sam ';
    const clean = 'Sam (team) - team reply from Sam';
    const comment = parseCommentPayload({ comment: incoming({ author: { ...incoming().author, name, anonymous: false } }) });
    expect(comment.ok && toStoredShape(comment.comment).author.name).toBe(clean);
    expect(parseReplyPayload({ reply: { id: 'rep_00000001', text: 'hi', name } })).toMatchObject({ reply: { name: clean } });
    expect(parseApprovalPayload({ approved: true, name })).toMatchObject({ name: clean });
    const blank = parseCommentPayload({ comment: incoming({ author: { ...incoming().author, name: ' \n ', anonymous: false } }) });
    expect(blank.ok && toStoredShape(blank.comment).author).toMatchObject({ name: null, anonymous: true });
  });

  it('keeps every field but the comment on one line', () => {
    const bad = 'a\r\nb\u2028c\u0000d  e';
    const source = { file: bad, line: 1, column: 1 };
    const parsed = parseCommentPayload({ comment: incoming({
      comment: 'one\ntwo', framework: bad, page: { route: bad, title: bad, viewport: [1, 1] },
      target: { kind: 'action', tag: 'button', component: bad, source, stack: [{ name: bad, file: bad, line: 1 }], selector: bad, preview: bad, facts: { [bad]: bad }, extra: { [bad]: bad } },
      members: [{ ...member(bad), component: bad, source, preview: bad, label: bad }],
    }) });
    if (!parsed.ok) throw new Error(parsed.error);
    const { comment, ...rest } = toStoredShape(parsed.comment);
    expect(comment).toBe('one\ntwo');
    // Plain spaces stay as they are: a selector can depend on them.
    expect(rest.target).toMatchObject({ selector: 'a b c d  e', facts: { 'a b c d  e': 'a b c d  e' } });
    expect(JSON.stringify(rest)).not.toMatch(/\\[nru]|\u2028/);
    const tag = (t: string) => parseCommentPayload({ comment: incoming({ target: { ...incoming().target, tag: t } }) }).ok;
    expect([tag('a'), tag('a\n')]).toEqual([true, false]);
  });

  it('caps a reply and rebuilds it', () => {
    expect(parseReplyPayload({ reply: { id: 'rep_00000001', text: ' hi ', name: ' ', extra: 1 } })).toEqual({ ok: true, reply: { id: 'rep_00000001', text: 'hi', name: null } });
    for (const reply of [{ id: '../x', text: 'hi' }, { id: 'rep_00000001', text: '  ' }, { id: 'rep_00000001', text: 'x'.repeat(5001) }, null]) {
      expect(parseReplyPayload({ reply }).ok).toBe(false);
    }
  });
});

describe('uploadedImage', () => {
  const chars = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  const be = (n: number) => [n >> 8, n & 255];
  const le = (n: number) => [n & 255, n >> 8];
  const riff = (...rest: number[]) => [...chars('RIFF'), 0, 0, 0, 0, ...chars('WEBP'), ...rest];
  const app = [0xff, 0xe0, 0, 4, 0xff, 0xc0]; // a segment whose content looks like a frame header
  const make: Record<string, (w: number, h: number) => number[]> = {
    png: (w, h) => [0x89, ...chars('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...chars('IHDR'), 0, 0, ...be(w), 0, 0, ...be(h)],
    jpg: (w, h) => [0xff, 0xd8, ...app, 0xff, 0xff, 0xc2, 0, 17, 8, ...be(h), ...be(w), 3, 0, 0, 0],
    vp8: (w, h) => riff(...chars('VP8 '), ...Array<number>(7).fill(0), 0x9d, 0x01, 0x2a, ...le(w), ...le(h)),
    vp8l: (w, h) => riff(...chars('VP8L'), 0, 0, 0, 0, 0x2f, ...le(((w - 1) | ((h - 1) << 14)) & 0xffff), ...le((((w - 1) | ((h - 1) << 14)) >>> 16) & 0xffff)),
    vp8x: (w, h) => riff(...chars('VP8X'), ...Array<number>(8).fill(0), ...le(w - 1), 0, ...le(h - 1), 0),
  };

  it.each(Object.keys(make))('takes a %s up to the size limit, by its own header', (kind) => {
    const ok = (w: number, h: number) => uploadedImage(Uint8Array.from(make[kind](w, h))) !== null;
    expect([ok(1600, 900), ok(4096, 4096), ok(4097, 10), ok(10, 4097), ok(16000, 16000)]).toEqual([true, true, false, false, false]);
  });

  it('refuses an image that gives no size', () => {
    const { png, jpg } = make;
    for (const b of [png(0, 10), png(10, 10).slice(0, 16), [0xff, 0xd8, ...app, 0xff, 0xda, 0, 2], jpg(10, 10).slice(0, 9), [0xff, 0xd8, 0xff, 0xe0, 0, 0], riff(...chars('ANMF'), 0)]) {
      expect(uploadedImage(Uint8Array.from(b))).toBeNull();
    }
  });
});
