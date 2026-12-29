import { describe, it, expect } from 'vitest';
import { parseCommentPayload, parseEmail, parseReplyPayload, toStoredShape } from '../validate';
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

  it('caps a reply and rebuilds it', () => {
    expect(parseReplyPayload({ reply: { id: 'rep_00000001', text: ' hi ', name: ' ', extra: 1 } })).toEqual({ ok: true, reply: { id: 'rep_00000001', text: 'hi', name: null } });
    for (const reply of [{ id: '../x', text: 'hi' }, { id: 'rep_00000001', text: '  ' }, { id: 'rep_00000001', text: 'x'.repeat(5001) }, null]) {
      expect(parseReplyPayload({ reply }).ok).toBe(false);
    }
  });
});
