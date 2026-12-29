import { expect, it } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MemoryStorage } from '../memory-storage';
import { FileStorage } from '../../node/file-storage';
import { CommentStore } from '../../store';
import { storageContract } from './storage-contract';
import { PNG, WEBP, stored } from './fixtures';

storageContract('memory', () => new MemoryStorage());
storageContract('file', () => new FileStorage(new CommentStore(mkdtempSync(path.join(tmpdir(), 'grabby-fs-')))));

it('file attachments: no overwriting through an id that differs only in case, and no files left behind', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'grabby-fs-'));
  const s = new FileStorage(new CommentStore(dir));
  const files = () => readdirSync(path.join(dir, 'attachments')).sort();
  const [a, b] = [stored(), stored()];
  for (const c of [a, b]) await s.upsert(c);
  const png = { type: 'image/png', ext: 'png', width: 1, height: 1 };
  await s.putAttachment(a.id, 'att_abcdefgh', PNG, png);
  expect(await s.putAttachment(b.id, 'ATT_ABCDEFGH', WEBP, png)).toBeNull();
  expect(files()).toEqual(['att_abcdefgh.png']);
  await s.putAttachment(a.id, 'att_abcdefgh', WEBP, { ...png, type: 'image/webp', ext: 'webp' });
  expect(files()).toEqual(['att_abcdefgh.webp']);
  expect(await new FileStorage(new CommentStore(dir)).getAttachment('att_abcdefgh')).toMatchObject({ commentId: a.id });
  // Deleted while its image is still being written.
  const late = s.putAttachment(a.id, 'att_late_0001', PNG, png);
  await s.remove([a.id]);
  expect(await late).toBeNull();
  expect(files()).toEqual([]);
});

it('file comments: refuses a new id that differs only in case, so screenshots cannot overwrite each other', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'grabby-fs-'));
  const s = new FileStorage(new CommentStore(dir));
  const c = stored({ id: 'cmt_abcdefgh' });
  const png = { type: 'image/png', ext: 'png', width: 1, height: 1 };
  await s.upsert(c);
  await s.putScreenshot(c.id, PNG, png);
  const copy = stored({ id: 'CMT_ABCDEFGH', author: { name: 'Sam', anonymous: false, sessionId: 'sess_bbbbbbbbbbbb' } });
  expect(await s.upsert(copy)).toBe('forbidden');
  expect(await s.upsert({ ...copy, author: c.author })).toBe('forbidden');
  expect(await s.putScreenshot(copy.id, WEBP, png)).toBeNull();
  expect(Array.from((await s.getScreenshot(c.id)) ?? [])).toEqual(Array.from(PNG));
  expect(await s.list({ status: 'all' })).toHaveLength(1);
  expect(await s.upsert({ ...c, comment: 'edited' })).toBe('updated');
});
