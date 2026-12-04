// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import { readFileSync } from 'node:fs';
import {
  buildPairUrl,
  classifyStorageKey,
  decodeWatchedRanges,
  encodeQrMatrix,
  encodeWatchedRanges,
  generatePairCode,
  isPairCodeValid,
  isPairExpired,
  isSyncedStorageKey,
  mergeHistoryLedger,
  mergeItemsMap,
  mergeMyListLedger,
  mergeProfileBlob,
  mergeProfilesLedger,
  mergeRatingsLedger,
  mergeScalarLww,
  mergeSeriesPrefsLedger,
  mergeSettingsLedger,
  mergeStremioMeta,
  mergeSubSyncMap,
  mergeWatchedRanges,
  mergeWatchLogLedger,
  myListFromLedger,
  normalizePairCode,
  PAIR_TTL_MS,
  profilesFromLedger,
  qrFormatBitsM,
  ratingsFromLedger,
  rsComputeEc,
  seriesPrefsFromLedger,
  STORAGE_KEY_REGISTRY,
  stripUndefined,
  watchLogFromLedger,
  watchLogKey,
  type HistoryLedger,
  type MyListLedger,
  type ProfilesLedger,
  type RatingsLedger,
  type SeriesPrefsLedger,
  type SettingsLedger,
  type WatchLogLedger,
} from '../src/api/accountSyncCore.ts';
import { DEFAULT_SETTINGS, OPENSUBTITLES_ADDON } from '../src/store.ts';
import type { HistoryEntry, Item, WatchLogEntry } from '../src/types.ts';

function hasNestedArray(v: unknown, inArray = false): boolean {
  if (Array.isArray(v)) {
    if (inArray) return true;
    return v.some((x) => hasNestedArray(x, true));
  }
  if (v && typeof v === 'object') {
    return Object.values(v as Record<string, unknown>).some((x) => hasNestedArray(x, false));
  }
  return false;
}

test('classifyStorageKey separates every user-data key from caches and device-local keys', () => {
  const mustSync = [
    'marquee-state',
    'marquee-watched-ranges',
    'marquee-series-audio',
    'marquee-sub-pos',
    'marquee-vol',
    'marquee-discover-v1',
    'marquee-sync-tt0133093',
    'marquee-sync-tt0944947:1:1',
    'marquee-stremio-sync-meta',
    'marquee-stremio-synced-likes',
  ];
  for (const k of mustSync) {
    assert.equal(classifyStorageKey(k), 'sync', `expected ${k} to sync`);
    assert.equal(isSyncedStorageKey(k), true, `expected ${k} isSyncedStorageKey=true`);
  }

  const mustStayLocal = [
    'marquee-core-he-cache',
    'marquee-core-he-posters',
    'marquee-core-franchise',
    'marquee-core-seasons',
    'marquee-core-ratings-cache',
    'marquee-core-tmdb-imdb',
    'marquee-core-state',
    'marquee-index',
    'marquee-recent-searches',
    'marquee-bad-streams',
    'marquee-stremio-remote-addons',
    'marquee-stremio-welcome-dismissed',
    'marquee-last-build',
    'marquee-tv',
    'marquee-torrent-progress',
    'marquee-torrent-sources',
    'marquee-recent-torrents',
    'marquee-account-device-id',
    'marquee-account-paired',
    'marquee-account-ledger-v1',
    'marquee-account-prompt-dismissed',
    'he-cache',
    'ratings-cache',
    'firebase:authUser:abc',
    'unknown-temp-key',
  ];
  for (const k of mustStayLocal) {
    assert.equal(classifyStorageKey(k), 'local', `expected ${k} to stay local`);
    assert.equal(isSyncedStorageKey(k), false, `expected ${k} isSyncedStorageKey=false`);
  }

  assert.ok(STORAGE_KEY_REGISTRY.length >= 18);
});

