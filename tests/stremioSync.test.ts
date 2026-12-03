import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStremioLibraryItem,
  extractSyncAddonUrls,
  hasUserAddons,
  mergeAddonDescriptorsForPush,
  mergeStremioLibrary,
  mergeStremioLikes,
  parseStremioTime,
  ratingToStremioLikeStatus,
  type LocalSyncMeta,
  type StremioAddonDescriptor,
} from '../src/api/stremioAccount.ts';
import { createBackend, type Resp } from '../src/core/backend.ts';
import { OPENSUBTITLES_ADDON } from '../src/store.ts';
import type { HistoryEntry, Item, Rating } from '../src/types.ts';

test('extractSyncAddonUrls keeps order, skips local/system addons and normalizes stremio://', () => {
  const remote: StremioAddonDescriptor[] = [
    { transportUrl: 'http://127.0.0.1:11470/local-addon/manifest.json', manifest: { id: 'org.stremio.local', name: 'Local' } },
    { transportUrl: 'https://personal.example/manifest.json', manifest: { id: 'custom.personal', name: 'Personal' } },
    { transportUrl: 'https://foo.example/manifest.json', manifest: { id: 'local', name: 'Local 2' } },
    { transportUrl: 'stremio://opensubtitles-v3.strem.io/manifest.json', manifest: { id: 'org.stremio.opensubtitlesv3' } },
    { transportUrl: 'https://personal.example/manifest.json', manifest: { id: 'custom.personal', name: 'Personal dup' } },
    { transportUrl: 'http://localhost:11470/manifest.json', manifest: { id: 'custom.localhost' } },
  ];
  assert.deepEqual(extractSyncAddonUrls(remote), [
    'https://personal.example/manifest.json',
    'https://opensubtitles-v3.strem.io/manifest.json',
  ]);
});

test('mergeAddonDescriptorsForPush builds full descriptors and preserves skipped system addons', () => {
  const prevRemote: StremioAddonDescriptor[] = [
    { transportUrl: 'http://127.0.0.1:11470/local-addon/manifest.json', manifest: { id: 'org.stremio.local' }, flags: { official: true, protected: true } },
    { transportUrl: 'https://a.example/manifest.json', manifest: { id: 'a.addon', version: '1.0' }, flags: { official: false } },
  ];
  const pushed = mergeAddonDescriptorsForPush(
    ['https://a.example/manifest.json', 'https://b.example/manifest.json'],
    {
      'https://a.example/manifest.json': { id: 'a.addon', version: '1.1', resources: ['stream'] },
      'https://b.example/manifest.json': { id: 'b.addon', version: '2.0', resources: ['catalog'] },
    },
    prevRemote,
  );
  assert.equal(pushed.length, 3);
  assert.equal(pushed[0].transportUrl, 'https://a.example/manifest.json');
  assert.equal(pushed[0].manifest.version, '1.1');
  assert.deepEqual(pushed[0].flags, { official: false });
  assert.equal(pushed[1].transportUrl, 'https://b.example/manifest.json');
  assert.equal(pushed[1].manifest.id, 'b.addon');
  assert.equal(pushed[2].manifest.id, 'org.stremio.local');
});

