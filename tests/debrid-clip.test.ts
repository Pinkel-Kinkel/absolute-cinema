import test from 'node:test';
import assert from 'node:assert/strict';
import { debridClip, sameDebridAccount } from '../src/lib/streams.ts';
import { qualityGateDecision } from '../src/lib/qualityGate.ts';

test('the clip a debrid add-on plays instead of the film says what went wrong', () => {
  const v = (n: string) => debridClip(`https://torrentio.strem.fun/videos/${n}.mp4`);
  assert.equal(v('failed_access_v3'), 'account');
  assert.equal(v('limits_exceeded_v3'), 'limit');
  assert.equal(v('failed_infringement_v3'), 'copy');
  assert.equal(v('downloading_v3'), 'downloading');
  assert.equal(debridClip('https://x.download.real-debrid.com/d/ABC/film.mkv'), null);
});

test('a refused account covers every copy of that add-on, not the others', () => {
  const t = (h: string, key = 'K1') => `https://torrentio.strem.fun/resolve/realdebrid/${key}/${h}/null/0/a.mkv`;
  assert.ok(sameDebridAccount(t('aa'), t('bb')));
  assert.ok(!sameDebridAccount(t('aa'), t('aa', 'K2')));
  assert.ok(!sameDebridAccount(t('aa'), 'https://other.addon/resolve/realdebrid/K1/aa'));
  assert.ok(!sameDebridAccount('', ''));
});

const s = (title: string, gb: number): any => ({ name: 'T', title, sizeBytes: gb * 1e9 });
const now = new Date('2027-01-01');
test('a new film shared under another name is not called a cinema recording', () => {
  const list = [s('DNK.2026.2160p.NF.WEB-DL', 12.8), s('DNK 2026 1080p WEB-DL', 5), s('DNK.2026.720p.WEB-DL', 2), s('Random 2019 1080p WEB-DL', 3)];
  const g = qualityGateDecision(list, 'INK', list, '2026-12-01', undefined, now);
  assert.equal(g.blocked, false);
  assert.equal(g.ok(list[3]), false); // another year: another film
  // its own name is there: only copies under it count
  const mixed = [...list, s('INK 2026 HDCAM', 1.9)];
  assert.equal(qualityGateDecision(mixed, 'INK', mixed, '2026-12-01', undefined, now).blocked, true);
});