test('stripUndefined and watchedRanges codec produce Firestore-safe payloads with no nested arrays', () => {
  const dirty = {
    a: 1,
    b: undefined,
    c: Number.NaN,
    nested: { ok: 'yes', drop: undefined, arr: [1, undefined, { x: undefined, y: 2 }] },
  };
  const clean = stripUndefined(dirty);
  assert.deepEqual(clean, {
    a: 1,
    c: 0,
    nested: { ok: 'yes', arr: [1, { y: 2 }] },
  });
  assert.equal('b' in clean, false);

  const pcRanges = encodeWatchedRanges({ tt0133093: [[0, 1800], [1800.2, 2400]] }, {}, 1000);
  const tvRanges = encodeWatchedRanges({ tt0133093: [[2390, 4200]], tt9999999: [[0, 600]] }, {}, 2000);
  assert.equal(hasNestedArray(pcRanges), false, 'encoded watchedRanges must have zero nested arrays');

  const merged = mergeWatchedRanges(pcRanges, tvRanges, 0);
  assert.equal(hasNestedArray(merged), false);
  const decoded = decodeWatchedRanges(merged);
  assert.deepEqual(decoded.tt0133093, [[0, 4200]]);
  assert.deepEqual(decoded.tt9999999, [[0, 600]]);

  // clearHistory timestamp drops older ranges while keeping newer watches
  const afterClear = mergeWatchedRanges(pcRanges, tvRanges, 1500);
  assert.deepEqual(decodeWatchedRanges(afterClear), {
    tt0133093: [[2390, 4200]],
    tt9999999: [[0, 600]],
  });
});

test('mergeMyListLedger merges per-item additions, deletions and metadata across devices', () => {
  const m1: Item = { id: 'tt0000001', type: 'movie', name: 'Movie 1', poster: 'p1' };
  const m2: Item = { id: 'tt0000002', type: 'movie', name: 'Movie 2' };
  const m3: Item = { id: 'tt0000003', type: 'series', name: 'Show 3' };

  const local: MyListLedger = {
    tt0000001: { item: m1, deleted: false, updatedAt: 1000, order: 1000 },
    tt0000002: { item: m2, deleted: false, updatedAt: 1500, order: 1500 },
  };
  const remote: MyListLedger = {
    tt0000001: { deleted: true, updatedAt: 2000 }, // deleted later on remote
    tt0000003: { item: m3, deleted: false, updatedAt: 2500, order: 2500 }, // added on remote
  };

  const merged = mergeMyListLedger(local, remote, 3000);
  const list = myListFromLedger(merged);
  assert.deepEqual(list.map((x) => x.id), ['tt0000003', 'tt0000002']);

  // Re-adding tt0000001 with newer timestamp restores it
  const readded = mergeMyListLedger(
    { tt0000001: { item: m1, deleted: false, updatedAt: 3500, order: 3500 } },
    merged,
    4000,
  );
  assert.deepEqual(myListFromLedger(readded).map((x) => x.id), ['tt0000001', 'tt0000003', 'tt0000002']);
});

