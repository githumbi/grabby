import { describe, it, expect } from 'vitest';
import { publicRef } from '../crypto';
import { replyLabel } from '../reply-label';

const SESSION = 'sess_aaaaaaaaaaaa';
const comment = { author: { name: 'Jane', anonymous: false, sessionId: SESSION } };
const reply = (author: { name: string | null; role: 'team' | 'reviewer'; ref?: string }) => ({ id: 'rep_00000001', createdAt: 1, text: 'hi', author });

describe('replyLabel', () => {
  it('names a reply by its own author, not the comment\'s', async () => {
    const own = await publicRef(SESSION);
    const other = await publicRef('sess_bbbbbbbbbbbb');
    const label = (author: Parameters<typeof reply>[0], ref: string | undefined = own) => replyLabel(comment, reply(author), ref);

    expect(label({ name: 'Sam', role: 'reviewer', ref: other })).toBe('Sam');
    expect(label({ name: null, role: 'reviewer', ref: other })).toBe(`Anonymous ${other.slice(4, 8)}`);
    expect(label({ name: null, role: 'reviewer', ref: own })).toBe('Jane');
    expect(label({ name: null, role: 'reviewer' })).toBe('Jane');
    expect(replyLabel(comment, reply({ name: null, role: 'reviewer', ref: own }))).toBe(`Anonymous ${own.slice(4, 8)}`);
    expect(label({ name: null, role: 'team' })).toBe('Team');
    expect(label({ name: 'Amina', role: 'team' })).toBe('Amina');
  });
});