test('mergeStremioLibrary merges saved items and newer remote progress (ms -> sec)', () => {
  const remote = [
    {
      _id: 'tt0137523',
      type: 'movie',
      name: 'Fight Club',
      removed: false,
      temp: false,
      _ctime: '2026-01-01T10:00:00.000Z',
      _mtime: '2026-05-01T12:00:00.000Z',
      poster: 'https://images.metahub.space/poster/small/tt0137523/img',
      state: {
        lastWatched: '2026-05-01T11:55:00.000Z',
        timeOffset: 1800_000,
        duration: 8340_000,
        timesWatched: 0,
        flaggedWatched: 0,
        video_id: 'tt0137523',
        watched: null,
        noNotif: false,
      },
    },
    {
      // Wrapped .d format with nanosecond timestamps, series episode progress
      __id: 'tt9813792',
      _mtime: '2026-06-29T17:40:31.181218370Z',
      d: {
        _id: 'tt9813792',
        type: 'series',
        name: 'From',
        removed: true,
        temp: true,
        _ctime: '2026-05-22T09:21:11.225Z',
        _mtime: '2026-06-29T17:40:31.181218370Z',
        state: {
          lastWatched: '2026-06-29T17:40:27.433393476Z',
          timeOffset: 600_000,
          duration: 3000_000,
          timesWatched: 0,
          flaggedWatched: 0,
          video_id: 'tt9813792:2:5',
          watched: 'tt9813792:2:5:20:abc',
          noNotif: false,
        },
      },
    },
  ];

  const res = mergeStremioLibrary({ myList: [], history: {}, items: {}, syncMeta: {} }, remote);
  assert.equal(res.myList.length, 1);
  assert.equal(res.myList[0].id, 'tt0137523');
  assert.equal(res.myList[0].poster, 'https://images.metahub.space/poster/medium/tt0137523/img');

  assert.equal(res.history['tt0137523'].position, 1800);
  assert.equal(res.history['tt0137523'].duration, 8340);
  assert.equal(res.history['tt0137523'].finished, false);

  assert.equal(res.history['tt9813792'].lastVideoId, 'tt9813792:2:5');
  assert.equal(res.history['tt9813792'].season, 2);
  assert.equal(res.history['tt9813792'].episode, 5);
  assert.equal(res.history['tt9813792'].position, 600);
  assert.equal(res.syncMeta['tt9813792'].watchedField, 'tt9813792:2:5:20:abc');
});

test('mergeStremioLibrary conflict resolution: newer _mtime wins in both directions', () => {
  const older = Date.parse('2026-05-01T10:00:00.000Z');
  const newer = Date.parse('2026-05-10T10:00:00.000Z');

  const movieA: Item = { id: 'tt0000001', imdbId: 'tt0000001', type: 'movie', name: 'סרט א׳' };
  const movieB: Item = { id: 'tt0000002', imdbId: 'tt0000002', type: 'movie', name: 'סרט ב׳' };
  const movieC: Item = { id: 'tt0000003', imdbId: 'tt0000003', type: 'movie', name: 'סרט ג׳' };

  const localHistory: Record<string, HistoryEntry> = {
    // Local progress on A is NEWER than remote -> local must win and queue staleOnRemote
    tt0000001: {
      item: movieA,
      lastVideoId: 'tt0000001',
      position: 2400,
      duration: 6000,
      updatedAt: newer,
      finished: false,
      videos: { tt0000001: { position: 2400, duration: 6000, finished: false, updatedAt: newer } },
    },
    // Local progress on B is OLDER than remote -> remote must win while preserving Hebrew title
    tt0000002: {
      item: movieB,
      lastVideoId: 'tt0000002',
      position: 300,
      duration: 6000,
      updatedAt: older,
      finished: false,
      videos: { tt0000002: { position: 300, duration: 6000, finished: false, updatedAt: older } },
    },
  };

  const syncMeta: Record<string, LocalSyncMeta> = {
    tt0000001: { mtime: newer, inListAt: newer, removedLocally: true }, // removed locally more recently
    tt0000003: { mtime: older, inListAt: older, removedLocally: false }, // removed remotely more recently
  };

  const remote = [
    // A: remote still has it in library and older progress -> local removal & progress win
    {
      _id: 'tt0000001', type: 'movie', name: 'Movie A', removed: false, temp: false,
      _mtime: new Date(older).toISOString(),
      state: { lastWatched: new Date(older).toISOString(), timeOffset: 600_000, duration: 6000_000, timesWatched: 0, flaggedWatched: 0, video_id: 'tt0000001' },
    },
    // B: remote has newer progress -> remote wins, local Hebrew name preserved
    {
      _id: 'tt0000002', type: 'movie', name: 'Movie B', removed: false, temp: false,
      _mtime: new Date(newer).toISOString(),
      state: { lastWatched: new Date(newer).toISOString(), timeOffset: 4200_000, duration: 6000_000, timesWatched: 0, flaggedWatched: 0, video_id: 'tt0000002' },
    },
    // C: remote explicitly removed more recently -> removed from local myList
    {
      _id: 'tt0000003', type: 'movie', name: 'Movie C', removed: true, temp: false,
      _mtime: new Date(newer).toISOString(),
      state: { lastWatched: '', timeOffset: 0, duration: 0, timesWatched: 0, flaggedWatched: 0, video_id: null },
    },
  ];

  const res = mergeStremioLibrary(
    { myList: [movieC], history: localHistory, items: { tt0000001: movieA, tt0000002: movieB, tt0000003: movieC }, syncMeta },
    remote,
  );

  // A: local removal + local progress win
  assert.equal(res.myList.some((x) => x.id === 'tt0000001'), false);
  assert.equal(res.history['tt0000001'].position, 2400);
  assert.ok(res.staleOnRemote.includes('tt0000001'));

  // B: remote newer progress + list add win, Hebrew title kept
  assert.equal(res.myList.some((x) => x.id === 'tt0000002'), true);
  assert.equal(res.history['tt0000002'].position, 4200);
  assert.equal(res.history['tt0000002'].item.name, 'סרט ב׳');

  // C: remote newer explicit removal removes from local myList
  assert.equal(res.myList.some((x) => x.id === 'tt0000003'), false);
});

