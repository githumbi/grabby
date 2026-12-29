import { describe, it, expect } from 'vitest';
import { publicRef } from '../crypto';
import { replyBy, replyLabel } from '../reply-label';

const SESSION = 'sess_aaaaaaaaaaaa';
const comment = { author: { name: 'Jane', anonymous: false, sessionId: SESSION } };
const reply = (author: { name: string | null; role: 'team' | 'reviewer'; ref?: string }) => ({ id: 'rep_00000001', createdAt: 1, text: 'hi', author });

describe('replyBy', () => {
  it('names a reply by its own author, not the comment\'s', async () => {
    const own = await publicRef(SESSION);
    const other = await publicRef('sess_bbbbbbbbbbbb');
    const label = (author: Parameters<typeof reply>[0], ref: string | undefined = own) => replyBy(comment, reply(author), ref).name;

    expect(label({ name: 'Sam', role: 'reviewer', ref: other })).toBe('Sam');
    expect(label({ name: null, role: 'reviewer', ref: other })).toBe(`Anonymous ${other.slice(4, 8)}`);
    expect(label({ name: null, role: 'reviewer', ref: own })).toBe('Jane');
    expect(label({ name: null, role: 'reviewer' })).toBe('Jane');
    expect(replyBy(comment, reply({ name: null, role: 'reviewer', ref: own })).name).toBe(`Anonymous ${own.slice(4, 8)}`);
    expect(label({ name: null, role: 'team' })).toBeNull();
    expect(label({ name: 'Amina', role: 'team' })).toBe('Amina');
  });

  it('tells the role apart from a name that imitates it', () => {
    expect(replyBy(comment, reply({ name: null, role: 'team' }))).toEqual({ role: 'Team', name: null });
    expect(replyBy(comment, reply({ name: 'Team', role: 'reviewer', ref: 'pub_x' }))).toEqual({ role: 'Reviewer', name: 'Team' });
    expect(replyLabel(comment, reply({ name: null, role: 'team' }))).toBe('Team');
    expect(replyLabel(comment, reply({ name: 'Team', role: 'reviewer', ref: 'pub_x' }))).toBe('Reviewer Team');
  });
});