test('mergeHistoryLedger merges per-title and per-episode progress without wiping concurrent watches', () => {
  const show: Item = { id: 'tt0944947', type: 'series', name: 'Game of Thrones', poster: 'p-got' };
  const movie: Item = { id: 'tt0137523', type: 'movie', name: 'Fight Club' };

  const pcEntry: HistoryEntry = {
    item: show,
    lastVideoId: 'tt0944947:1:1',
    season: 1,
    episode: 1,
    position: 2800,
    duration: 3600,
    updatedAt: 2000,
    finished: false,
    videos: {
      'tt0944947:1:1': { position: 2800, duration: 3600, finished: true, updatedAt: 2000 },
    },
  };
  const tvEntry: HistoryEntry = {
    item: { id: 'tt0944947', type: 'series', name: 'Game of Thrones' },
    lastVideoId: 'tt0944947:1:2',
    season: 1,
    episode: 2,
    position: 1200,
    duration: 3600,
    updatedAt: 3000,
    finished: false,
    videos: {
      'tt0944947:1:2': { position: 1200, duration: 3600, finished: false, updatedAt: 3000 },
    },
  };
  const movieEntry: HistoryEntry = {
    item: movie,
    lastVideoId: 'tt0137523',
    position: 500,
    duration: 8000,
    updatedAt: 1000,
    finished: false,
    videos: { tt0137523: { position: 500, duration: 8000, finished: false, updatedAt: 1000 } },
  };

  const local: HistoryLedger = { entries: { tt0944947: pcEntry, tt0137523: movieEntry }, clearedAt: 0 };
  const remote: HistoryLedger = { entries: { tt0944947: tvEntry }, clearedAt: 0 };

  const merged = mergeHistoryLedger(local, remote, 4000);
  // Both titles kept
  assert.ok(merged.entries.tt0137523);
  assert.ok(merged.entries.tt0944947);
  // Both episodes preserved inside videos, TV's newer lastVideoId wins, PC's poster kept
  assert.equal(merged.entries.tt0944947.lastVideoId, 'tt0944947:1:2');
  assert.equal(merged.entries.tt0944947.position, 1200);
  assert.equal(merged.entries.tt0944947.item.poster, 'p-got');
  assert.equal(merged.entries.tt0944947.videos['tt0944947:1:1'].finished, true);
  assert.equal(merged.entries.tt0944947.videos['tt0944947:1:2'].position, 1200);

  // Explicit clearHistory at 2500 drops older movie & ep1 while keeping ep2 watched at 3000
  const afterClear = mergeHistoryLedger(merged, { entries: {}, clearedAt: 2500 }, 4000);
  assert.equal(afterClear.entries.tt0137523, undefined);
  assert.equal(afterClear.entries.tt0944947.videos['tt0944947:1:1'], undefined);
  assert.equal(afterClear.entries.tt0944947.videos['tt0944947:1:2'].position, 1200);
});

test('mergeWatchLogLedger and mergeRatingsLedger merge per-entry and honour deletion tombstones', () => {
  const e1: WatchLogEntry = { date: '2026-12-01', at: 1000, itemId: 'tt1', videoId: 'tt1', type: 'movie', name: 'A' };
  const e2: WatchLogEntry = { date: '2026-12-02', at: 2000, itemId: 'tt2', videoId: 'tt2', type: 'movie', name: 'B' };
  const e3: WatchLogEntry = { date: '2026-12-03', at: 3000, itemId: 'tt3', videoId: 'tt3', type: 'movie', name: 'C' };

  const localLog: WatchLogLedger = {
    [watchLogKey(e1)]: { entry: e1, deleted: false, updatedAt: 1000 },
    [watchLogKey(e2)]: { entry: e2, deleted: false, updatedAt: 2000 },
  };
  const remoteLog: WatchLogLedger = {
    [watchLogKey(e1)]: { deleted: true, updatedAt: 2500 },
    [watchLogKey(e3)]: { entry: e3, deleted: false, updatedAt: 3000 },
  };
  const mergedLog = mergeWatchLogLedger(localLog, remoteLog, 0, 4000);
  assert.deepEqual(watchLogFromLedger(mergedLog).map((e) => e.itemId), ['tt2', 'tt3']);

  const localR: RatingsLedger = {
    tt1: { value: 1, updatedAt: 1000 },
    tt2: { value: 2, updatedAt: 3000 },
    tt4: { value: -1, updatedAt: 1500 },
  };
  const remoteR: RatingsLedger = {
    tt1: { value: null, updatedAt: 2000 }, // cleared on remote
    tt2: { value: 1, updatedAt: 2000 }, // older than local love
    tt3: { value: 2, updatedAt: 2500 },
  };
  const mergedR = mergeRatingsLedger(localR, remoteR, 4000);
  assert.deepEqual(ratingsFromLedger(mergedR), { tt2: 2, tt3: 2, tt4: -1 });
});

