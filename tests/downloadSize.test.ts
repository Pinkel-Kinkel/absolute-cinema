import test from 'node:test';
import assert from 'node:assert/strict';
import { pickDownloadSource } from '../src/lib/downloads.ts';
import type { StreamInfo } from '../src/types.ts';

const GB = 1024 ** 3;
const s = (name: string, quality: number, gb: number): StreamInfo => ({
  name: 'Src', title: name, filename: name + '.mp4', url: 'https://cdn.example.com/' + encodeURIComponent(name) + '.mp4',
  quality, sizeBytes: gb * GB, audio: 'original', audioLangs: ['en'],
} as unknown as StreamInfo);

test('downloads never pick a 12 GB remux: standard takes the small 720p/1080p copy (Netflix-like)', () => {
  const list = [s('Film.2023.2160p.REMUX', 2160, 58), s('Film.2023.1080p.BluRay.REMUX', 1080, 12), s('Film.2023.1080p.WEB-DL.x264', 1080, 2.6), s('Film.2023.720p.WEB-DL.x264', 720, 1.4)];
  assert.equal(pickDownloadSource(list, 'Film', { quality: 'standard', runtimeMin: 120 }).stream?.title, 'Film.2023.720p.WEB-DL.x264');
  assert.equal(pickDownloadSource(list, 'Film', { quality: 'higher', runtimeMin: 120 }).stream?.title, 'Film.2023.1080p.WEB-DL.x264');
});

test('only big copies: nothing is chosen, the smallest big one is offered for asking first', () => {
  const list = [s('Film.2023.1080p.BluRay.x264', 1080, 9), s('Film.2023.1080p.BluRay.x264.DTS', 1080, 14)];
  const pick = pickDownloadSource(list, 'Film', { quality: 'standard', runtimeMin: 120 });
  assert.equal(pick.stream, undefined);
  assert.equal(pick.tooBig?.sizeBytes, 9 * GB);
  assert.equal(pickDownloadSource(list, 'Film', { quality: 'standard', runtimeMin: 120, allowLarge: true }).stream?.sizeBytes, 9 * GB);
});