test('mergeStremioLibrary avoids duplicating tmdb-keyed items that share an imdbId', () => {
  const localItem: Item = { id: 'tmdb:movie:550', imdbId: 'tt0137523', type: 'movie', name: 'מועדון קרב' };
  const res = mergeStremioLibrary(
    { myList: [localItem], history: {}, items: { 'tmdb:movie:550': localItem }, syncMeta: {} },
    [{ _id: 'tt0137523', type: 'movie', name: 'Fight Club', removed: false, temp: false, _mtime: '2026-06-01T00:00:00.000Z', state: {} }],
  );
  assert.equal(res.myList.length, 1);
  assert.equal(res.myList[0].id, 'tmdb:movie:550');
  assert.equal(res.myList[0].name, 'מועדון קרב');
});

test('buildStremioLibraryItem formats ms timestamps, flags and skips non-IMDb items', () => {
  const now = Date.parse('2026-07-01T12:00:00.000Z');
  const movie: Item = { id: 'tt0133093', imdbId: 'tt0133093', type: 'movie', name: 'המטריקס', originalName: 'The Matrix' };
  const hist: HistoryEntry = {
    item: movie,
    lastVideoId: 'tt0133093',
    position: 900,
    duration: 8160,
    updatedAt: now - 1000,
    finished: false,
    videos: { tt0133093: { position: 900, duration: 8160, finished: false, updatedAt: now - 1000 } },
  };
  const payload = buildStremioLibraryItem({
    item: movie,
    inMyList: true,
    history: hist,
    prevMeta: { mtime: now - 5000, ctime: '2025-01-01T00:00:00.000Z', watchedField: 'bitfield-1', overallTimeWatched: 2_000_000 },
    now,
  });
  assert.ok(payload);
  assert.equal(payload._id, 'tt0133093');
  assert.equal(payload.removed, false);
  assert.equal(payload.temp, false);
  assert.equal(payload._ctime, '2025-01-01T00:00:00.000Z');
  assert.equal(payload._mtime, '2026-07-01T12:00:00.000Z');
  assert.equal(payload.state.timeOffset, 900_000);
  assert.equal(payload.state.duration, 8_160_000);
  assert.equal(payload.state.overallTimeWatched, 2_000_000);
  assert.equal(payload.state.watched, 'bitfield-1');

  const torrentOnly: Item = { id: 'torrent:abc123', type: 'movie', name: 'Local Torrent' };
  assert.equal(buildStremioLibraryItem({ item: torrentOnly, inMyList: true }), null);
});

test('mergeStremioLikes maps loved/liked, preserves local dislikes, and clears unliked synced items', () => {
  const localRatings: Record<string, Rating> = { tt1111111: -1, tt2222222: 1 };
  const merged = mergeStremioLikes(
    localRatings,
    {},
    [
      { id: 'tt3333333', status: 'loved', type: 'movie', name: 'Dune' },
      { id: 'tt3333333', status: 'liked', type: 'movie', name: 'Dune' },
      { id: 'tt4444444', status: 'liked', type: 'series', name: 'Severance' },
    ],
    { tt2222222: 1 },
  );
  assert.equal(merged.ratings['tt1111111'], -1);
  assert.equal(merged.ratings['tt2222222'], undefined);
  assert.equal(merged.ratings['tt3333333'], 2);
  assert.equal(merged.ratings['tt4444444'], 1);
  assert.equal(merged.items['tt4444444'].type, 'series');

  assert.equal(ratingToStremioLikeStatus(2), 'loved');
  assert.equal(ratingToStremioLikeStatus(1), 'liked');
  assert.equal(ratingToStremioLikeStatus(-1), null);
  assert.equal(ratingToStremioLikeStatus(undefined), null);
});