test('mergeSettingsLedger merges per-field and never wipes cloud on fresh-device first sign-in', () => {
  // 1) Fresh TV signs into an existing PC cloud account
  const freshTv: SettingsLedger = {
    settings: { ...DEFAULT_SETTINGS },
    fieldTimes: {},
  };
  const cloudPc: SettingsLedger = {
    settings: {
      ...DEFAULT_SETTINGS,
      lang: 'en',
      tmdbKey: 'tmdb-secret',
      rdKey: 'rd-secret',
      addons: ['https://personal.example/manifest.json', OPENSUBTITLES_ADDON],
      defaultQuality: 2160,
      subtitleSize: 1.25,
      appName: 'Cinema',
      spotlightCatalogs: [{ addonUrl: 'https://personal.example/manifest.json', type: 'movie', id: 'popular' }],
    },
    fieldTimes: {
      lang: 1000,
      tmdbKey: 1000,
      rdKey: 1000,
      addons: 1000,
      defaultQuality: 1000,
      subtitleSize: 1000,
      appName: 1000,
      spotlightCatalogs: 1000,
    },
  };

  const tvMerged = mergeSettingsLedger(freshTv, cloudPc, DEFAULT_SETTINGS, {
    initialMerge: true,
    localDocAt: 5000, // even if local had a newer wall clock, untouched defaults must yield to cloud!
    remoteDocAt: 1000,
  });
  assert.equal(tvMerged.settings.tmdbKey, 'tmdb-secret');
  assert.equal(tvMerged.settings.rdKey, 'rd-secret');
  assert.equal(tvMerged.settings.lang, 'en');
  assert.equal(tvMerged.settings.defaultQuality, 2160);
  assert.equal(tvMerged.settings.subtitleSize, 1.25);
  assert.equal(tvMerged.settings.appName, 'Cinema');
  assert.deepEqual(tvMerged.settings.addons, ['https://personal.example/manifest.json', OPENSUBTITLES_ADDON]);
  assert.equal(tvMerged.settings.spotlightCatalogs.length, 1);

  // 2) Concurrent live edits to different fields keep BOTH
  const pcEdit: SettingsLedger = {
    settings: { ...tvMerged.settings, rdKey: 'rd-new', addons: ['https://a.example/manifest.json'] },
    fieldTimes: { ...tvMerged.fieldTimes, rdKey: 6000, addons: 6000 },
  };
  const tvEdit: SettingsLedger = {
    settings: { ...tvMerged.settings, subtitleSize: 1.5, subColor: 'yellow' },
    fieldTimes: { ...tvMerged.fieldTimes, subtitleSize: 6500, subColor: 6500 },
  };
  const both = mergeSettingsLedger(pcEdit, tvEdit, DEFAULT_SETTINGS, { initialMerge: false });
  assert.equal(both.settings.rdKey, 'rd-new');
  assert.deepEqual(both.settings.addons, ['https://a.example/manifest.json']);
  assert.equal(both.settings.subtitleSize, 1.5);
  assert.equal(both.settings.subColor, 'yellow');

  // 3) First sign-in where BOTH devices installed custom addons unions them
  const phoneCustom: SettingsLedger = {
    settings: { ...DEFAULT_SETTINGS, addons: ['https://phone-only.example/manifest.json'] },
    fieldTimes: { addons: 2000 },
  };
  const unioned = mergeSettingsLedger(phoneCustom, cloudPc, DEFAULT_SETTINGS, { initialMerge: true });
  assert.ok(unioned.settings.addons.includes('https://personal.example/manifest.json'));
  assert.ok(unioned.settings.addons.includes('https://phone-only.example/manifest.json'));
});

