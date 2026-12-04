// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import { readFileSync } from 'node:fs';
import {
  ALWAYS_CHUNK_KEYS,
  AUTO_CHUNK_THRESHOLD_BYTES,
  baseKeyFromDocId,
  buildPairUrl,
  canonicalStringify,
  CHUNK_MANIFEST_VERSION,
  CHUNK_MAX_BYTES,
  classifyStorageKey,
  createPairingManager,
  decodeWatchedRanges,
  encodeQrMatrix,
  encodeWatchedRanges,
  estimateFirestoreBytes,
  extractChunkableEntries,
  generatePairCode,
  hashCanonical,
  isPairCodeValid,
  isPairExpired,
  isSyncedStorageKey,
  makeChunkDocId,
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
  parseChunkDocId,
  planChunkedWrite,
  profilesFromLedger,
  qrFormatBitsM,
  ratingsFromLedger,
  reassembleLogicalDocs,
  rsComputeEc,
  seriesPrefsFromLedger,
  shouldStoreChunked,
  STORAGE_KEY_REGISTRY,
  stripUndefined,
  utf8ByteLength,
  watchLogFromLedger,
  watchLogKey,
  type ExistingChunkInfo,
  type HistoryLedger,
  type MyListLedger,
  type ProfilesLedger,
  type RatingsLedger,
  type SeriesPrefsLedger,
  type SettingsLedger,
  type SyncChunkDoc,
  type SyncedProfileBlob,
  type SyncManifestDoc,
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

// ---------- Chunking & pairing cancellation tests (Mission 59) ----------

function makeLargeHistory(titleCount: number, episodesPerTitle = 6): HistoryLedger {
  const entries: Record<string, HistoryEntry> = {};
  const baseTs = 1_700_000_000_000;
  for (let i = 0; i < titleCount; i++) {
    const id = `tt${String(1000000 + i)}`;
    const videos: HistoryEntry['videos'] = {};
    for (let ep = 1; ep <= episodesPerTitle; ep++) {
      videos[`${id}:1:${ep}`] = {
        position: 1400 + ep,
        duration: 2700,
        finished: true,
        updatedAt: baseTs + i * 1000 + ep,
      };
    }
    entries[id] = {
      item: {
        id,
        type: 'series',
        name: `סדרה מספר ${i} — Show Title ${i}`,
        originalName: `Show Title ${i}`,
        poster: `https://image.tmdb.org/t/p/w500/poster_${id}.jpg`,
        background: `https://image.tmdb.org/t/p/w1280/backdrop_${id}.jpg`,
        year: String(2000 + (i % 26)),
        genres: ['Drama', 'Sci-Fi', 'Action'],
        imdbId: id,
        imdbRating: 8.2,
      },
      lastVideoId: `${id}:1:${episodesPerTitle}`,
      season: 1,
      episode: episodesPerTitle,
      epTitle: `Episode ${episodesPerTitle}`,
      epThumb: `https://image.tmdb.org/t/p/w300/still_${id}_${episodesPerTitle}.jpg`,
      position: 1400,
      duration: 2700,
      updatedAt: baseTs + i * 1000 + episodesPerTitle,
      finished: true,
      videos,
    };
  }
  return { entries, clearedAt: 0, deletedVideos: { 'tt0000001:1:1': baseTs } };
}

function makeLargeItems(count: number): Record<string, Item> {
  const items: Record<string, Item> = {};
  for (let i = 0; i < count; i++) {
    const id = `tt${String(2000000 + i)}`;
    items[id] = {
      id,
      type: i % 2 === 0 ? 'movie' : 'series',
      name: `סרט לדוגמה ${i}`,
      originalName: `Sample Movie ${i}`,
      poster: `https://image.tmdb.org/t/p/w500/p_${id}.jpg`,
      background: `https://image.tmdb.org/t/p/w1280/b_${id}.jpg`,
      year: String(1995 + (i % 30)),
      genres: ['Drama', 'Thriller'],
      cast: ['Actor One', 'Actor Two', 'Actor Three'],
      director: ['Director Name'],
      imdbId: id,
      imdbRating: 7.9,
    };
  }
  return items;
}

function planToRawDocs(
  baseKey: string,
  plan: ReturnType<typeof planChunkedWrite>,
  meta: Record<string, unknown> | undefined,
  updatedAt: number,
  deviceId: string,
): Map<string, Record<string, unknown>> {
  const raw = new Map<string, Record<string, unknown>>();
  const manifest: SyncManifestDoc = stripUndefined({
    chunked: true,
    version: CHUNK_MANIFEST_VERSION,
    chunks: plan.chunkIds,
    chunkHashes: plan.chunkHashes,
    meta,
    updatedAt,
    deviceId,
  });
  raw.set(baseKey, manifest as unknown as Record<string, unknown>);
  for (const ch of plan.allChunks) {
    const doc: SyncChunkDoc = stripUndefined({
      chunkOf: baseKey,
      index: ch.index,
      entries: ch.entries,
      hash: ch.hash,
      updatedAt,
      deviceId,
    });
    raw.set(ch.docId, doc as unknown as Record<string, unknown>);
  }
  return raw;
}

test('canonicalStringify, hashCanonical, and chunk ID helpers are deterministic and UTF-8 aware', () => {
  assert.equal(canonicalStringify({ b: 2, a: 1, c: undefined }), '{"a":1,"b":2}');
  assert.equal(hashCanonical({ b: 2, a: { y: 1, x: 2 } }), hashCanonical({ a: { x: 2, y: 1 }, b: 2 }));
  assert.notEqual(hashCanonical({ a: 1 }), hashCanonical({ a: 2 }));

  // Hebrew chars are 2 bytes each in UTF-8
  assert.equal(utf8ByteLength('שלום'), 8);
  assert.ok(estimateFirestoreBytes({ title: 'שלום עולם' }) > utf8ByteLength(JSON.stringify({ title: 'שלום עולם' })));

  assert.equal(makeChunkDocId('history', 0), 'history__0');
  assert.deepEqual(parseChunkDocId('history__12'), { baseKey: 'history', index: 12 });
  assert.deepEqual(parseChunkDocId('profile_p2__3'), { baseKey: 'profile_p2', index: 3 });
  assert.equal(parseChunkDocId('profile_p2'), null);
  assert.equal(parseChunkDocId('history'), null);
  assert.equal(baseKeyFromDocId('history__2'), 'history');
  assert.equal(baseKeyFromDocId('settings'), 'settings');
});

test('large history (~700 KB, 2400+ views) chunks strictly under 400 KB per doc and round-trips cleanly', () => {
  // 700 series x 6 episodes = 4200 episode views (~700 KB JSON, matching real user scale)
  const history = makeLargeHistory(700, 6);
  const rawJsonBytes = utf8ByteLength(JSON.stringify(history));
  assert.ok(rawJsonBytes > 500 * 1024, `expected >500 KB fixture, got ${rawJsonBytes}`);

  const extracted = extractChunkableEntries('history', history, 1_700_000_000_000)!;
  assert.ok(extracted);

  const plan = planChunkedWrite(
    'history',
    extracted.entries,
    [],
    [],
    null,
    extracted.meta,
    { getOrder: extracted.getOrder },
  );

  assert.ok(plan.allChunks.length >= 2, `expected multiple chunks, got ${plan.allChunks.length}`);
  assert.equal(plan.changedChunks.length, plan.allChunks.length);
  assert.equal(plan.staleChunkIds.length, 0);
  assert.equal(plan.manifestChanged, true);

  const rawDocs = planToRawDocs('history', plan, extracted.meta, 1_700_000_500_000, 'dev_pc');
  const manifestBytes = estimateFirestoreBytes(rawDocs.get('history'));
  assert.ok(manifestBytes < 8 * 1024, `manifest must be tiny, got ${manifestBytes}`);

  for (const ch of plan.allChunks) {
    const docObj = rawDocs.get(ch.docId)!;
    const jsonBytes = utf8ByteLength(JSON.stringify(docObj));
    const estBytes = estimateFirestoreBytes(docObj);
    assert.ok(jsonBytes < 400 * 1024, `${ch.docId} JSON ${jsonBytes} must stay < 400 KB`);
    assert.ok(estBytes <= CHUNK_MAX_BYTES + 2048, `${ch.docId} estimated ${estBytes} must stay < 400 KB`);
  }

  // Round-trip reassembly
  const reassembled = reassembleLogicalDocs(rawDocs, 1_700_000_500_000);
  const rec = reassembled.get('history')!;
  assert.equal(rec.isChunked, true);
  assert.equal(rec.hasMissingManifestChunk, false);
  const rebuilt = rec.envelope.value as HistoryLedger;
  assert.equal(Object.keys(rebuilt.entries).length, 700);
  assert.deepEqual(rebuilt.deletedVideos, history.deletedVideos);
  assert.equal(rebuilt.entries.tt1000000.videos['tt1000000:1:6'].finished, true);
  assert.equal(rebuilt.entries.tt1000699.item.name, history.entries.tt1000699.item.name);
});

test('incremental updates write ONLY changed chunks, handle overflow splits, and delete stale chunks', () => {
  const history = makeLargeHistory(36, 2);
  const now = 1_700_000_999_000;
  const extracted0 = extractChunkableEntries('history', history, now)!;

  // Use small chunk cap (12 KB max / 9.6 KB target) so 36 titles split into ~6 chunks for crisp assertions
  const cap = { maxBytes: 12 * 1024, getOrder: extracted0.getOrder };
  const plan0 = planChunkedWrite('history', extracted0.entries, [], [], null, extracted0.meta, cap);
  assert.ok(plan0.allChunks.length >= 4, `expected >=4 chunks, got ${plan0.allChunks.length}`);

  const raw0 = planToRawDocs('history', plan0, extracted0.meta, now, 'dev_pc');
  const prevChunks0: ExistingChunkInfo[] = plan0.allChunks.map((c) => ({
    docId: c.docId,
    index: c.index,
    entries: c.entries,
    hash: c.hash,
  }));
  const manifest0 = raw0.get('history') as unknown as SyncManifestDoc;

  // 1) No-op re-plan (even with reversed key order) -> ZERO writes!
  const reversedEntries: Record<string, unknown> = {};
  for (const k of Object.keys(extracted0.entries).reverse()) reversedEntries[k] = extracted0.entries[k];
  const noopPlan = planChunkedWrite('history', reversedEntries, prevChunks0, plan0.chunkIds, manifest0, extracted0.meta, cap);
  assert.equal(noopPlan.changedChunks.length, 0);
  assert.equal(noopPlan.manifestChanged, false);
  assert.equal(noopPlan.staleChunkIds.length, 0);

  // 2) Edit ONE existing title in chunk 1 -> ONLY chunk 1 changes (0 other chunks rewritten!)
  const chunk1Id = Object.keys(plan0.allChunks[1].entries)[0];
  const editedEntries = {
    ...history.entries,
    [chunk1Id]: { ...history.entries[chunk1Id], position: 2100, updatedAt: now + 5000 },
  };
  const planEdit = planChunkedWrite('history', editedEntries, prevChunks0, plan0.chunkIds, manifest0, extracted0.meta, cap);
  assert.equal(planEdit.changedChunks.length, 1);
  assert.equal(planEdit.changedChunks[0].docId, plan0.allChunks[1].docId);
  assert.equal(planEdit.staleChunkIds.length, 0);

  // 3) Add ONE brand-new title -> ONLY 1 chunk (tail or newly created) changes; earlier chunks untouched!
  const withNew = {
    ...history.entries,
    tt9999999: {
      ...history.entries.tt1000000,
      item: { ...history.entries.tt1000000.item, id: 'tt9999999', name: 'New Movie' },
      lastVideoId: 'tt9999999',
      updatedAt: now + 10_000,
    },
  };
  const planAdd = planChunkedWrite('history', withNew, prevChunks0, plan0.chunkIds, manifest0, extracted0.meta, cap);
  assert.equal(planAdd.changedChunks.length, 1);
  assert.notEqual(planAdd.changedChunks[0].docId, 'history__0');
  assert.notEqual(planAdd.changedChunks[0].docId, 'history__1');

  // 4) Overflow ONLY chunk 0 (grow its entry with many episodes) -> chunk 0 splits without rewriting middle untouched chunks!
  const chunk0Id = Object.keys(plan0.allChunks[0].entries)[0];
  const manyVideos: HistoryEntry['videos'] = { ...history.entries[chunk0Id].videos };
  for (let ep = 1; ep <= 90; ep++) {
    manyVideos[`${chunk0Id}:2:${ep}`] = { position: 1200, duration: 2400, finished: true, updatedAt: now + ep };
  }
  const overflowEntries = {
    ...history.entries,
    [chunk0Id]: { ...history.entries[chunk0Id], videos: manyVideos },
  };
  const planOverflow = planChunkedWrite('history', overflowEntries, prevChunks0, plan0.chunkIds, manifest0, extracted0.meta, cap);
  assert.ok(planOverflow.changedChunks.some((c) => c.docId === 'history__0'));
  assert.equal(planOverflow.changedChunks.some((c) => c.docId === 'history__1'), false, 'untouched chunk 1 must not be rewritten');
  for (const ch of planOverflow.allChunks) {
    if (Object.keys(ch.entries).length > 1) {
      assert.ok(ch.estimatedBytes <= cap.maxBytes, `${ch.docId} must stay <= maxBytes after split`);
    }
  }

  // 5) Clear all history -> 0 active chunks, ALL prior chunks become staleChunkIds, clearedAt saved in meta!
  const clearedMeta = { clearedAt: now + 20_000, deletedVideos: {} };
  const planClear = planChunkedWrite('history', {}, prevChunks0, plan0.chunkIds, manifest0, clearedMeta, cap);
  assert.deepEqual(planClear.chunkIds, []);
  assert.deepEqual(planClear.changedChunks, []);
  assert.deepEqual(planClear.staleChunkIds, [...plan0.chunkIds].sort());
  assert.equal(planClear.manifestChanged, true);

  // 6) Heavy deletion across chunks compacts and emits staleChunkIds for excess chunks
  const keptTwo: Record<string, HistoryEntry> = {
    [chunk0Id]: history.entries[chunk0Id],
    [chunk1Id]: history.entries[chunk1Id],
  };
  const planShrink = planChunkedWrite('history', keptTwo, prevChunks0, plan0.chunkIds, manifest0, extracted0.meta, cap);
  assert.equal(planShrink.chunkIds.length, 1);
  assert.equal(planShrink.staleChunkIds.length, plan0.chunkIds.length - 1);
});

test('legacy single history and items docs migrate to chunked format on first run', () => {
  const legacyHistory = makeLargeHistory(50, 4);
  const legacyItems = makeLargeItems(600); // ~240 KB, below 400 KB yet must migrate!
  const itemsBytes = utf8ByteLength(JSON.stringify(legacyItems));
  assert.ok(itemsBytes > 150 * 1024 && itemsBytes < 400 * 1024);

  const rawLegacy = new Map<string, Record<string, unknown>>([
    ['history', { value: legacyHistory, updatedAt: 1000, deviceId: 'dev_old' }],
    ['items', { value: legacyItems, updatedAt: 1000, deviceId: 'dev_old' }],
    ['settings', { value: { settings: DEFAULT_SETTINGS, fieldTimes: {} }, updatedAt: 1000, deviceId: 'dev_old' }],
  ]);

  const parsed = reassembleLogicalDocs(rawLegacy, 2000);
  assert.equal(parsed.get('history')!.isChunked, false);
  assert.equal(parsed.get('items')!.isChunked, false);
  assert.equal(parsed.get('settings')!.isChunked, false);

  // Both history and items MUST trigger migration on first run; small non-always keys stay single doc
  assert.equal(ALWAYS_CHUNK_KEYS.has('history'), true);
  assert.equal(ALWAYS_CHUNK_KEYS.has('items'), true);
  assert.equal(shouldStoreChunked('history', legacyHistory, false), true);
  assert.equal(shouldStoreChunked('items', legacyItems, false), true);
  assert.equal(shouldStoreChunked('settings', {}, false), false);
  assert.equal(shouldStoreChunked('watchLog', {}, false), false);
  assert.equal(shouldStoreChunked('watchLog', {}, true), true, 'already chunked key avoids flapping');
  assert.equal(shouldStoreChunked('watchLog', { big: 'x'.repeat(AUTO_CHUNK_THRESHOLD_BYTES + 100) }, false), true);

  // Migrate items into chunked docs and verify round-trip
  const extItems = extractChunkableEntries('items', legacyItems)!;
  const planItems = planChunkedWrite('items', extItems.entries, [], [], null, extItems.meta, { getOrder: extItems.getOrder });
  assert.ok(planItems.allChunks.length >= 1);
  for (const ch of planItems.allChunks) {
    assert.ok(ch.estimatedBytes <= CHUNK_MAX_BYTES, `${ch.docId} exceeds CHUNK_MAX_BYTES`);
  }
  const migratedRaw = planToRawDocs('items', planItems, extItems.meta, 2000, 'dev_new');
  const afterMig = reassembleLogicalDocs(migratedRaw, 2000).get('items')!;
  assert.equal(afterMig.isChunked, true);
  assert.equal(Object.keys(afterMig.envelope.value as Record<string, Item>).length, 600);
});

test('per-item merge semantics are preserved when concurrent chunks contain overlapping titles, plus extra profile_p2 chunking', () => {
  const showItem: Item = { id: 'tt0944947', type: 'series', name: 'Game of Thrones', poster: 'p-got' };
  const chunk0Entry: HistoryEntry = {
    item: showItem,
    lastVideoId: 'tt0944947:1:1',
    season: 1,
    episode: 1,
    position: 2800,
    duration: 3600,
    updatedAt: 2000,
    finished: true,
    videos: { 'tt0944947:1:1': { position: 2800, duration: 3600, finished: true, updatedAt: 2000 } },
  };
  const chunk1Entry: HistoryEntry = {
    item: { id: 'tt0944947', type: 'series', name: 'Game of Thrones' },
    lastVideoId: 'tt0944947:1:2',
    season: 1,
    episode: 2,
    position: 900,
    duration: 3600,
    updatedAt: 3000,
    finished: false,
    videos: { 'tt0944947:1:2': { position: 900, duration: 3600, finished: false, updatedAt: 3000 } },
  };

  // Simulate two devices having written the same series into two different chunks
  const rawOverlap = new Map<string, Record<string, unknown>>([
    ['history', { chunked: true, version: 1, chunks: ['history__0', 'history__1'], meta: { clearedAt: 0, deletedVideos: {} }, updatedAt: 3000, deviceId: 'dev_b' }],
    ['history__0', { chunkOf: 'history', index: 0, entries: { tt0944947: chunk0Entry }, hash: 'a', updatedAt: 2000, deviceId: 'dev_a' }],
    ['history__1', { chunkOf: 'history', index: 1, entries: { tt0944947: chunk1Entry }, hash: 'b', updatedAt: 3000, deviceId: 'dev_b' }],
  ]);

  const reassembled = reassembleLogicalDocs(rawOverlap, 4000);
  const h = reassembled.get('history')!.envelope.value as HistoryLedger;
  assert.equal(h.entries.tt0944947.lastVideoId, 'tt0944947:1:2');
  assert.equal(h.entries.tt0944947.item.poster, 'p-got');
  assert.equal(h.entries.tt0944947.videos['tt0944947:1:1'].finished, true);
  assert.equal(h.entries.tt0944947.videos['tt0944947:1:2'].position, 900);

  // Oversized single entry must get its own chunk without looping or dropping
  const hugeEntry = { payload: 'x'.repeat(20_000) };
  const hugePlan = planChunkedWrite('items', { huge: hugeEntry, tiny: { payload: 'a' } }, [], [], null, undefined, { maxBytes: 4000 });
  assert.equal(hugePlan.allChunks.length, 2);
  const allKeys = hugePlan.allChunks.flatMap((c) => Object.keys(c.entries)).sort();
  assert.deepEqual(allKeys, ['huge', 'tiny']);

  // Chunked extra profile (profile_p2) round-trips all inner ledgers cleanly
  const blob: SyncedProfileBlob = {
    myList: { tt1: { item: { id: 'tt1', type: 'movie', name: 'A' }, deleted: false, updatedAt: 1000, order: 1000 } },
    history: { entries: { tt0944947: chunk0Entry }, clearedAt: 500, deletedVideos: {} },
    watchLog: { 'tt1|2026-12-01': { entry: { date: '2026-12-01', at: 1000, itemId: 'tt1', videoId: 'tt1', type: 'movie', name: 'A' }, deleted: false, updatedAt: 1000 } },
    ratings: { tt1: { value: 2, updatedAt: 1000 } },
    items: { tt1: { id: 'tt1', type: 'movie', name: 'A', poster: 'p1' } },
    seriesPrefs: { tt0944947: { audioLang: 'en', updatedAt: 1000 } },
    prefs: { lang: 'en', subtitleSize: 1.2 },
    prefsUpdatedAt: 1500,
  };
  const extProf = extractChunkableEntries('profile_p2', blob, 2000)!;
  const planProf = planChunkedWrite('profile_p2', extProf.entries, [], [], null, extProf.meta, { maxBytes: 1200, getOrder: extProf.getOrder });
  assert.ok(planProf.allChunks.length >= 2);
  const rawProf = planToRawDocs('profile_p2', planProf, extProf.meta, 2000, 'dev_pc');
  const rebuiltBlob = reassembleLogicalDocs(rawProf, 2000).get('profile_p2')!.envelope.value as SyncedProfileBlob;
  assert.equal(rebuiltBlob.prefs.lang, 'en');
  assert.equal(rebuiltBlob.history.clearedAt, 500);
  assert.equal(rebuiltBlob.history.entries.tt0944947.lastVideoId, 'tt0944947:1:1');
  assert.equal(rebuiltBlob.ratings.tt1.value, 2);
  assert.equal(rebuiltBlob.myList.tt1.item?.name, 'A');
  assert.equal(rebuiltBlob.items.tt1.poster, 'p1');
});

test('cancelling a pairing code deletes pairs/{code} cleanly across active, in-flight, replacement, expiry, and error paths', async () => {
  const docs = new Map<string, Record<string, unknown>>();
  const deleted: string[] = [];
  const subs = new Map<string, { onData: (d: Record<string, unknown> | null) => void; onError: (e: Error) => void; active: boolean }>();
  const pendingHistory: Array<string | null> = [];
  const codes = ['AAA222', 'BBB333', 'CCC444', 'DDD555', 'EEE666', 'FFF777'];
  let codeIdx = 0;
  let createGate: (() => void) | null = null;
  let timerCb: (() => void) | null = null;

  const mgr = createPairingManager({
    ensureAnonUid: async () => 'anon_1',
    getDeviceMeta: () => ({ name: 'Android TV', type: 'tv' }),
    docExists: async (code) => docs.has(code),
    createDoc: async (code, payload) => {
      if (createGate) {
        const release = createGate;
        createGate = null;
        await new Promise<void>((resolve) => {
          const orig = release;
          createGate = () => { orig(); resolve(); };
        });
      }
      docs.set(code, payload as unknown as Record<string, unknown>);
    },
    deleteDoc: async (code) => {
      deleted.push(code);
      docs.delete(code);
    },
    subscribe: (code, onData, onError) => {
      const entry = { onData, onError, active: true };
      subs.set(code, entry);
      return () => { entry.active = false; };
    },
    onPendingCodeChanged: (p) => pendingHistory.push(p ? p.code : null),
    generateCode: () => codes[codeIdx++],
    setTimer: (fn) => { timerCb = fn; return 1; },
    clearTimer: () => { timerCb = null; },
  });

  // 1) Normal cancel deletes pairs/{code} and unsubscribes; duplicate cancel only deletes once
  const s1 = await mgr.start();
  assert.equal(s1.code, 'AAA222');
  assert.equal(docs.has('AAA222'), true);
  assert.equal(subs.get('AAA222')?.active, true);
  await s1.cancel();
  await s1.cancel();
  assert.equal(docs.has('AAA222'), false);
  assert.equal(subs.get('AAA222')?.active, false);
  assert.deepEqual(deleted, ['AAA222']);

  // 2) Starting a new code replaces and deletes the previous active code
  const s2 = await mgr.start();
  assert.equal(s2.code, 'BBB333');
  assert.equal(docs.has('BBB333'), true);
  const s3 = await mgr.start();
  assert.equal(s3.code, 'CCC444');
  assert.equal(docs.has('BBB333'), false);
  assert.equal(docs.has('CCC444'), true);

  // 3) Expiry deletes pairs/{code} and invokes onExpired
  let expiredCalled = false;
  const s4 = await mgr.start({ onExpired: () => { expiredCalled = true; } });
  assert.equal(s4.code, 'DDD555');
  assert.equal(docs.has('CCC444'), false);
  assert.ok(timerCb);
  timerCb!();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(expiredCalled, true);
  assert.equal(docs.has('DDD555'), false);

  // 4) In-flight cancel (e.g. React StrictMode double-mount or fast Cancel click during setDoc) STILL deletes pairs/{code}!
  let gateRelease!: () => void;
  const gateReady = new Promise<void>((r) => { gateRelease = r; });
  createGate = () => gateRelease();
  const inflightPromise = mgr.start();
  // Wait a microtask so createDoc is now awaiting the gate
  await new Promise((r) => setTimeout(r, 0));
  const cancelPromise = mgr.cancelActive();
  // Release createDoc -> it finishes writing EEE666, immediately sees cancellation, and deletes EEE666!
  const releaseNow = createGate!;
  createGate = null;
  releaseNow();
  await gateReady;
  await assert.rejects(inflightPromise, (err: any) => err?.code === 'PAIR_CANCELLED');
  await cancelPromise;
  assert.equal(docs.has('EEE666'), false, 'in-flight cancelled pairs/{code} must be deleted immediately');
  assert.ok(deleted.includes('EEE666'));

  // 5) Listener error cleans up and deletes pairs/{code}
  let gotErr = false;
  const s6 = await mgr.start({ onError: () => { gotErr = true; } });
  assert.equal(s6.code, 'FFF777');
  subs.get('FFF777')!.onError(new Error('network'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(gotErr, true);
  assert.equal(docs.has('FFF777'), false);
  assert.equal(pendingHistory[pendingHistory.length - 1], null);
});