test('parseStremioTime and hasUserAddons edge cases', () => {
  assert.equal(parseStremioTime(''), 0);
  assert.equal(parseStremioTime('1970-01-01T00:00:00.000Z'), 0);
  assert.equal(parseStremioTime('2026-06-29T17:40:31.181218370Z'), Date.parse('2026-06-29T17:40:31.181Z'));
  assert.equal(hasUserAddons([]), false);
  assert.equal(hasUserAddons([OPENSUBTITLES_ADDON]), false);
  assert.equal(hasUserAddons([OPENSUBTITLES_ADDON, 'https://custom.example/manifest.json']), true);
});

test('backend exposes /api/stremio-api, /api/stremio-likes and /api/stremio-like-send safely', async () => {
  const calls: { url: string; method?: string; body?: string }[] = [];
  const fakeResp = (body: unknown, status = 200): Resp => ({
    ok: status >= 200 && status < 300,
    status,
    contentType: 'application/json',
    header: () => null,
    bytes: async () => new TextEncoder().encode(JSON.stringify(body)),
    json: async () => body,
  });

  const backend = createBackend({
    fetch: async (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body });
      if (url === 'https://api.strem.io/api/getUser') return fakeResp({ result: { email: 'u@example.com' } });
      if (url.includes('getAddonKey') && url.includes('addon=loved')) return fakeResp({ key: 'k-loved' });
      if (url.includes('getAddonKey') && url.includes('addon=liked')) return fakeResp({ key: 'k-liked' });
      if (url.includes('/catalog/movie/stremio-loved-movie.json')) return fakeResp({ metas: [{ id: 'tt0133093', name: 'The Matrix' }] });
      if (url.includes('/catalog/')) return fakeResp({ metas: [] });
      if (url === 'https://likes.stremio.com/api/send') return fakeResp({ ok: true });
      return fakeResp({}, 404);
    },
    load: async () => null,
    save: () => {},
  });

  // Disallowed method rejected
  const bad = await backend.handle('/api/stremio-api', new URLSearchParams(), {
    method: 'POST',
    body: JSON.stringify({ method: 'deleteAccount', payload: {} }),
  });
  assert.equal(bad?.status, 400);

  // Allowed method proxied
  const userRes = await backend.handle('/api/stremio-api', new URLSearchParams(), {
    method: 'POST',
    body: JSON.stringify({ method: 'getUser', payload: { type: 'GetUser', authKey: 'tok' } }),
  });
  assert.equal(userRes?.status, 200);
  assert.deepEqual(JSON.parse(String(userRes?.body)), { result: { email: 'u@example.com' } });

  // Likes read
  const likesRes = await backend.handle('/api/stremio-likes', new URLSearchParams(), {
    method: 'POST',
    body: JSON.stringify({ authKey: 'tok' }),
  });
  assert.equal(likesRes?.status, 200);
  const likesJson = JSON.parse(String(likesRes?.body));
  assert.equal(likesJson.ratings.length, 1);
  assert.equal(likesJson.ratings[0].id, 'tt0133093');
  assert.equal(likesJson.ratings[0].status, 'loved');

  // Like send
  const sendRes = await backend.handle('/api/stremio-like-send', new URLSearchParams(), {
    method: 'POST',
    body: JSON.stringify({ authToken: 'tok', mediaId: 'tt0133093', mediaType: 'movie', status: 'loved' }),
  });
  assert.equal(sendRes?.status, 200);
  const lastCall = calls[calls.length - 1];
  assert.equal(lastCall.url, 'https://likes.stremio.com/api/send');
  assert.deepEqual(JSON.parse(lastCall.body || '{}'), {
    authToken: 'tok',
    mediaId: 'tt0133093',
    mediaType: 'movie',
    status: 'loved',
  });
});