test('mergeSeriesPrefsLedger, mergeProfilesLedger, mergeItemsMap, LWW scalars, subSync and stremioMeta', () => {
  const spLocal: SeriesPrefsLedger = {
    tt1: { pref: { audio: 'ja', subs: { ja: { lang: 'heb' } } }, audioLang: 'ja', updatedAt: 1000 },
  };
  const spRemote: SeriesPrefsLedger = {
    tt1: { pref: { audio: 'en', subs: { en: { lang: 'eng', dub: true } } }, audioLang: 'en', updatedAt: 2000 },
    tt2: { audioLang: 'ja', updatedAt: 1500 },
  };
  const spMerged = mergeSeriesPrefsLedger(spLocal, spRemote);
  const spOut = seriesPrefsFromLedger(spMerged);
  assert.equal(spOut.seriesAudio.tt1, 'en');
  assert.equal(spOut.seriesAudio.tt2, 'ja');
  assert.equal(spOut.seriesPrefs.tt1.subs?.ja?.lang, 'heb');
  assert.equal(spOut.seriesPrefs.tt1.subs?.en?.dub, true);

  const profLocal: ProfilesLedger = {
    p1: { meta: { id: 'p1', name: 'אני', color: '#e50914' }, deleted: false, updatedAt: 1000, order: 0 },
  };
  const profRemote: ProfilesLedger = {
    p1: { meta: { id: 'p1', name: 'עידן', color: '#e50914' }, deleted: false, updatedAt: 2000, order: 0 },
    p2: { meta: { id: 'p2', name: 'Kids', color: '#2f80ed', kids: true }, deleted: false, updatedAt: 2000, order: 1 },
  };
  const profList = profilesFromLedger(mergeProfilesLedger(profLocal, profRemote, 3000), []);
  assert.deepEqual(profList.map((p) => p.name), ['עידן', 'Kids']);

  // Extra profile blob merge
  const blobMerged = mergeProfileBlob(
    { myList: {}, history: { entries: {}, clearedAt: 0 }, watchLog: {}, ratings: { tt1: { value: 1, updatedAt: 100 } }, items: {}, seriesPrefs: {}, prefs: { lang: 'he' }, prefsUpdatedAt: 100 },
    { myList: {}, history: { entries: {}, clearedAt: 0 }, watchLog: {}, ratings: { tt2: { value: 2, updatedAt: 200 } }, items: {}, seriesPrefs: {}, prefs: { lang: 'en' }, prefsUpdatedAt: 200 },
    300,
  );
  assert.deepEqual(ratingsFromLedger(blobMerged.ratings), { tt1: 1, tt2: 2 });
  assert.equal(blobMerged.prefs.lang, 'en');

  // Items metadata enrichment
  const items = mergeItemsMap(
    { tt1: { id: 'tt1', type: 'movie', name: 'Dune', poster: 'p-dune' } },
    { tt1: { id: 'tt1', type: 'movie', name: 'חולית', imdbId: 'tt1160419', year: '2021' } },
  );
  assert.equal(items.tt1.name, 'חולית');
  assert.equal(items.tt1.poster, 'p-dune');
  assert.equal(items.tt1.imdbId, 'tt1160419');

  // Scalar LWW (default local yields to remote)
  const subPos = mergeScalarLww({ value: 8, updatedAt: 0 }, { value: 14, updatedAt: 1000 }, { isLocalDefault: true });
  assert.equal(subPos?.value, 14);
  const subPosLocalNewer = mergeScalarLww({ value: 20, updatedAt: 5000 }, { value: 14, updatedAt: 1000 });
  assert.equal(subPosLocalNewer?.value, 20);

  // SubSync & StremioMeta
  const subSync = mergeSubSyncMap(
    { tt1: { offset: 0.5, updatedAt: 1000 }, tt2: { offset: -0.3, updatedAt: 2000 } },
    { tt1: { offset: 1.2, updatedAt: 3000 } },
  );
  assert.equal(subSync.tt1.offset, 1.2);
  assert.equal(subSync.tt2.offset, -0.3);

  const stremio = mergeStremioMeta(
    { syncMeta: { tt1: { mtime: 100 } }, syncedLikes: { tt1: 1 }, updatedAt: 100 },
    { syncMeta: { tt1: { mtime: 200 }, tt2: { mtime: 150 } }, syncedLikes: { tt2: 2 }, updatedAt: 200 },
  );
  assert.equal(stremio.syncMeta.tt1.mtime, 200);
  assert.equal(stremio.syncMeta.tt2.mtime, 150);
  assert.deepEqual(stremio.syncedLikes, { tt2: 2 });
});

