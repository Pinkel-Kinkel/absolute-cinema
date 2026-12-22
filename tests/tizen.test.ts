import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { siteFile, tizenKeyName } from '../src/lib/tizen.ts';
import { isBrowserSafeAudio, likelyUnsupportedAudio } from '../src/lib/streams.ts';
import { isTrailerOrigin, relayTrailerUrl } from '../src/lib/ytRelay.ts';

test('Samsung remote keys use the names the app already handles', () => {
  assert.equal(tizenKeyName(10009), 'GoBack');
  assert.equal(tizenKeyName(10252), 'MediaPlayPause');
  assert.equal(tizenKeyName(13), null);
});

test('files next to the app: relative normally, the site inside the Samsung package', () => {
  assert.equal(siteFile('version.json'), './version.json');
  (globalThis as any).window = { __acTizen: 1 };
  try {
    assert.equal(siteFile('version.json'), 'https://pinkel-kinkel.github.io/absolute-cinema/version.json');
    assert.ok(isTrailerOrigin('https://pinkel-kinkel.github.io'));
    assert.ok(!isTrailerOrigin('https://youtube.evil.example'));
    const u = new URL(relayTrailerUrl('abc123DEF45', new URLSearchParams({ mute: '1', origin: 'file://' })));
    assert.equal(u.searchParams.get('v'), 'abc123DEF45');
    assert.equal(u.searchParams.get('origin'), null);
  } finally { delete (globalThis as any).window; }
});

test('a Samsung TV plays Dolby Digital itself but not DTS or TrueHD', () => {
  const s = (name: string) => ({ name, title: '', url: '' });
  assert.ok(isBrowserSafeAudio('eac3', undefined, true));
  assert.ok(!isBrowserSafeAudio('eac3', undefined, false));
  assert.ok(!isBrowserSafeAudio('dts', undefined, true));
  assert.ok(!likelyUnsupportedAudio(s('Film.2024.1080p.WEB-DL.DDP5.1.H.264'), true));
  assert.ok(likelyUnsupportedAudio(s('Film.2024.1080p.WEB-DL.DDP5.1.H.264'), false));
  assert.ok(likelyUnsupportedAudio(s('Film.2024.1080p.BluRay.DTS-HD.MA.5.1.x264'), true));
});

test('the Samsung package has an id the TV accepts and names only files that exist', () => {
  const xml = fs.readFileSync('tizen/config.xml', 'utf8');
  const pkg = /package="([^"]+)"/.exec(xml)![1];
  assert.match(pkg, /^[A-Za-z0-9]{10}$/);
  assert.match(xml, new RegExp(`application id="${pkg}\\.[A-Za-z0-9]+"`));
  for (const f of ['index.html', 'loader.js', 'icon.png']) assert.ok(fs.existsSync(`tizen/${f}`));
});