test('pairing code helpers validate format, 10-minute expiry, and hosted QR URL', () => {
  const code = generatePairCode();
  assert.equal(code.length, 6);
  assert.equal(isPairCodeValid(code), true);
  assert.equal(/[01IO]/.test(code), false, 'code avoids ambiguous 0/O/1/I characters');

  assert.equal(normalizePairCode('ab-c 234'), 'ABC234');
  assert.equal(isPairCodeValid('ABC234'), true);
  assert.equal(isPairCodeValid('ABC23'), false);
  assert.equal(isPairCodeValid('ABC012'), false);

  const now = 1_700_000_000_000;
  assert.equal(isPairExpired(now - PAIR_TTL_MS + 1000, undefined, now), false);
  assert.equal(isPairExpired(now - PAIR_TTL_MS - 1000, undefined, now), true);
  assert.equal(isPairExpired(now, now + 60_000, now + 30_000), false);
  assert.equal(isPairExpired(now, now + 60_000, now + 61_000), true);

  assert.equal(
    buildPairUrl('abc234'),
    'https://pinkel-kinkel.github.io/marquee/#/pair?code=ABC234',
  );
});

test('encodeQrMatrix produces a valid ISO/IEC 18004 QR matrix for the pairing URL', () => {
  // Known BCH(15,5) format bits for EC M (0b00), mask 0 (0b000): 0 ^ 0x5412 = 0x5412
  assert.equal(qrFormatBitsM(0), 0x5412);
  // Known RS EC codewords check for Version 1-M prefix (10 EC bytes, non-trivial remainder)
  const ec = rsComputeEc(new Uint8Array([0x40, 0x24, 0x86, 0x56, 0xc6, 0xc6, 0xf0, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec]), 10);
  assert.equal(ec.length, 10);
  assert.ok(ec.some((b) => b !== 0));

  const url = buildPairUrl('K7M4XP'); // 58 bytes -> Version 4-M (33x33)
  const grid = encodeQrMatrix(url);
  assert.equal(grid.length, 33);
  assert.ok(grid.every((row) => row.length === 33));

  // Verify 7x7 finder patterns at top-left, top-right, bottom-left
  const checkFinder = (top: number, left: number) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expected = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        assert.equal(grid[top + r][left + c], expected, `finder mismatch at (${top + r},${left + c})`);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, 26);
  checkFinder(26, 0);

  // Dark module at (4*4 + 9 = 25, 8)
  assert.equal(grid[25][8], true);
  // Timing pattern alternation along row 6 / col 6
  for (let i = 8; i < 25; i++) {
    assert.equal(grid[6][i], i % 2 === 0);
    assert.equal(grid[i][6], i % 2 === 0);
  }
  // Deterministic
  assert.deepEqual(encodeQrMatrix(url), grid);
});

test('firestore.rules enforces owner/device isolation, pairs get/create without list, and default deny', () => {
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /rules_version\s*=\s*'2'/);
  assert.match(rules, /match\s+\/users\/\{uid\}/);
  assert.match(rules, /request\.auth\.uid\s*==\s*uid/);
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/users\/\$\(uid\)\)\.data\.get\('devices'/);
  assert.match(rules, /match\s+\/pairs\/\{code\}/);
  assert.match(rules, /allow\s+get:\s*if\s+isSignedIn\(\)/);
  assert.match(rules, /allow\s+list:\s*if\s+false/);
  assert.match(rules, /match\s+\/\{document=\*\*\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false;/);
});

test('firebase.ts and accountSync.ts never log tokens, authKeys, RD tokens, or user data', () => {
  const fbSrc = readFileSync(new URL('../src/api/firebase.ts', import.meta.url), 'utf8');
  const syncSrc = readFileSync(new URL('../src/api/accountSync.ts', import.meta.url), 'utf8');
  assert.equal(/\bconsole\.(log|info|debug|warn|error)\b/.test(fbSrc), false, 'firebase.ts must not log');
  assert.equal(/\bconsole\.(log|info|debug|warn|error)\b/.test(syncSrc), false, 'accountSync.ts must not log');
});
