import { Capacitor } from '@capacitor/core';
import { fixHebrewLine } from '../core/subtitles';
import { cinemaNow, noDigitalYet, onlyInCinemas } from '../lib/release';
import { cacheQualityGate, isProbedClip, qualityGateDecision, qualityGateReason, type QualityGateReason } from '../lib/qualityGate';
import '../components/qualityGate.css';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type RefObject } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import Hls from 'hls.js';
import { getMetaCore, hebrewNames, seasonEpisodes } from '../api/meta';
import { cinemetaMeta, cinemetaSearch } from '../api/cinemeta';
import { tmdbLocalize } from '../api/tmdb';
import { activeRdKey, getStreams, getSubtitles, warmStreams } from '../api/addons';
import { isLazyRdUrl, resolveSingleLazyStream, resolveTopCandidates } from '../api/sources';
import { useSeasonArt } from '../api/seasonArt';
import {
  debridPlaceholderKind, isDebridPlaceholder, isDebridPlaceholderUrl,
  isHardVideoProbe, isLikelyHardVideo, sameDebridAccount, isRdCached, isUncachedRd, isUndecodableCodec, likelyUnsupportedAudio,
  parseStream, pickAltAudioStreams, rankStreams, shouldTranscodeVideoToH264,
  type AltAudioOption, type AudioContainerHint, type VideoProbeInfo,
} from '../lib/streams';
import {
  badStreams, beginRemuxClock, checkPlayable, chooseBestProbedCandidate, demoteBad,
  evaluateSilence, formatQualityBadge, hasCueDurationMismatch, hasEmbeddedEngSub,
  judgeProbe, markBad, markGood, preferGood, nextBetter, nextSmoothSource, pickProbeCandidates,
  releaseFilename, scoreSubtitlesForRelease, settleRemuxClock, streamKey, streamReleaseId,
  syncStorageKey,
  type ProbeLike, type ProbedCandidate, type RemuxClock, type SilenceWindow,
} from '../lib/failover';
import { engineStreamFor } from '../api/addons';
import { chaptersToSkips, episodeEndPlan, fetchSkipTimes, type Chapter, type SkipTimes } from '../lib/skipTimes';
import { align, alignTimingCandidate, applyAlignment, worthApplying, pickTimingShift, type Alignment } from '../lib/subsync';
import {
  getState, toggleMyList, mergePlayedRanges, parseRuntimeSeconds, recordProgress,
  seriesAudio, seriesAudioLang, setSeriesAudio, setSeriesAudioLang, setSeriesSub,
  setSubPos, updateSettings, useStore, useSubPos,
} from '../store';
import {
  addonSubLabel, audioTrackLabel, filterAudioMenu, hasCjkOrKana, hasHebrew, isAltAudioChecked,
  isAudioTrackChecked, isCommentaryAudio, isDubMatch, isDubSub, isSignsSub, isSparseSub,
  mergeNativeAudioTracks, normLang, orderSubs, pickAppTitle, pickImmediateSub,
  shouldKeepCurrentSub, shouldSwitchToEmbedded, titleOriginalLang, type AudioTrackItem,
} from '../lib/subs';
import { evaluateFrameDrops, playbackTime, playbackDuration, type FrameDropWindow } from '../lib/playerTime';
import {
  consumeSwitchToast, createLoadBudget, exhaustLoadBudget, hasRealProgress,
  isBudgetExpired, markFirstFrame, onCopyChanged, recordAutoSwitch, recordTorrentPoll,
  remainingBudgetMs, setBudgetPaused, startLoadBudget, type LoadBudget,
} from '../lib/loadBudget';
import { useT, useLang } from '../i18n';
import type { Cue, Episode, Kind, Meta, StreamInfo, SubtitleTrack } from '../types';
import { back, navigate, titleHref, watchHref } from '../router';
import {
  IconAudio, IconBack, IconCheck, IconExitFull, IconForward, IconFull, IconHD, IconMore, IconMute, IconNext, IconPause, IconPlay, IconRewind,
  IconSpeed, IconSubs, IconVolume, IconAlert, IconPuzzle, IconStack, IconX,
} from '../components/Icons';
import { SourcesSheet, takePick } from '../components/Sources';
import { PartyPanel, Reactions, IconPeople } from '../components/Party';
import { EngineStats } from '../components/EngineStats';
import { askDebridClip } from '../lib/debridClip';
import { addStall, stallsTooOften, steadierCopy, type Stall } from '../lib/stalls';
import { LoadingScreen } from '../components/LoadingScreen';
import { enterImmersive, exitImmersive } from '../lib/immersive';
import { bestSpeechShift, canHear, isAudioTapped, lastSpeechDebug, listenForSpeech, relayUrl, releaseAudioTap, setHeard } from '../lib/audioSync';
import { SubtitleMenu } from '../components/SubtitleMenu';
import { getProgress, openTorrent, saveProgress, sourceOf } from '../lib/torrents';
import { broadcast, onPartyMessage, partyName, useParty, getParty } from '../lib/party';
import { toast } from '../components/ui';
import { api, runMode } from '../api/backendClient';
import { getFranchise, fItemName, type FItem } from '../api/franchise';
import { useAutoTranslate } from '../lib/autoTranslate';
import { isTV, restoreTvFocus, setTvPlayerViewport } from '../lib/tvnav';
import { cuesToVtt, isNativeNetworkError, nativeErrorPositionSec, nativePlayerSupported, playNative, unloadWebVideo } from '../lib/nativePlayer';

type Menu = null | 'subs' | 'audio' | 'quality' | 'speed' | 'party' | 'engine' | 'episodes' | 'more';

interface ProbeAudio {
  commentary?: boolean;
  index: number;
  lang?: string;
  title?: string;
  codec?: string;
  default?: boolean;
}

type ProbeData = Omit<ProbeLike, 'video' | 'audio' | 'subtitles'> & {
  video?: VideoProbeInfo;
  audio?: ProbeAudio[];
  subtitles?: { index: number; lang?: string; title?: string; codec?: string; forced?: boolean; hearing_impaired?: boolean }[];
  chapters?: Chapter[];
};

interface RemuxState {
  active: boolean;
  url: string;
  audioIdx: number;
  start: number;
  reason: 'none' | 'codec' | 'track' | 'video';
  prevAudioIdx: number;
  videoH264: boolean;
}

const DEBRID_RETRY_MS = 15000;
const DEBRID_MAX_WAIT_MS = 90 * 1000;

function videoHasBuffer(el: HTMLVideoElement | null): boolean {
  if (!el) return false;
  if (el.readyState >= 2) return true;
  for (let i = 0; i < (el.buffered?.length || 0); i++) {
    if (el.buffered.end(i) > el.buffered.start(i)) return true;
  }
  return false;
}

interface FfmpegCapabilities {
  ok: boolean;
  h264Encoder: string | null;
}

let ffmpegPromise: Promise<FfmpegCapabilities> | null = null;
function checkFfmpegInfo(): Promise<FfmpegCapabilities> {
  if (runMode !== 'server') return Promise.resolve({ ok: false, h264Encoder: null });
  return (ffmpegPromise ??= fetch('./api/ffmpeg')
    .then((r) => (r.ok ? r.json() : { ok: false, h264Encoder: null }))
    .then((j) => ({
      ok: !!j?.ok,
      h264Encoder: typeof j?.h264Encoder === 'string' && j.h264Encoder ? j.h264Encoder : null,
    }))
    .catch(() => ({ ok: false, h264Encoder: null })));
}

function mergeOnlineSubs(prev: SubtitleTrack[] | null, added: SubtitleTrack[]): SubtitleTrack[] {
  const map = new Map<string, SubtitleTrack>();
  for (const s of [...(prev || []), ...added]) {
    if (s.lang !== 'heb' && s.lang !== 'eng') continue;
    const key = s.url || s.id;
    const old = map.get(key);
    if (!old || (s.synced && !old.synced) || s.score > old.score) map.set(key, s);
  }
  return [...map.values()].sort((a, b) => Number(b.synced) - Number(a.synced) || b.score - a.score);
}

function titleTokens(s: string): Set<string> {
  return new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2));
}

function titlesClose(a: string, b: string): boolean {
  const ta = titleTokens(a), tb = titleTokens(b);
  if (!ta.size || !tb.size) return false;
  let inter = 0;
  ta.forEach((w) => { if (tb.has(w)) inter++; });
  return inter / Math.min(ta.size, tb.size) >= 0.6;
}

async function fetchWizdomSubs(imdbId: string, season?: number, episode?: number): Promise<SubtitleTrack[]> {
  if (!/^tt\d+$/.test(imdbId)) return [];
  const qs = season !== undefined && episode !== undefined ? `&season=${season}&episode=${episode}` : '';
  try {
    const r = await api(`/api/wizdom?imdb=${encodeURIComponent(imdbId)}${qs}`);
    if (!r.ok) return [];
    const list = await r.json();
    if (!Array.isArray(list)) return [];
    return list.filter((x: any) => x?.url).map((x: any, idx: number) => ({
      id: String(x.id || `wizdom-${imdbId}-${idx}`),
      lang: 'heb',
      url: String(x.url),
      label: x.release ? `Wizdom · ${x.release}` : 'Wizdom',
      synced: false,
      score: 40,
    }));
  } catch { return []; }
}

async function fetchWizdomImdbByTitle(enTitle: string, year?: string): Promise<string[]> {
  const q = enTitle.trim();
  if (!q) return [];
  try {
    const u = `https://wizdom.xyz/api/search?action=by_name&query=${encodeURIComponent(q)}`;
    const r = await api(`/api/fetch?url=${encodeURIComponent(u)}&ttl=3600`);
    if (!r.ok) return [];
    const list = await r.json();
    if (!Array.isArray(list)) return [];
    const yNum = year ? Number(year.slice(0, 4)) : 0;
    const ids: string[] = [];
    for (const item of list) {
      const imdb = String(item?.imdb || item?.imdb_id || '');
      if (!/^tt\d+$/.test(imdb) || ids.includes(imdb)) continue;
      const candTitle = String(item?.title_en || item?.title || '');
      const candYear = Number(String(item?.year || '').slice(0, 4)) || 0;
      if (candTitle && !titlesClose(q, candTitle)) continue;
      if (yNum && candYear && Math.abs(yNum - candYear) > 2) continue;
      ids.push(imdb);
      if (ids.length >= 2) break;
    }
    return ids;
  } catch { return []; }
}

function mergeOrigSubs(prev: SubtitleTrack[], added: SubtitleTrack[], origLang?: string): SubtitleTrack[] {
  const want = normLang(origLang);
  const map = new Map<string, SubtitleTrack>();
  for (const s of [...prev, ...added]) {
    if (s.lang === 'heb' || s.lang === 'eng') continue;
    const code = normLang(s.lang, s.label);
    if (!code || code === 'he' || code === 'en') continue;
    if (want && code !== want) continue;
    const key = s.url || s.id;
    const old = map.get(key);
    if (!old || (s.synced && !old.synced) || s.score > old.score) map.set(key, { ...s, lang: code });
  }
  return [...map.values()].sort((a, b) => Number(b.synced) - Number(a.synced) || b.score - a.score);
}

/** Picks ordered source tracks for automatic Hebrew translation: best English track first, else original-language track. */
export function pickAutoTranslateCandidates(opts: {
  target?: 'he' | 'en';
  allSubTracks: SubtitleTrack[] | null;
  origSubTracks: SubtitleTrack[];
  audio: string;
  origLang?: string;
  activeTrack?: SubtitleTrack | null;
  failedIds?: ReadonlySet<string>;
  sparseIds?: ReadonlySet<string>;
}): SubtitleTrack[] {
  const failed = opts.failedIds || new Set<string>();
  const sparse = opts.sparseIds || new Set<string>();
  const seen = new Set<string>();
  const out: SubtitleTrack[] = [];
  const push = (t?: SubtitleTrack | null) => {
    if (!t || normLang(t.lang) === (opts.target || 'he') || seen.has(t.id)) return;
    seen.add(t.id);
    out.push(t);
  };

  const rankPool = (pool: SubtitleTrack[]) => {
    const usable = pool.filter((s) => !failed.has(s.id) && !sparse.has(s.id));
    const fallback = pool.filter((s) => failed.has(s.id) || sparse.has(s.id));
    const sortGroup = (group: SubtitleTrack[]) => {
      const ordered = orderSubs(group, opts.audio);
      const onlineFull = ordered.filter((s) => !s.embedded && !isSignsSub(s));
      const embFull = ordered.filter((s) => s.embedded && !isSignsSub(s));
      const signs = ordered.filter((s) => isSignsSub(s));
      return [...onlineFull, ...embFull, ...signs];
    };
    return [...sortGroup(usable), ...sortGroup(fallback)];
  };

  if (opts.activeTrack && opts.activeTrack.lang === 'eng' && !isSignsSub(opts.activeTrack)
    && !failed.has(opts.activeTrack.id) && !sparse.has(opts.activeTrack.id)) {
    push(opts.activeTrack);
  }
  const engTracks = (opts.allSubTracks || []).filter((s) => s.lang === (opts.target === 'en' ? 'heb' : 'eng'));
  for (const s of rankPool(engTracks)) push(s);

  const wantOrig = normLang(opts.origLang);
  const origPool = opts.origSubTracks.filter((s) => {
    const code = normLang(s.lang, s.label);
    if (!code || code === 'he' || code === 'en') return false;
    return wantOrig ? code === wantOrig : true;
  });
  for (const s of rankPool(origPool)) push(s);

  return out;
}

/** Computes the object-fit: contain picture rectangle of a video element relative to its host container. */
export function computePictureRect(
  box: { left: number; top: number; width: number; height: number },
  host: { left: number; top: number },
  videoWidth: number,
  videoHeight: number,
  fill = false,
): { left: number; top: number; width: number; height: number } | null {
  if (!Number.isFinite(box.width) || !Number.isFinite(box.height) || box.width <= 0 || box.height <= 0) return null;
  // 'fill' crops the picture to cover the screen, so the visible picture is the whole box.
  const hasNatural = videoWidth > 0 && videoHeight > 0 && !fill;
  const scale = hasNatural ? Math.min(box.width / videoWidth, box.height / videoHeight) : 1;
  const width = hasNatural ? videoWidth * scale : box.width;
  const height = hasNatural ? videoHeight * scale : box.height;
  return {
    left: Math.round((box.left - host.left + (box.width - width) / 2) * 100) / 100,
    top: Math.round((box.top - host.top + (box.height - height) / 2) * 100) / 100,
    width: Math.round(width * 100) / 100,
    height: Math.round(height * 100) / 100,
  };
}

/** True only on mobile phones (never desktop PC or Android TV), independent of current portrait/landscape rotation. */
export function isPhoneDevice(env?: {
  isTv?: boolean;
  userAgent?: string;
  coarsePointer?: boolean;
  maxTouchPoints?: number;
  shortSide?: number;
}): boolean {
  const tv = env?.isTv ?? (typeof document !== 'undefined' && (document.documentElement.classList.contains('tv') || isTV()));
  if (tv) return false;
  const ua = env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (/\b(iPhone|iPod|Windows Phone)\b/i.test(ua)) return true;
  if (/\bAndroid\b/i.test(ua) && /\bMobile\b/i.test(ua)) return true;
  const coarse = env?.coarsePointer ?? (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
  const touchPts = env?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);
  const shortSide = env?.shortSide ?? (typeof window !== 'undefined'
    ? Math.min(window.innerWidth || Infinity, window.innerHeight || Infinity, typeof screen !== 'undefined' ? screen.width || Infinity : Infinity, typeof screen !== 'undefined' ? screen.height || Infinity : Infinity)
    : Infinity);
  return (coarse || touchPts > 0) && Number.isFinite(shortSide) && shortSide > 0 && shortSide <= 600;
}

const isRdLink = (s: Pick<StreamInfo, 'name' | 'title' | 'url' | 'torrentId'>): boolean =>
  !s.torrentId && (isRdCached(s) || isUncachedRd(s) || /real-debrid\.com/i.test(s.url || ''));

/** True on phones, coarse-pointer tablets, and compact non-TV viewports; never on TV or standard desktop. */
export function isPhonePlayer(env?: {
  isTv?: boolean;
  userAgent?: string;
  coarsePointer?: boolean;
  maxTouchPoints?: number;
  shortSide?: number;
  width?: number;
  height?: number;
}): boolean {
  const tv = env?.isTv ?? (typeof document !== 'undefined' && (document.documentElement.classList.contains('tv') || isTV()));
  if (tv) return false;
  if (isPhoneDevice(env)) return true;
  const coarse = env?.coarsePointer ?? (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
  if (coarse) return true;
  const w = env?.width ?? (typeof window !== 'undefined' ? window.innerWidth : Infinity);
  const h = env?.height ?? (typeof window !== 'undefined' ? window.innerHeight : Infinity);
  if (w > 0 && w <= 760) return true;
  if (h > 0 && h <= 540 && w > h) return true;
  return false;
}

async function requestPhoneImmersive(el: HTMLElement | null): Promise<boolean> {
  let ok = false;
  if (el && !document.fullscreenElement && !(document as any).webkitFullscreenElement) {
    try {
      if (typeof el.requestFullscreen === 'function') {
        try {
          await el.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
        } catch {
          await el.requestFullscreen();
        }
        ok = true;
      } else if (typeof (el as any).webkitRequestFullscreen === 'function') {
        await (el as any).webkitRequestFullscreen();
        ok = true;
      }
    } catch { /* fullscreen may require user gesture or be disallowed */ }
  }
  try {
    const orient = typeof screen !== 'undefined' ? (screen.orientation as any) : null;
    if (orient && typeof orient.lock === 'function') {
      await orient.lock('landscape');
      ok = true;
    }
  } catch { /* orientation lock is best-effort on browsers/webviews */ }
  return ok;
}

function exitPhoneImmersive(): void {
  try {
    const orient = typeof screen !== 'undefined' ? (screen.orientation as any) : null;
    orient?.unlock?.();
  } catch { /* ignore */ }
  try {
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch(() => {});
    } else if ((document as any).webkitFullscreenElement && typeof (document as any).webkitExitFullscreen === 'function') {
      (document as any).webkitExitFullscreen();
    }
  } catch { /* ignore */ }
}

const NO_CUES: Cue[] = [];

/** Transparent 1x1 poster so Android WebView never paints its default giant gray play-circle poster before video loads. */
export const BLANK_VIDEO_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

async function fetchOpenSubtitlesV3(type: Kind, imdbVideoId: string, origLang?: string): Promise<SubtitleTrack[]> {
  if (!imdbVideoId.startsWith('tt')) return [];
  try {
    const u = `https://opensubtitles-v3.strem.io/subtitles/${type}/${encodeURIComponent(imdbVideoId)}.json`;
    const r = await api(`/api/fetch?url=${encodeURIComponent(u)}&ttl=3600`);
    if (!r.ok) return [];
    const j = await r.json();
    const subs = Array.isArray(j?.subtitles) ? j.subtitles : [];
    const wantOrig = normLang(origLang);
    const mapLang = (l: string) => {
      const c = l.toLowerCase();
      if (c === 'heb' || c === 'he') return 'heb';
      if (c === 'eng' || c === 'en') return 'eng';
      const n = normLang(c);
      if (wantOrig && n && n === wantOrig && n !== 'he' && n !== 'en') return n;
      return '';
    };
    return subs
      .map((s: any, idx: number) => ({
        id: `osv3-${s.id || idx}`,
        lang: mapLang(String(s.lang || '')),
        url: String(s.url || ''),
        label: addonSubLabel(s, 'OpenSubtitles'),
        synced: s.m === 'h' || s.hashMatch === true,
        score: 20,
        ...(s.forced ? { forced: true } : {}),
      }))
      .filter((s: SubtitleTrack) => s.url && !!s.lang);
  } catch { return []; }
}

/** Streams /api/subextract WebVTT progressively so the first minutes show immediately while extraction continues. */
async function streamEmbeddedVtt(
  url: string,
  lang: string,
  parentSignal: AbortSignal,
  onProgress: (cues: Cue[]) => void,
): Promise<Cue[]> {
  const req = new AbortController();
  const stop = () => req.abort();
  parentSignal.addEventListener('abort', stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const armTimer = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => req.abort(), ms);
  };
  armTimer(15000); // startup timeout until first chunk/cue arrives
  try {
    const r = await fetch(url, { signal: req.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (!r.body || typeof r.body.getReader !== 'function') {
      const { subtitleCues } = await import('../core/subtitles');
      const list = subtitleCues(new Uint8Array(await r.arrayBuffer()), lang);
      if (!list.length) throw new Error('empty cues');
      onProgress(list);
      return list;
    }
    const { createProgressiveVttParser } = await import('../core/subtitles');
    const parser = createProgressiveVttParser(lang);
    const decoder = new TextDecoder('utf-8');
    const reader = r.body.getReader();
    const acc: Cue[] = [];
    let lastEmit = 0;
    let firstCueSeen = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      armTimer(firstCueSeen ? 30000 : 15000);
      const added = parser.push(decoder.decode(value, { stream: true }));
      if (added.length) {
        acc.push(...added);
        if (!firstCueSeen) {
          firstCueSeen = true;
          armTimer(30000);
        }
        const now = Date.now();
        if (!lastEmit || now - lastEmit >= 700) {
          lastEmit = now;
          onProgress([...acc].sort((a, b) => a.s - b.s));
        }
      }
    }
    const tail = parser.push(decoder.decode()) .concat(parser.flush());
    if (tail.length) acc.push(...tail);
    acc.sort((a, b) => a.s - b.s);
    if (!acc.length) throw new Error('empty cues');
    onProgress(acc);
    return acc;
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', stop);
  }
}

function fmt(s: number) {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0');
}

function findCue(cues: Cue[], t: number) {
  let lo = 0, hi = cues.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].s <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const out: string[] = [];
  for (let i = idx; i >= 0 && i > idx - 4; i--) if (cues[i].e > t && cues[i].s <= t) out.unshift(cues[i].t);
  return out.join('\n');
}

function formatCueHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;(\/?)(i|b|u)\s*&gt;/gi, (_, c, tag) => `<${c}${tag.toLowerCase()}>`)
    .replace(/&lt;\/?[a-z][^&]*?&gt;|\{\\[^}]*\}/gi, '');
}

/** Cue-boundary timers + timeupdate safety sync: no per-frame work and zero Player renders. */
const SubtitleOverlay = memo(function SubtitleOverlay({
  videoRef, cues, offset, rtl, autoTranslated, playing, remuxGen, getTime, onDragChange, fill = false,
}: {
  fill?: boolean;
  videoRef: RefObject<HTMLVideoElement>;
  cues: Cue[];
  offset: number;
  rtl: boolean;
  autoTranslated?: boolean;
  playing: boolean;
  remuxGen: number;
  getTime: () => number;
  onDragChange: (active: boolean) => void;
}) {
  const [cueText, setCueText] = useState('');
  const [picture, setPicture] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const position = useSubPos();
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ y: number; pos: number; height: number; pointer: number } | null>(null);
  const lastRef = useRef('');
  const boundaries = useMemo(
    () => [...new Set(cues.flatMap((c) => [c.s, c.e]))].sort((a, b) => a - b),
    [cues],
  );

  useEffect(() => {
    const el = videoRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    let rafId = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    // object-fit: contain leaves letterbox/pillarbox space outside the picture.
    const measure = () => {
      const next = computePictureRect(
        el.getBoundingClientRect(),
        parent.getBoundingClientRect(),
        el.videoWidth,
        el.videoHeight,
        fill,
      );
      if (!next) return;
      setPicture((prev) => (
        prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height
          ? prev
          : next
      ));
    };
    const scheduleSettle = () => {
      measure();
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
      while (timers.length) clearTimeout(timers.pop());
      timers.push(setTimeout(measure, 120), setTimeout(measure, 350));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(parent);
    el.addEventListener('loadedmetadata', measure);
    el.addEventListener('loadeddata', measure);
    el.addEventListener('resize', measure);
    window.addEventListener('resize', scheduleSettle);
    window.addEventListener('orientationchange', scheduleSettle);
    document.addEventListener('fullscreenchange', scheduleSettle);
    document.addEventListener('webkitfullscreenchange', scheduleSettle);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', scheduleSettle);
    vv?.addEventListener('scroll', measure);
    const orient = typeof screen !== 'undefined' ? screen.orientation : undefined;
    orient?.addEventListener?.('change', scheduleSettle);
    measure();
    return () => {
      cancelAnimationFrame(rafId);
      while (timers.length) clearTimeout(timers.pop());
      observer.disconnect();
      el.removeEventListener('loadedmetadata', measure);
      el.removeEventListener('loadeddata', measure);
      el.removeEventListener('resize', measure);
      window.removeEventListener('resize', scheduleSettle);
      window.removeEventListener('orientationchange', scheduleSettle);
      document.removeEventListener('fullscreenchange', scheduleSettle);
      document.removeEventListener('webkitfullscreenchange', scheduleSettle);
      vv?.removeEventListener('resize', scheduleSettle);
      vv?.removeEventListener('scroll', measure);
      orient?.removeEventListener?.('change', scheduleSettle);
    };
  }, [videoRef, fill, remuxGen]);

  useEffect(() => {
    const el = videoRef.current;
    if (!cues.length || !el) {
      lastRef.current = '';
      setCueText('');
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      const now = getTime() - offset;
      const text = findCue(cues, now);
      if (text !== lastRef.current) {
        lastRef.current = text;
        setCueText(text);
      }
      if (!el.paused && !el.seeking && el.readyState >= 2) {
        let lo = 0, hi = boundaries.length;
        while (lo < hi) { const mid = (lo + hi) >>> 1; if (boundaries[mid] <= now) lo = mid + 1; else hi = mid; }
        if (lo < boundaries.length) timer = setTimeout(update, Math.max(16, (boundaries[lo] - now) * 1000 / (el.playbackRate || 1) + 5));
      }
    };

    // Always evaluate immediately (covers remux origin settle, paused seeks, sync nudges, and new cue loads).
    update();
    const events = ['seeked', 'playing', 'canplay', 'pause', 'waiting', 'ratechange', 'loadedmetadata', 'timeupdate'];
    events.forEach((event) => el.addEventListener(event, update));
    return () => {
      clearTimeout(timer);
      events.forEach((event) => el.removeEventListener(event, update));
    };
  }, [videoRef, cues, boundaries, offset, playing, remuxGen, getTime]);

  if (!cueText && !dragging) return null;
  const effectiveRtl = rtl && (!autoTranslated || hasHebrew(cueText));
  const viewportStyle: CSSProperties = {
    ...(picture.width > 0 && picture.height > 0 ? picture : { inset: 0 }),
    ['--sub-bottom' as any]: `${position}%`,
  };
  return (
    <div className="subtitle-viewport" style={viewportStyle}>
    <div className={`subtitle-layer ${dragging ? 'sub-dragging' : ''}`} dir={effectiveRtl ? 'rtl' : 'ltr'}>
      {dragging ? <div className="sub-position-guide">{Math.round(position)}%</div> : null}
      <div className="sub-wrap"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation(); e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, pos: position, height: Math.max(1, picture.height), pointer: e.pointerId };
          onDragChange(true);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.pointer !== e.pointerId) return;
          e.stopPropagation();
          setSubPos(Math.max(2, Math.min(30, d.pos + (d.y - e.clientY) / d.height * 100)));
        }}
        onPointerUp={(e) => { e.stopPropagation(); drag.current = null; setDragging(false); onDragChange(false); }}
        onPointerCancel={() => { drag.current = null; setDragging(false); onDragChange(false); }}
        onLostPointerCapture={() => { drag.current = null; setDragging(false); onDragChange(false); }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => { e.stopPropagation(); setSubPos(8); }}>
        {/* every line finds its own direction, with Hebrew punctuation put back at the end of the sentence
            whatever the source (online file, embedded track, translation) */}
        <span dangerouslySetInnerHTML={{ __html: formatCueHtml(cueText.split(String.fromCharCode(10)).map(fixHebrewLine).join(String.fromCharCode(10))) }} />
      </div>
    </div>
    </div>
  );
});

const IconRestart = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

const START_OVER_CHIP_MS = 8000;

/** Normalizes probed chapters and returns them only when the file has at least 2 real chapters. */
export function normalizeChapters(chapters: readonly Chapter[] | undefined, duration: number): Chapter[] {
  if (!chapters?.length || !Number.isFinite(duration) || duration <= 0) return [];
  const valid: Chapter[] = [];
  for (const c of chapters) {
    if (!c || !Number.isFinite(c.start) || c.start < 0 || c.start >= duration - 1) continue;
    const rawEnd = Number.isFinite(c.end) && c.end > c.start ? c.end : duration;
    const end = Math.min(duration, rawEnd);
    if (end - c.start < 1) continue;
    valid.push({ start: c.start, end, title: typeof c.title === 'string' ? c.title.trim() : '' });
  }
  valid.sort((a, b) => a.start - b.start);
  const dedup: Chapter[] = [];
  for (const c of valid) {
    const prev = dedup[dedup.length - 1];
    if (prev && c.start - prev.start < 1) {
      if (!prev.title && c.title) prev.title = c.title;
      if (c.end > prev.end) prev.end = c.end;
    } else {
      dedup.push({ ...c });
    }
  }
  return dedup.length >= 2 ? dedup : [];
}

/** Chapter boundary tick ratios inside (0, 1) for the seek bar; empty when < 2 real chapters. */
export function computeChapterTicks(
  chapters: readonly Chapter[] | undefined,
  duration: number,
): Array<{ time: number; ratio: number; title: string }> {
  const list = normalizeChapters(chapters, duration);
  if (list.length < 2) return [];
  // a film cut into 'Chapter 1', 'Chapter 2'… every few minutes says nothing: only named chapters get a mark,
  // and never a crowd of them
  const GENERIC_CHAPTER = /^(?:(?:chapter|chapitre|cap[ií]tulo|kapitel|capitolo|hoofdstuk|rozdzia[lł]|ch\.?|פרק|глава|scene|part)\s*)?[#.\-\s]*\d{1,3}$|^\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?$/i;
  const named = list.filter((c) => c.title && !GENERIC_CHAPTER.test(c.title.trim()));
  if (named.length < 1 || named.length > 12) return [];
  const out: Array<{ time: number; ratio: number; title: string }> = [];
  for (const c of named) {
    if (c.start <= 1 || c.start >= duration - 1) continue;
    const ratio = c.start / duration;
    if (ratio > 0 && ratio < 1) out.push({ time: c.start, ratio, title: c.title });
  }
  return out;
}

/** Active chapter at `time` (for hover / seek preview); null when < 2 real chapters or outside chapters. */
export function chapterAtTime(
  chapters: readonly Chapter[] | undefined,
  time: number,
  duration: number,
): { chapter: Chapter; index: number } | null {
  const list = normalizeChapters(chapters, duration);
  if (list.length < 2 || !Number.isFinite(time)) return null;
  const t = Math.max(0, Math.min(duration, time));
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].start <= t + 0.05) idx = i;
    else break;
  }
  if (idx < 0) return null;
  const cur = list[idx];
  if (t > cur.end + 0.5) return null;
  return { chapter: cur, index: idx };
}

/** Previous (-1) or next (+1) chapter jump target; prev restarts current chapter if > restartThresholdSec in. */
export function chapterJumpTarget(
  chapters: readonly Chapter[] | undefined,
  currentTime: number,
  duration: number,
  dir: -1 | 1,
  restartThresholdSec = 3,
): { chapter: Chapter; index: number } | null {
  const list = normalizeChapters(chapters, duration);
  if (list.length < 2 || !Number.isFinite(currentTime)) return null;
  const now = Math.max(0, Math.min(duration, currentTime));
  if (dir === 1) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].start > now + 0.5) return { chapter: list[i], index: i };
    }
    return null;
  }
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].start <= now + 0.5) idx = i;
    else break;
  }
  if (idx < 0) return null;
  if (now - list[idx].start > restartThresholdSec) return { chapter: list[idx], index: idx };
  if (idx > 0) return { chapter: list[idx - 1], index: idx - 1 };
  return now > list[0].start + 0.5 ? { chapter: list[0], index: 0 } : null;
}

/** True when the watch hash explicitly asked to start from 0:00 (?start=0). */
export function parseStartOverParam(hash: string): boolean {
  const q = hash.indexOf('?');
  if (q < 0) return false;
  return new URLSearchParams(hash.slice(q + 1)).get('start') === '0';
}

/** Computes automatic resume position in seconds, honoring explicit Start over (?start=0). */
export function resolveResumeStartSec(opts: {
  savedPos?: number;
  finished?: boolean;
  duration?: number;
  forceStartOver?: boolean;
  isDirect?: boolean;
}): number {
  if (opts.forceStartOver || opts.finished) return 0;
  const pos = opts.savedPos ?? 0;
  if (!Number.isFinite(pos) || pos <= 30) return 0;
  if (opts.isDirect && opts.duration && opts.duration > 0 && pos / opts.duration >= 0.95) return 0;
  return Math.max(0, pos - 3);
}

/** True when the player should show the brief 'Start over' chip after an automatic resume. */
export function shouldOfferPlayerStartOver(opts: { autoResumedSec: number; forceStartOver?: boolean }): boolean {
  return !opts.forceStartOver && Number.isFinite(opts.autoResumedSec) && opts.autoResumedSec > 0;
}

/** Isolated progress bar driven by DOM refs + GPU transforms (zero Player re-renders on timeupdate). */
const ProgressBar = memo(function ProgressBar({
  videoRef, dur, idle, remuxStartRef, remuxGen, getTime, onSeek, onDragPreview, onDragChange, chapters,
}: {
  videoRef: RefObject<HTMLVideoElement>;
  dur: number;
  idle: boolean;
  remuxStartRef: MutableRefObject<number>;
  remuxGen: number;
  getTime: () => number;
  onSeek: (t: number) => void;
  onDragPreview: (t: number | null) => void;
  onDragChange?: (active: boolean) => void;
  chapters?: Chapter[];
}) {
  const bar = useRef<HTMLDivElement>(null);
  const bufEl = useRef<HTMLDivElement>(null);
  const playedEl = useRef<HTMLDivElement>(null);
  const knobEl = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const idleRef = useRef(idle);
  idleRef.current = idle;
  const durRef = useRef(dur);
  durRef.current = dur;
  const [hover, setHover] = useState<{ x: number; w: number; t: number } | null>(null);
  const ticks = useMemo(() => computeChapterTicks(chapters, dur), [chapters, dur]);

  const paintRatio = useCallback((playR: number, bufR?: number) => {
    const p = Math.max(0, Math.min(1, playR));
    if (playedEl.current) playedEl.current.style.transform = `scaleX(${p})`;
    if (knobEl.current) knobEl.current.style.transform = `translateX(${p * 100}%)`;
    if (bufR !== undefined && bufEl.current) {
      bufEl.current.style.transform = `scaleX(${Math.max(0, Math.min(1, bufR))})`;
    }
  }, []);

  const sync = useCallback(() => {
    if (draggingRef.current || idleRef.current) return;
    const el = videoRef.current;
    const d = durRef.current;
    if (!el || !d) { paintRatio(0, 0); return; }
    const start = remuxStartRef.current;
    const t = getTime();
    const buf = el.buffered.length ? start + el.buffered.end(el.buffered.length - 1) : t;
    paintRatio(t / d, buf / d);
  }, [videoRef, remuxStartRef, paintRatio, getTime]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.addEventListener('timeupdate', sync);
    el.addEventListener('progress', sync);
    el.addEventListener('seeked', sync);
    el.addEventListener('loadedmetadata', sync);
    el.addEventListener('durationchange', sync);
    sync();
    return () => {
      el.removeEventListener('timeupdate', sync);
      el.removeEventListener('progress', sync);
      el.removeEventListener('seeked', sync);
      el.removeEventListener('loadedmetadata', sync);
      el.removeEventListener('durationchange', sync);
    };
  }, [videoRef, sync, remuxGen]);

  useEffect(() => {
    if (!idle) sync();
  }, [idle, dur, remuxGen, sync]);

  const posFromEvent = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    const w = Math.max(1, r.width);
    const x = Math.max(0, Math.min(1, (clientX - r.left) / w));
    return { x: x * w, w, r: x, t: x * (durRef.current || 0) };
  };

  const onBarDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    draggingRef.current = true;
    setDragging(true);
    onDragChange?.(true);
    const p = posFromEvent(e.clientX);
    setHover({ x: p.x, w: p.w, t: p.t });
    paintRatio(p.r);
    onDragPreview(p.t);
  };
  const onBarMove = (e: React.PointerEvent) => {
    const p = posFromEvent(e.clientX);
    setHover({ x: p.x, w: p.w, t: p.t });
    if (draggingRef.current) {
      paintRatio(p.r);
      onDragPreview(p.t);
    }
  };
  const onBarUp = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    onDragChange?.(false);
    if (e.pointerType === 'touch') setHover(null);
    onDragPreview(null);
    const p = posFromEvent(e.clientX);
    paintRatio(p.r);
    onSeek(p.t);
  };
  const onBarCancel = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    onDragChange?.(false);
    setHover(null);
    onDragPreview(null);
  };

  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const hoverHit = hover && dur ? chapterAtTime(chapters, hover.t, dur) : null;
  const hoverTitle = hoverHit?.chapter.title || '';
  const hoverPad = hover ? Math.min(hover.w / 2, hoverTitle ? 110 : 36) : 0;
  const hoverLeft = hover ? Math.max(hoverPad, Math.min(hover.w - hoverPad, hover.x)) : 0;
  return (
    <div
      className={`pl-progress ${dragging ? 'drag' : ''}`}
      ref={bar}
      tabIndex={isTv ? 0 : undefined}
      role={isTv ? 'slider' : undefined}
      aria-label={isTv ? 'Seek' : undefined}
      onPointerDown={onBarDown}
      onPointerMove={onBarMove}
      onPointerUp={onBarUp}
      onPointerCancel={onBarCancel}
      onPointerLeave={() => { if (!draggingRef.current) setHover(null); }}
    >
      <div className="pl-rail">
        <div className="pl-buf" ref={bufEl} />
        <div className="pl-played" ref={playedEl} />
        {ticks.map((tk) => (
          <span key={tk.time} className="pl-ch-tick" style={{ left: `${tk.ratio * 100}%` }} aria-hidden="true" />
        ))}
        <div className="pl-knob-track" ref={knobEl}><div className="pl-knob" /></div>
      </div>
      {hover && dur ? (
        <div className="pl-hover-time" style={{ left: hoverLeft }}>
          {hoverTitle ? <span className="pl-hover-ch" dir="auto">{hoverTitle}</span> : null}
          <span>{fmt(hover.t)}</span>
        </div>
      ) : null}
    </div>
  );
});

/** Isolated clock readout driven directly via textContent ref. */
const TimeDisplay = memo(function TimeDisplay({
  videoRef, dur, idle, getTime, remuxGen, previewSetterRef, mode = 'combined',
}: {
  videoRef: RefObject<HTMLVideoElement>;
  dur: number;
  idle: boolean;
  getTime: () => number;
  remuxGen: number;
  previewSetterRef: MutableRefObject<(t: number | null) => void>;
  mode?: 'combined' | 'current';
}) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const idleRef = useRef(idle);
  idleRef.current = idle;
  const durRef = useRef(dur);
  durRef.current = dur;
  const previewRef = useRef<number | null>(null);

  const paint = useCallback((t: number) => {
    const cur = fmt(playbackTime(t, 0, null, durRef.current));
    const text = mode === 'current' ? cur : `${cur} / ${fmt(durRef.current)}`;
    if (spanRef.current && spanRef.current.textContent !== text) spanRef.current.textContent = text;
  }, [mode]);

  const sync = useCallback(() => {
    if (idleRef.current && previewRef.current === null) return;
    const t = previewRef.current !== null ? previewRef.current : getTime();
    paint(t);
  }, [getTime, paint]);

  useEffect(() => {
    previewSetterRef.current = (t: number | null) => {
      previewRef.current = t;
      if (t !== null) paint(t); else sync();
    };
  }, [previewSetterRef, paint, sync]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.addEventListener('timeupdate', sync);
    el.addEventListener('seeked', sync);
    el.addEventListener('loadedmetadata', sync);
    el.addEventListener('durationchange', sync);
    sync();
    return () => {
      el.removeEventListener('timeupdate', sync);
      el.removeEventListener('seeked', sync);
      el.removeEventListener('loadedmetadata', sync);
      el.removeEventListener('durationchange', sync);
    };
  }, [videoRef, sync, remuxGen]);

  useEffect(() => {
    if (!idle) sync();
  }, [idle, dur, remuxGen, sync]);

  return <span className={mode === 'current' ? 'pl-time pl-time-cur' : 'pl-time'} ref={spanRef}>{mode === 'current' ? '0:00' : `0:00 / ${fmt(dur)}`}</span>;
});

/** Polls video position once per second ONLY while the BitTorrent stats menu is open. */
const EngineStatsBridge = memo(function EngineStatsBridge({
  torrentId, getTime, dur,
}: {
  torrentId: string;
  getTime: () => number;
  dur: number;
}) {
  const [pos, setPos] = useState(getTime);
  useEffect(() => {
    const id = setInterval(() => setPos(getTime()), 1000);
    return () => clearInterval(id);
  }, [getTime]);
  return <EngineStats torrentId={torrentId} position={pos} duration={dur} />;
});

export interface DirectPlay { url: string; name: string; torrentId?: string }

/** Mounted only while open; history updates never re-render the video or its controls. */
const EpisodePanel = memo(function EpisodePanel({ meta, videoId, season, onChoose, onClose }: {
  meta: Meta; videoId: string; season: number; onChoose: (ep: Episode) => void; onClose: () => void;
}) {
  const t = useT();
  const history = useStore((s) => s.history[meta.id]);
  const seasons = [...new Set([...(meta.seasons || []), ...(meta.episodes || []).map((e) => e.season), season])].sort((a, b) => a - b);
  const [selected, setSelected] = useState(season);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setEpisodes([]);
    seasonEpisodes(meta, selected).then((eps) => { if (live) setEpisodes(eps.sort((a, b) => a.episode - b.episode)); })
      .catch(() => { if (live) setEpisodes((meta.episodes || []).filter((e) => e.season === selected)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [meta, selected]);
  const today = new Date().toISOString().slice(0, 10);
  return <section aria-label={t('episodes')}>
    <div className="pl-episodes-head">
      <h4>{t('episodes')}</h4>
      <button className="icon-btn" onClick={onClose} aria-label={t('back')}><IconX /></button>
    </div>
    <select autoFocus aria-label={t('season')} value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
      {seasons.map((s) => <option key={s} value={s}>{t('season')} {s}</option>)}
    </select>
    {loading ? <p role="status">{t('loading')}</p> : !episodes.length ? <p>{t('episodes')} · 0</p> : episodes.map((ep) => {
      const progress = history?.videos[ep.id];
      const ratio = progress?.finished ? 1 : progress?.duration ? Math.min(1, progress.position / progress.duration) : 0;
      const upcoming = !!ep.released && ep.released.slice(0, 10) > today;
      return <button key={ep.id} className={`pl-episode ${ep.id === videoId ? 'current' : ''}`} aria-current={ep.id === videoId ? 'true' : undefined} disabled={upcoming} onClick={() => onChoose(ep)}>
        <span className="pl-episode-thumb">
          {ep.thumbnail ? <img src={ep.thumbnail} loading="lazy" alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : <IconPlay />}
          {ratio > 0 ? <progress max={1} value={ratio} aria-label={t('watched')} /> : null}
        </span>
        <span><small>{t('episode')} {ep.episode}{progress?.finished ? ' ✓' : ''}</small><b dir="auto">{ep.title || `${t('episode')} ${ep.episode}`}</b>{upcoming ? <small>{ep.released?.slice(0, 10)}</small> : null}</span>
      </button>;
    })}
  </section>;
});

/** Subscribes to subtitle position only while the menu is open, keeping Player off the drag hot path. */
function SubtitleMenuWithPos(props: Omit<Parameters<typeof SubtitleMenu>[0], 'position'>) {
  const position = useSubPos();
  return <SubtitleMenu {...props} position={position} />;
}

export function Player({ type, id, videoId, direct }: { type: Kind; id: string; videoId: string; direct?: DirectPlay }) {
  const t = useT();
  const lang = useLang();
  const settings = useStore((s) => s.settings);
  const wrap = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [videoKey, setVideoKey] = useState(0);
  const pendingVideoSrcRef = useRef<{ url: string; time: number; paused?: boolean } | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const [meta, setMeta] = useState<Meta | null>(null);
  const [streams, setStreams] = useState<StreamInfo[] | null>(null);
  const [noAddons, setNoAddons] = useState(false);
  const targetQuality = useRef(getState().settings.defaultQuality || 1080);
  const [syncNote, setSyncNote] = useState<null | { offset: number; ratio: number }>(null);
  const [subErr, setSubErr] = useState<string | null>(null);
  const [torrentOnly, setTorrentOnly] = useState(0);
  const [sourcesFailed, setSourcesFailed] = useState(false);
  const [onlyCinema, setOnlyCinema] = useState(false);
  const [searchNonce, setSearchNonce] = useState(0);
  const [current, commitCurrent] = useState<StreamInfo | null>(null);
  const [qualityGate, setQualityGate] = useState<{ stream: StreamInfo; reason: QualityGateReason } | null>(null);
  const approvedQualityCopy = useRef<string | null>(null);
  const gateSiblings = useRef<StreamInfo[]>([]);
  // the film-level check (too early for a digital copy, untagged or other-film copies in the cinema run)
  const gateOk = useRef<((s: StreamInfo) => boolean) | null>(null);
  // Every transition, including failover and manual picks, crosses this boundary.
  const setCurrent = (stream: StreamInfo | null) => {
    const reason = stream && (qualityGateReason(stream, meta?.name, gateSiblings.current)
      || (gateOk.current && !gateOk.current(stream) ? 'cam' : null));
    // 'Play anyway' counts for the whole visit: when that copy fails the next one plays without asking again
    if (stream && reason && !approvedQualityCopy.current) {
      video.current?.pause();
      hlsRef.current?.destroy();
      video.current?.removeAttribute('src');
      video.current?.load();
      commitCurrent(null);
      setQualityGate({ stream, reason });
      return;
    }
    setQualityGate(null);
    commitCurrent(stream);
  };
  const failedUrlsRef = useRef<string[]>([]);
  const playbackFailuresRef = useRef(new Set<string>());
  // Keys that failed only as Real-Debrid links in this visit: engineFallback still tries them as torrents.
  const rdFailedKeysRef = useRef(new Set<string>());
  const rdPlaybackFailuresRef = useRef(new Set<string>());
  // Last resort before giving up (PC): play the best remaining torrent with the app's own engine, so a
  // copy Real-Debrid does not store never stops playback. Ranked order = most peers / best copy first.
  const engineFallback = useCallback((list: StreamInfo[] | null | undefined, failed: string[]): StreamInfo | null => {
    const bad = badStreams(id);
    // well-shared copies first: the engine is only as fast as the people sharing the file
    const byPeers = [...(list || [])].sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0));
    for (const s of byPeers) {
      const k = streamKey(s);
      if (!s.infoHash || s.torrentId || (bad.includes(k) && !rdFailedKeysRef.current.has(k)) || qualityGateReason(s, meta?.name || '', list || [])) continue;
      // a recording must not stand in for a real copy that did not open: the viewer was told 'only a recording' then
      if (!approvedQualityCopy.current && gateOk.current && !gateOk.current(s)) continue;
      const e = engineStreamFor(s);
      if (e?.url && !failed.includes(e.url)) return e;
    }
    return null;
  }, [id, meta?.name]);
  // wrong copies (foreign audio, tiny picture, wrong length) skipped by themselves, at most 5 times per video
  const autoSwitchRef = useRef(0);
  const manualUrlRef = useRef<string | null>(null);
  const [fatal, setFatal] = useState(false);
  const [debridPreparing, setDebridPreparing] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const placeholderHitRef = useRef(false);
  const debridCandidateRef = useRef<StreamInfo | null>(null);
  const debridSinceRef = useRef(0);
  const debridTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const debridSleepingRef = useRef(false);
  useEffect(() => () => clearTimeout(debridTimerRef.current), []);
  const [ffmpegOk, setFfmpegOk] = useState<boolean | null>(null);
  const ffmpegOkRef = useRef(false);
  const h264EncoderRef = useRef<string | null>(null);
  const videoNeedsH264Ref = useRef(false);
  const dropWindowRef = useRef<FrameDropWindow | null>(null);
  const probeCacheRef = useRef<Map<string, ProbeData>>(new Map());
  const preprobedCheckedRef = useRef<string | null>(null);
  const [probedVideo, setProbedVideo] = useState<VideoProbeInfo | null>(null);
  const [decodedVideo, setDecodedVideo] = useState<{ width: number; height: number } | null>(null);
  const [videoTranscoded, setVideoTranscoded] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [dur, setDur] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('ac-vol') || 1));
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const rateRef = useRef(1);
  rateRef.current = rate;
  const [idle, setIdle] = useState(false);
  const [subtitleDragging, setSubtitleDragging] = useState(false);
  const [barDragging, setBarDragging] = useState(false);
  const [menu, setMenu] = useState<Menu>(null);
  const menuClosedAt = useRef(0);
  const [osd, setOsd] = useState<string | null>(null);
  const osdTimer = useRef<ReturnType<typeof setTimeout>>();
  const flashOsd = useCallback((msg: string) => {
    setOsd(msg);
    clearTimeout(osdTimer.current);
    osdTimer.current = setTimeout(() => setOsd(null), 1000);
  }, []);
  useEffect(() => () => clearTimeout(osdTimer.current), []);

  // TV: synchronously clear CSS zoom BEFORE viewport measurement and hide Android system bars; restore on leave
  useLayoutEffect(() => {
    if (!document.documentElement.classList.contains('tv')) return;
    setTvPlayerViewport(true);
    void enterImmersive({ el: wrap.current, landscape: false });
    return () => {
      setTvPlayerViewport(false);
      void exitImmersive({ portrait: false });
      restoreTvFocus(null, { useLastFocus: !(location.hash || '').startsWith('#/title/') });
    };
  }, []);
  const statusOpen = Boolean((streams && !streams.length && !fatal) || (fatal && !sourcesOpen));
  // Auto-focus the error/empty-sources panel's primary button so TV remote users immediately see a clear focus ring.
  useEffect(() => {
    if (!statusOpen) return;
    const focusStatusBtn = () => {
      const btn = wrap.current?.querySelector<HTMLElement>('.pl-status .btn-primary:not([disabled]), .pl-status button:not([disabled])');
      if (btn && document.activeElement !== btn) btn.focus({ preventScroll: true });
    };
    const raf = requestAnimationFrame(focusStatusBtn);
    const t = window.setTimeout(focusStatusBtn, 80);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [statusOpen, noAddons, fatal]);
  const menuOpenerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!menu) {
      if (document.documentElement.classList.contains('tv') && menuOpenerRef.current && document.contains(menuOpenerRef.current)) {
        menuOpenerRef.current.focus({ preventScroll: true });
      }
      menuOpenerRef.current = null;
      return;
    }
    if (document.documentElement.classList.contains('tv')) {
      const active = document.activeElement as HTMLElement | null;
      if (active && !active.closest('.pl-menu')) menuOpenerRef.current = active;
      const raf = requestAnimationFrame(() => {
        const first = wrap.current?.querySelector<HTMLElement>('.pl-menu .pl-opt, .pl-menu .sm-row, .pl-menu .pl-episode, .pl-menu button:not([disabled]), .pl-menu select');
        first?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('.pl-menu') || el.closest('[data-menu-btn]')) return;
      menuClosedAt.current = Date.now();
      setMenu(null);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [menu]);

  const [fs, setFs] = useState(false);
  const [timingOptions, setTimingOptions] = useState<number[]>([0]);
  const timingOptionsRef = useRef<number[]>([0]);
  timingOptionsRef.current = timingOptions;
  const goodMarkedRef = useRef('');
  const relayRef = useRef<string | null>(null);
  const webSourceAbortRef = useRef<AbortController | null>(null);
  const lastTouchAt = useRef(0);
  // Phones and TVs fill the whole screen by default (any screen shape); a double tap / the button shows the whole picture.
  // phones fill the screen (narrow cinema bars); TVs show the whole picture like any TV app
  // fit (whole picture) by default; the fill button crops to the screen only when asked
  const [fill, setFill] = useState(false);
  const [flash, setFlash] = useState<'play' | 'pause' | null>(null);

  const [subTracks, setSubTracks] = useState<SubtitleTrack[] | null>(null);
  const [embeddedSubs, setEmbeddedSubs] = useState<SubtitleTrack[]>([]);
  const [origOnlineSubs, setOrigOnlineSubs] = useState<SubtitleTrack[]>([]);
  const [origEmbeddedSubs, setOrigEmbeddedSubs] = useState<SubtitleTrack[]>([]);
  const [autoTrEnabled, setAutoTrEnabled] = useState(false);
  const [autoTrTarget, setAutoTrTarget] = useState<'he' | 'en'>('he');
  const [autoTrSoundReady, setAutoTrSoundReady] = useState(false);
  const autoTrEnabledRef = useRef(false);
  autoTrEnabledRef.current = autoTrEnabled;
  const [autoTrSourceTrack, setAutoTrSourceTrack] = useState<SubtitleTrack | null>(null);
  const [autoTrSourceCues, setAutoTrSourceCues] = useState<Cue[] | null>(null);
  const [autoTrSourceLoading, setAutoTrSourceLoading] = useState(false);
  const [autoTrSourceErr, setAutoTrSourceErr] = useState<string | null>(null);
  const [autoTrSourceNonce, setAutoTrSourceNonce] = useState(0);
  const cuesTrackIdRef = useRef<string | null>(null);
  const currentReleaseId = useMemo(() => streamReleaseId(current), [current]);
  const currentReleaseName = useMemo(() => releaseFilename(current), [current]);
  // With no hash-matched subtitle, let the loaded candidates vote on the timing family that fits
  // this copy (see pickTimingShift); used for chosen subtitles and for the auto-translation source.
  const familyAlign = async (cues: Cue[], excludeId: string, load: (t: SubtitleTrack) => Promise<Cue[]>, isLive: () => boolean): Promise<Alignment | null> => {
    // The PC knows the true timing (it reads the copy's built-in subtitle) and stores the shift for
    // this film + copy + subtitle file in the account (ac-sync-* keys sync), so the phone/TV,
    // which cannot read built-in subtitles, reuse it instead of guessing between timing families.
    const shareKey = 'ac-sync-' + `${videoId}|${currentReleaseId || ''}|${excludeId}`.replace(/[^A-Za-z0-9_|-]/g, '_');
    const shared = Number((() => { try { return localStorage.getItem(shareKey); } catch { return null; } })());
    const hasEmbedded = (allSubTracksRef.current || []).some((x) => x.embedded && !isSignsSub(x) && (x.lang === 'eng' || x.lang === 'heb'));
    if (!hasEmbedded && Number.isFinite(shared) && shared !== 0) {
      if (isLive()) {
        speechBaseTimingRef.current = [0];
        setTimingOptions([0]);
      }
      return Math.abs(shared) < 0.01 ? null : { offset: shared, ratio: 1, matched: 999, confidence: 1 };
    }
    const pool = scoreSubtitlesForRelease(
      (allSubTracksRef.current || []).filter((x) => !x.embedded && !isSignsSub(x) && x.id !== excludeId
        && !failedSubsRef.current.has(x.id) && (x.lang === 'eng' || x.lang === 'heb')),
      { releaseName: currentReleaseName, fps: probedVideo?.fps, quality: current?.quality },
    ).slice(0, 4);
    const cands: { cues: Cue[]; release: number; alignment?: Alignment | null }[] = [];
    // A text subtitle inside the file itself (PC: extracted by the local server) matches this copy by
    // definition: the first ~25 s of extraction (dozens of lines) is plenty to vote with top weight.
    const emb = (allSubTracksRef.current || []).find((x) => x.embedded && !isSignsSub(x) && x.id !== excludeId && (x.lang === 'eng' || x.lang === 'heb'));
    if (emb) {
      const cached = embeddedCuesCacheRef.current.get(emb.url);
      let got: Cue[] = cached || [];
      if (!cached) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 12000);
        // ~40 lines are plenty to vote with: stop reading the file once we have them
        got = await streamEmbeddedVtt(emb.url, emb.lang, ctrl.signal, (partial) => { got = partial; if (partial.length >= 40) ctrl.abort(); }).catch(() => got);
        clearTimeout(timer);
      }
      if (got.length >= 25) cands.push({ cues: got, release: 1000 });
    }
    const authoritative = cands.some((c) => c.release >= 1000);
    // candidates load in parallel (order kept)
    const loaded = await Promise.all(pool.map((tr) => load(tr).catch(() => [] as Cue[])));
    pool.forEach((tr, i) => { if (loaded[i].length) cands.push({ cues: loaded[i], release: tr.score }); });
    if (!isLive()) return null;
    for (const c of cands) c.alignment = alignTimingCandidate(cues, c.cues);
    const best = pickTimingShift(cues, cands);
    if (authoritative && (!best || best.ratio === 1)) {
      // 0.001 stands for 'no shift' (a zero offset is not stored or synced)
      try { localStorage.setItem(shareKey, String(best ? best.offset : 0.001)); } catch { /* storage unavailable */ }
    }
    // Every timing family found, relative to what will be on screen, for the 'other timing' button.
    const applied = best ? best.offset : 0;
    const fams = [0];
    for (const c of cands) {
      const a = c.alignment;
      if (!a || a.confidence < 0.3 || a.matched < 25 || a.ratio !== 1) continue;
      const rel = Math.round((a.offset - applied) * 100) / 100;
      if (!fams.some((f) => Math.abs(f - rel) < 0.6)) fams.push(rel);
    }
    speechBaseTimingRef.current = fams;
    setTimingOptions(fams);
    return best;
  };
  const scoredOnlineSubs = useMemo(
    () => (subTracks
      ? scoreSubtitlesForRelease(subTracks, {
          releaseName: currentReleaseName,
          fps: probedVideo?.fps,
          quality: current?.quality,
        })
      : null),
    [subTracks, currentReleaseName, probedVideo?.fps, current?.quality],
  );
  const allSubTracks = useMemo(() => {
    const raw = scoredOnlineSubs ? [...embeddedSubs, ...scoredOnlineSubs] : embeddedSubs.length ? embeddedSubs : null;
    return raw ? raw.filter((s) => s.lang === 'heb' || s.lang === 'eng') : null;
  }, [scoredOnlineSubs, embeddedSubs]);
  const allSubTracksRef = useRef(allSubTracks);
  allSubTracksRef.current = allSubTracks;
  const [subSel, setSubSel] = useState<SubtitleTrack | null>(null);
  const manualSub = useRef<{ key: string; lang: string; trackId?: string } | null>(null);
  const sessionSubLangRef = useRef<string | null>(null);
  const [subRetry, setSubRetry] = useState(0);
  const failedSubsRef = useRef<Set<string>>(new Set());
  const sparseSubsRef = useRef<Set<string>>(new Set());
  const autoFallbackCountRef = useRef(0);
  const localCues = useRef<Cue[]>([]);
  const loadLocalSub = async (file: File) => {
    const { subtitleCues } = await import('../core/subtitles');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isHe = /heb|hebrew|[.]he[.]/i.test(file.name);
    try {
      localCues.current = subtitleCues(bytes, isHe ? 'heb' : '');
      const hebText = localCues.current.some((c) => /[֐-׿]/.test(c.t));
      const track: SubtitleTrack = { id: 'local', lang: isHe || hebText ? 'heb' : 'eng', url: '', label: file.name, synced: false, score: 0 };
      setSubTracks((x) => [track, ...(x || []).filter((y) => y.id !== 'local')]);
      setAutoTrEnabled(false);
      setAutoTrSourceTrack(null);
      setAutoTrSourceCues(null);
      setAutoTrSourceErr(null);
      setAutoTrSourceLoading(false);
      setSubErr(null);
      setSubSel({ ...track });
    } catch {
      toast(t('importUnknownFile'));
    }
  };
  const [cues, setCues] = useState<Cue[]>([]);
  const cuesRef = useRef<Cue[]>([]);
  cuesRef.current = cues;
  const speechBaseCuesRef = useRef<{ id: string; cues: Cue[] } | null>(null);
  const autoTrBaseCuesRef = useRef<{ id: string; cues: Cue[] } | null>(null);
  const speechBaseTimingRef = useRef<number[]>([0]);
  const speechBaseSyncNoteRef = useRef<{ offset: number; ratio: number } | null>(null);
  const audioSyncKey = useRef('');
  const audioStopRef = useRef<(() => void) | null>(null);
  const [subSyncPending, setSubSyncPending] = useState(false);
  const [familyReady, setFamilyReady] = useState(false);
  const cueLanguage = useRef('');
  const embeddedCuesCacheRef = useRef<Map<string, Cue[]>>(new Map());
  const subSelRef = useRef<SubtitleTrack | null>(null);
  subSelRef.current = subSel;
  const [offset, setOffsetState] = useState(0);
  const offsetTrack = autoTrEnabled ? `auto:${autoTrTarget}:${autoTrSourceTrack?.id || ''}` : `${subSel?.lang || ''}:${subSel?.id || ''}:${subSel?.url || ''}`;
  const offsetKey = `${syncStorageKey(videoId)}:track:${encodeURIComponent(currentReleaseId || current?.url || '')}:${encodeURIComponent(offsetTrack)}`;
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(offsetKey));
      setOffsetState(!autoTrEnabled && (subSel?.synced || subSel?.embedded) ? 0 : Number.isFinite(saved) ? saved : 0);
    } catch { setOffsetState(0); }
  }, [offsetKey]);
  const setOffset = useCallback((nextOrFn: number | ((prev: number) => number)) => {
    setOffsetState((prev) => {
      const rawNext = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn;
      const next = Number.isFinite(rawNext) ? Math.round(rawNext * 100) / 100 : 0;
      try {
        if (next === 0) localStorage.removeItem(offsetKey);
        else localStorage.setItem(offsetKey, String(next));
      } catch { /* storage full */ }
      return next;
    });
  }, [offsetKey]);

  const [hlsLevels, setHlsLevels] = useState<{ height: number; i: number }[]>([]);
  const [hlsLevel, setHlsLevel] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<AudioTrackItem[]>([]);
  const [audioTrack, setAudioTrack] = useState(0);
  const origLang = useMemo(() => titleOriginalLang(meta), [meta]);
  const animeTitle = !!meta?.anime || (origLang === 'ja' && (meta?.genres || []).some((g) => /anim/i.test(g)));
  const audioMenu = useMemo(() => filterAudioMenu(audioTracks, audioTrack, origLang, animeTitle), [audioTracks, audioTrack, origLang, animeTitle]);
  const probeTracksRef = useRef<AudioTrackItem[]>([]);
  const probeContainerRef = useRef<AudioContainerHint | undefined>(undefined);
  const probeDoneRef = useRef(false);
  const [probeDoneGen, setProbeDoneGen] = useState(0);
  const probeSettledRef = useRef(false);
  const [probeSettled, setProbeSettled] = useState(false);
  const manualAudioTrackRef = useRef<number | null>(null);
  const probeHasEmbEngRef = useRef(false);
  const probeAudioCountRef = useRef(-1);
  const [probing, setProbing] = useState(false);
  const probingRef = useRef(false);
  const silentStageRef = useRef<'direct' | 'remux' | 'done'>('direct');
  const silentWindowRef = useRef<SilenceWindow | null>(null);
  const onlineSubsRef = useRef<{ url: string; done: boolean; hasEng: boolean; resolve: (() => void) | null; promise: Promise<void> }>({
    url: '', done: false, hasEng: false, resolve: null, promise: Promise.resolve(),
  });
  const [onlineSubsDoneUrl, setOnlineSubsDoneUrl] = useState('');
  const animeExtraPendingRef = useRef(false);
  const [animeExtraDoneGen, setAnimeExtraDoneGen] = useState(0);

  const remuxRef = useRef<RemuxState>({ active: false, url: '', audioIdx: 0, start: 0, reason: 'none', prevAudioIdx: 0, videoH264: false });
  const remuxStartRef = useRef(0);
  const remuxNeedsStart = useRef(false);
  const sourcePending = useRef<number | null>(null);
  const resumeAfterLoad = useRef(false);
  const [remuxGen, setRemuxGen] = useState(0);
  const remuxSeekTimer = useRef<ReturnType<typeof setTimeout>>();
  const pendingSeekRef = useRef<number | null>(null);
  const probedDurRef = useRef(0);
  const knownDurRef = useRef(0);
  const playedRangesRef = useRef<Array<[number, number]>>([]);
  const previewSetterRef = useRef<(t: number | null) => void>(() => {});
  const onDragPreview = useCallback((t: number | null) => previewSetterRef.current(t), []);

  const [nextOpen, setNextOpen] = useState(false);
  const [nextCountdown, setNextCountdown] = useState(30);
  const [nextHint, setNextHint] = useState(false);
  const [firstFrame, setFirstFrame] = useState(false);
  // A title opens ready to watch: the loading screen stays until the subtitles are synced to the sound,
  // so the timing never shifts after you started watching. New title = hold again.
  // PC: playback starts at the first frame; the server reads the sound from the file in the background and
  // the lines stay hidden until synced. Phone app: the film plays silently and
  // faster behind the loading screen while the app listens, then starts over from the right point.
  const silentListen = runMode !== 'server' && !direct && Capacitor.isNativePlatform() && !document.documentElement.classList.contains('tv');
  // PC: no hold. The film starts at the first frame; lines that are not synced yet stay hidden and appear once synced.
  const wantsHold = silentListen && !direct;
  const holdRef = useRef(wantsHold);
  const [holding, setHolding] = useState(holdRef.current);
  const holdFromRef = useRef<number | null>(null);
  const [syncDoneId, setSyncDoneId] = useState<string | null>(null);
  // TV with the native player: 'wait' = the web player only finds a working copy (paused), 'on' = playing natively
  const [nativeMode, setNativeMode] = useState<'off' | 'wait' | 'on'>('off');
  const nativeModeRef = useRef(nativeMode);
  nativeModeRef.current = nativeMode;
  const releaseHold = useCallback(() => {
    if (!holdRef.current) return;
    holdRef.current = false;
    setHolding(false);
    const el = video.current;
    if (!el) return;
    if (silentListen) {
      // back to the start point, normal speed, sound on; listening keeps running while it plays
      el.playbackRate = rateRef.current;
      setHeard(el, true);
      if (holdFromRef.current !== null) {
        el.currentTime = holdFromRef.current;
        holdFromRef.current = null;
      }
    }
    startedAt.current = startedAt.current || Date.now();
    if (el.paused) el.play().catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wantsHold) return;
    holdRef.current = true;
    holdFromRef.current = null;
    setSyncDoneId(null);
    setHolding(true);
  }, [videoId]); // eslint-disable-line react-hooks/exhaustive-deps
  // never stuck: cap phone silent-listen hold at 12 s after first frame; listening continues live
  useEffect(() => {
    if (!holding) return;
    if (fatal) { releaseHold(); return; }
    if (!firstFrame) return;
    const id = window.setTimeout(releaseHold, silentListen ? 12000 : 60000);
    return () => window.clearTimeout(id);
  }, [holding, firstFrame, fatal, releaseHold]);
  const [loadP, setLoadP] = useState(0.25);
  useEffect(() => { setFirstFrame(false); setLoadP(0.25); holdFromRef.current = null; }, [current?.url]);
  const bumpLoad = (el: HTMLVideoElement) => {
    if (firstFrame) return;
    let p = el.readyState >= 1 ? 0.6 : 0.3;
    if (el.buffered.length) {
      const ahead = el.buffered.end(el.buffered.length - 1) - el.currentTime;
      p = Math.max(p, 0.6 + Math.min(1, ahead / 5) * 0.35);
    }
    if (el.readyState >= 3) p = Math.max(p, 0.95);
    setLoadP((x) => Math.max(x, p));
  };
  const lastTap = useRef<{ at: number; zone: 'left' | 'center' | 'right' }>({ at: 0, zone: 'center' });
  const [skipFlash, setSkipFlash] = useState<null | 'back' | 'fwd'>(null);
  const skipFlashTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(skipFlashTimer.current), []);
  const [phoneUi, setPhoneUi] = useState<boolean>(() => isPhonePlayer());
  useEffect(() => {
    const update = () => setPhoneUi(isPhonePlayer());
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    const mqlW = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : null;
    const mqlC = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
    mqlW?.addEventListener?.('change', update);
    mqlC?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      mqlW?.removeEventListener?.('change', update);
      mqlC?.removeEventListener?.('change', update);
    };
  }, []);
  const startAt = useRef(0);
  const savedAt = useRef(0);

  // Check local server ffmpeg availability + H.264 encoder once.
  useEffect(() => {
    let live = true;
    checkFfmpegInfo().then((info) => {
      if (!live) return;
      ffmpegOkRef.current = info.ok;
      h264EncoderRef.current = info.h264Encoder;
      setFfmpegOk(info.ok);
    });
    return () => { live = false; };
  }, []);

  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  useEffect(() => {
    const onVis = () => {
      const hidden = document.visibilityState === 'hidden';
      setPageHidden(hidden);
      if (hidden) {
        dropWindowRef.current = null;
        silentWindowRef.current = null;
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Single pre-first-frame loading budget for this title visit (ignored for direct local torrents, native player, and post-first-frame).
  const loadBudgetRef = useRef<LoadBudget>(createLoadBudget());
  const budgetTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const torrentPollTimerRef = useRef<ReturnType<typeof setInterval>>();
  const streamsVideoRef = useRef('');
  const [budgetExhausted, setBudgetExhausted] = useState(false);
  const [debridRetrying, setDebridRetrying] = useState(false);
  const [rdProblem, setRdProblem] = useState<'account' | 'limit' | 'title' | null>(null);
  const clipAskRef = useRef(0);
  // TV: a copy the web view cannot open is given to the TV's own player before it is thrown away
  const [nativeRescue, setNativeRescue] = useState('');
  const nativeRescued = useRef<string[]>([]);
  const budgetPaused = pageHidden || !!qualityGate || sourcesOpen || debridRetrying || !!nativeRescue;

  const resetLoadBudget = useCallback(() => {
    clearTimeout(budgetTimerRef.current);
    budgetTimerRef.current = undefined;
    clearInterval(torrentPollTimerRef.current);
    torrentPollTimerRef.current = undefined;
    loadBudgetRef.current = createLoadBudget();
    setBudgetExhausted(false);
    setDebridRetrying(false);
    setRdProblem(null);
    setNativeRescue('');
    nativeRescued.current = [];
    clipAskRef.current++;
  }, []);

  const stopLoadBudget = useCallback(() => {
    if (direct || loadBudgetRef.current.done || nativeModeRef.current === 'on') return;
    loadBudgetRef.current = exhaustLoadBudget(loadBudgetRef.current, Date.now());
    clearTimeout(budgetTimerRef.current);
    budgetTimerRef.current = undefined;
    clearInterval(torrentPollTimerRef.current);
    torrentPollTimerRef.current = undefined;
    clearTimeout(debridTimerRef.current);
    debridSleepingRef.current = false;
    debridCandidateRef.current = null;
    debridSinceRef.current = 0;
    setDebridRetrying(false);
    webSourceAbortRef.current?.abort();
    webSourceAbortRef.current = null;
    clearTimeout(remuxSeekTimer.current);
    hlsRef.current?.destroy();
    hlsRef.current = null;
    const el = video.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    probingRef.current = false;
    setProbing(false);
    setDebridPreparing(false);
    setBudgetExhausted(true);
    setFatal(true);
  }, [direct]);

  const showSwitchingToast = useCallback((msg: string) => {
    if (direct) { toast(msg); return; }
    const res = consumeSwitchToast(loadBudgetRef.current);
    loadBudgetRef.current = res.next;
    if (res.show) toast(msg);
  }, [direct]);

  const armBudgetTimer = useCallback(() => {
    clearTimeout(budgetTimerRef.current);
    budgetTimerRef.current = undefined;
    if (direct || nativeModeRef.current === 'on') return;
    const b = loadBudgetRef.current;
    if (!b.started || b.done || b.exhausted || b.paused) return;
    const now = Date.now();
    const progress = { buffered: videoHasBuffer(video.current) };
    if (isBudgetExpired(b, now, progress)) {
      stopLoadBudget();
      return;
    }
    const rem = remainingBudgetMs(b, now, progress);
    if (rem === null) return;
    budgetTimerRef.current = setTimeout(() => {
      const cur = loadBudgetRef.current;
      if (cur.done || cur.exhausted || cur.paused || direct || nativeModeRef.current === 'on') return;
      const tNow = Date.now();
      const prog = { buffered: videoHasBuffer(video.current) };
      if (isBudgetExpired(cur, tNow, prog)) {
        stopLoadBudget();
      } else {
        armBudgetTimer();
      }
    }, Math.max(50, rem));
  }, [direct, stopLoadBudget]);

  useEffect(() => () => {
    clearTimeout(budgetTimerRef.current);
    clearInterval(torrentPollTimerRef.current);
  }, []);

  // Pure black root backdrop + re-layout on orientationchange / resize / visualViewport (fixes Android WebView stale vh/vw).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('player-open');
    const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const prevTheme = themeMeta?.getAttribute('content') ?? null;
    if (themeMeta) themeMeta.setAttribute('content', '#000000');

    let rafId = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const syncViewport = () => {
      const el = wrap.current;
      if (!el) return;
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
      el.style.removeProperty('--player-vw');
      el.style.removeProperty('--player-vh');
      // On TV, CSS width:100% / height:100% fills the full display cleanly without fighting scaled meta viewport
      if (document.documentElement.classList.contains('tv')) return;
      const vv = window.visualViewport;
      const targetW = Math.round(vv && vv.scale === 1 ? vv.width : window.innerWidth);
      const targetH = Math.round(vv && vv.scale === 1 ? vv.height : window.innerHeight);
      if (targetW <= 0 || targetH <= 0) return;
      const rect = el.getBoundingClientRect();
      if (Math.abs(rect.width - targetW) > 4 || Math.abs(rect.height - targetH) > 4) {
        el.style.setProperty('--player-vw', `${targetW}px`);
        el.style.setProperty('--player-vh', `${targetH}px`);
      }
    };
    const onViewportChange = () => {
      syncViewport();
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncViewport);
      while (timers.length) clearTimeout(timers.pop());
      timers.push(setTimeout(syncViewport, 120), setTimeout(syncViewport, 350));
    };

    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    document.addEventListener('fullscreenchange', onViewportChange);
    document.addEventListener('webkitfullscreenchange', onViewportChange);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', onViewportChange);
    vv?.addEventListener('scroll', syncViewport);
    const orient = typeof screen !== 'undefined' ? screen.orientation : undefined;
    orient?.addEventListener?.('change', onViewportChange);
    onViewportChange();

    return () => {
      cancelAnimationFrame(rafId);
      while (timers.length) clearTimeout(timers.pop());
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('orientationchange', onViewportChange);
      document.removeEventListener('fullscreenchange', onViewportChange);
      document.removeEventListener('webkitfullscreenchange', onViewportChange);
      vv?.removeEventListener('resize', onViewportChange);
      vv?.removeEventListener('scroll', syncViewport);
      orient?.removeEventListener?.('change', onViewportChange);
      root.classList.remove('player-open');
      if (themeMeta && prevTheme !== null) themeMeta.setAttribute('content', prevTheme);
    };
  }, []);

  // Phone playback: request fullscreen + landscape orientation lock where allowed; restore on leave/unmount.
  const userExitedFsRef = useRef(false);
  const phoneImmersiveGestureRef = useRef(false);
  useEffect(() => {
    if (!isPhoneDevice()) return;
    userExitedFsRef.current = false;
    phoneImmersiveGestureRef.current = false;
    // Native (new APK): hides Android's status/navigation bars and paints into the notch strip;
    // older APKs and browsers fall back to the Fullscreen API + orientation lock.
    void enterImmersive({ el: wrap.current }).then((ok) => { if (!ok) void requestPhoneImmersive(wrap.current); });
    return () => { void exitImmersive(); exitPhoneImmersive(); };
  }, []);

  // ---------- meta + season art ----------
  useEffect(() => {
    let live = true;
    if (direct) { setMeta({ id, type: 'movie', name: direct.name } as Meta); return () => { live = false; }; }
    getMetaCore(type, id).then((m) => live && setMeta(m)).catch(() => live && setFatal(true));
    return () => { live = false; };
  }, [type, id, lang]);
  // IMDb ids: the stream add-ons are asked at once, while the title info is still loading
  useEffect(() => {
    if (!direct && /^tt\d+/.test(videoId)) void warmStreams(type, videoId);
  }, [type, videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  const imdbId = useMemo(() => meta?.imdbId || (/^tt\d+$/.test(id) ? id : undefined), [meta?.imdbId, id]);
  const anime = !!meta?.anime || (origLang === 'ja' && (meta?.genres || []).some((g) => /anim/i.test(g)));
  const [locTitles, setLocTitles] = useState<{ key: string; he?: string; en?: string }>({ key: '' });
  useEffect(() => {
    if (!meta || direct) return;
    const key = `${id}|${lang}`;
    const needHe = lang === 'he' && !hasHebrew(meta.name) && !!imdbId;
    const needEn = hasCjkOrKana(meta.name) || hasHebrew(meta.name) || anime || origLang === 'ja';
    if (!needHe && !needEn) {
      setLocTitles({ key });
      return;
    }
    let live = true;
    (async () => {
      const [heName, enFromTmdb] = await Promise.all([
        needHe && imdbId
          ? hebrewNames([imdbId]).then((m) => m.get(imdbId)?.name || undefined).catch(() => undefined)
          : Promise.resolve(undefined),
        needEn && settings.tmdbKey && meta.tmdbId
          ? tmdbLocalize(settings.tmdbKey, 'en', type, meta.tmdbId).then((r) => r?.name).catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      let enName = enFromTmdb && !hasCjkOrKana(enFromTmdb) && !hasHebrew(enFromTmdb) ? enFromTmdb : undefined;
      if (needEn && !enName && imdbId) {
        const cm = await cinemetaMeta(type, imdbId).then((m) => m?.name).catch(() => undefined);
        if (cm && !hasCjkOrKana(cm) && !hasHebrew(cm)) enName = cm;
      }
      if (!live) return;
      setLocTitles({ key, he: heName, en: enName });
    })();
    return () => { live = false; };
  }, [meta, id, type, lang, imdbId, anime, origLang, direct, settings.tmdbKey]);

  const locTitleMatch = locTitles.key === `${id}|${lang}` ? locTitles : undefined;
  const englishTitle = useMemo(
    () => [locTitleMatch?.en, meta?.searchName, meta?.name, meta?.originalName]
      .find((s) => s && !hasCjkOrKana(s) && !hasHebrew(s)) || '',
    [locTitleMatch?.en, meta?.searchName, meta?.name, meta?.originalName],
  );
  const episode: Episode | undefined = useMemo(() => meta?.episodes?.find((e) => e.id === videoId), [meta, videoId]);
  const parsedVid = useMemo(() => {
    if (type !== 'series' || !videoId) return { season: undefined as number | undefined, episode: undefined as number | undefined };
    const parts = videoId.split(':');
    const s = parts.length >= 3 ? Number(parts[1]) : NaN;
    const e = parts.length >= 3 ? Number(parts[2]) : NaN;
    return { season: Number.isFinite(s) ? s : undefined, episode: Number.isFinite(e) ? e : undefined };
  }, [type, videoId]);
  const seasonNum = episode?.season ?? parsedVid.season;
  const epNum = episode?.episode ?? parsedVid.episode;
  const seasonArt = useSeasonArt(meta, type === 'series' ? seasonNum : undefined, epNum);

  const nextEp: Episode | undefined = useMemo(() => {
    if (!meta?.episodes || !episode) return undefined;
    const list = meta.episodes.filter((e) => e.season > 0);
    const i = list.findIndex((e) => e.id === videoId);
    const n = list[i + 1];
    const today = new Date().toISOString().slice(0, 10);
    return n && (!n.released || n.released.slice(0, 10) <= today) ? n : undefined;
  }, [meta, episode, videoId]);

  // what the ranking needs to know about the title: chosen audio/quality, release date (CAM risk), its own name
  const rankOpts = (hasFfmpeg: boolean) => ({
    audio: anime ? seriesAudio(id) : undefined,
    anime,
    quality: targetQuality.current,
    hasFfmpeg,
    tv: document.documentElement.classList.contains('tv'),
    releaseDate: meta?.releaseDate,
    title: [meta?.name, meta?.originalName, meta?.searchName].filter(Boolean).join(' '),
  });

  const metaRuntimeSec = useMemo(() => parseRuntimeSeconds(meta?.runtime), [meta?.runtime]);
  const metaRuntimeRef = useRef(metaRuntimeSec);
  metaRuntimeRef.current = metaRuntimeSec;

  const getRealTime = useCallback(() => {
    const el = video.current;
    if (!el) return 0;
    return playbackTime(el.currentTime, remuxStartRef.current, sourcePending.current, probedDurRef.current || knownDurRef.current);
  }, []);

  // what the clock and bar show: while the app listens behind the loading screen the video runs 2.5x,
  // so they stay on the start point instead of racing ahead
  const getShownTime = useCallback(() => {
    const el = video.current;
    if (el && holdRef.current && silentListen && holdFromRef.current !== null) {
      return playbackTime(holdFromRef.current, remuxStartRef.current, sourcePending.current, probedDurRef.current || knownDurRef.current);
    }
    return getRealTime();
  }, [getRealTime]); // eslint-disable-line react-hooks/exhaustive-deps

  const getEffDuration = useCallback(() => {
    const el = video.current;
    const elDur = el?.duration;
    const directDur = !remuxRef.current.active && elDur && isFinite(elDur) ? elDur : 0;
    return playbackDuration(probedDurRef.current, directDur, knownDurRef.current, metaRuntimeRef.current);
  }, []);

  // ---- skip intro / next episode at the credits (see lib/skipTimes: only times that match this copy) ----
  const chaptersRef = useRef<Chapter[] | undefined>(undefined);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const startOverVideoRef = useRef<string | null>(null);
  const autoResumedRef = useRef(0);
  const startOverShownRef = useRef(false);
  const startOverFocusedRef = useRef(false);
  const startOverOpenedAtRef = useRef(0);
  const startOverTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const [startOverOpen, setStartOverOpen] = useState(false);
  const armStartOverTimer = useCallback((ms = START_OVER_CHIP_MS) => {
    clearTimeout(startOverTimerRef.current);
    startOverTimerRef.current = setTimeout(() => {
      if (!startOverFocusedRef.current) setStartOverOpen(false);
    }, ms);
  }, []);
  useEffect(() => () => clearTimeout(startOverTimerRef.current), []);
  const [skips, setSkips] = useState<SkipTimes>({});
  // the TV player gets skip-intro / credits times only once they are known
  const [skipsSettled, setSkipsSettled] = useState(false);
  const [skipPrompt, setSkipPrompt] = useState<'intro' | 'recap' | null>(null);
  const skipsRef = useRef<SkipTimes>({});
  skipsRef.current = skips;
  (window as any).__acSkips = skips; // diagnostics: the skip times in use
  const nextDismissedRef = useRef(false);
  useEffect(() => {
    setSkips({});
    setSkipPrompt(null);
    nextDismissedRef.current = false;
    chaptersRef.current = undefined;
    setChapters([]);
    clearTimeout(startOverTimerRef.current);
    autoResumedRef.current = 0;
    startOverShownRef.current = false;
    startOverFocusedRef.current = false;
    startOverOpenedAtRef.current = 0;
    setStartOverOpen(false);
  }, [videoId]);
  useEffect(() => {
    if (!firstFrame || holding || qualityGate || fatal || nativeMode !== 'off') return;
    if (startOverShownRef.current) return;
    if (!shouldOfferPlayerStartOver({ autoResumedSec: autoResumedRef.current, forceStartOver: startOverVideoRef.current === videoId })) return;
    startOverShownRef.current = true;
    startOverOpenedAtRef.current = Date.now();
    setStartOverOpen(true);
    armStartOverTimer(START_OVER_CHIP_MS);
  }, [firstFrame, holding, qualityGate, fatal, nativeMode, videoId, armStartOverTimer]);
  useEffect(() => {
    // the real length of this file (not the catalogue runtime): AniSkip times are trusted only on a match
    const el = video.current;
    const fileDur = probedDurRef.current || (!remuxRef.current.active && el?.duration && isFinite(el.duration) ? el.duration : 0);
    if (!fileDur) return;
    let live = true;
    const fromFile = chaptersToSkips(chaptersRef.current, fileDur);
    setSkips(fromFile);
    // the file's chapters first, then AniSkip (anime), then TheIntroDB (any series or film); skipping stays the viewer's tap
    if (imdbId || meta?.tmdbId) {
      setSkipsSettled(false);
      fetchSkipTimes({ type, imdbId, tmdbId: meta?.tmdbId, season: seasonNum, episode: epNum, duration: fileDur, chapters: chaptersRef.current, anime, allEpisodes: meta?.episodes, currentEpisode: episode })
        .then((all) => { if (live) setSkips(all); }).catch(() => {})
        .finally(() => { if (live) setSkipsSettled(true); });
    } else setSkipsSettled(true);
    return () => { live = false; };
  }, [videoId, dur, probeDoneGen, firstFrame, anime, type, episode, meta?.episodes, meta?.tmdbId, imdbId, seasonNum, epNum]); // eslint-disable-line react-hooks/exhaustive-deps

  const syncDur = useCallback(() => {
    const d = getEffDuration();
    knownDurRef.current = d;
    setDur((prev) => (Math.abs(prev - d) > 0.5 ? d : prev));
  }, [getEffDuration]);

  useEffect(() => {
    if (metaRuntimeSec > 0) syncDur();
  }, [metaRuntimeSec, syncDur]);

  const capturePlayedRanges = useCallback(() => {
    const el = video.current;
    if (!el?.played?.length || sourcePending.current !== null) return;
    const shift = remuxStartRef.current;
    const cur: Array<[number, number]> = [];
    for (let i = 0; i < el.played.length; i++) {
      const s = shift + el.played.start(i);
      const e = shift + el.played.end(i);
      if (isFinite(s) && isFinite(e) && e > s) cur.push([s, e]);
    }
    if (cur.length) playedRangesRef.current = mergePlayedRanges(playedRangesRef.current, cur);
  }, []);

  // Reset per-video tracking on videoId change.
  useEffect(() => {
    playedRangesRef.current = [];
    probedDurRef.current = 0;
    knownDurRef.current = 0;
    probeCacheRef.current.clear();
    preprobedCheckedRef.current = null;
    sessionSubLangRef.current = null;
    setProbedVideo(null);
    setDecodedVideo(null);
    setVideoTranscoded(false);
    clearTimeout(debridTimerRef.current);
    debridSleepingRef.current = false;
    debridCandidateRef.current = null;
    debridSinceRef.current = 0;
    placeholderHitRef.current = false;
    streamsVideoRef.current = '';
    resetLoadBudget();
    failedUrlsRef.current = [];
    playbackFailuresRef.current.clear();
    rdFailedKeysRef.current.clear();
    rdPlaybackFailuresRef.current.clear();
    autoSwitchRef.current = 0;
    manualUrlRef.current = null;
    setDebridPreparing(false);
    setSourcesOpen(false);
    setDur(0);
    setNextOpen(false);
    setNextHint(false);
    setFilmOpen(false);
  }, [videoId]);

  const probeStreamOnce = useCallback(async (
    absUrl: string,
    parentSignal: AbortSignal,
    timeoutMs: number,
  ): Promise<{ data: ProbeData | null; unavailable?: boolean }> => {
    const cached = probeCacheRef.current.get(absUrl);
    if (cached) return { data: cached };
    const reqCtrl = new AbortController();
    const onCancel = () => reqCtrl.abort();
    parentSignal.addEventListener('abort', onCancel, { once: true });
    const timer = setTimeout(() => reqCtrl.abort(), timeoutMs);
    try {
      const r = await fetch(`./api/probe?url=${encodeURIComponent(absUrl)}`, { signal: reqCtrl.signal });
      if (parentSignal.aborted) return { data: null };
      if (r.status === 501) return { data: null, unavailable: true };
      if (!r.ok) return { data: null };
      const j = (await r.json()) as ProbeData;
      if (j && !j.placeholder && (!j.duration || j.duration >= 120)) {
        if (probeCacheRef.current.size > 30) {
          const oldest = probeCacheRef.current.keys().next().value;
          if (oldest) probeCacheRef.current.delete(oldest);
        }
        probeCacheRef.current.set(absUrl, j);
      }
      return { data: j };
    } catch {
      return { data: null };
    } finally {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onCancel);
    }
  }, []);

  // ---------- streams ----------
  useEffect(() => {
    if (!meta) return;
    let live = true;
    const pickCtrl = new AbortController();
    clearTimeout(debridTimerRef.current);
    debridSleepingRef.current = false;
    debridCandidateRef.current = null;
    debridSinceRef.current = 0;
    placeholderHitRef.current = false;
    streamsVideoRef.current = '';
    resetLoadBudget();
    failedUrlsRef.current = [];
    playbackFailuresRef.current.clear();
    preprobedCheckedRef.current = null;
    setDebridPreparing(false);
    setSourcesOpen(false);
    approvedQualityCopy.current = null;
    setStreams(null); setCurrent(null); setFatal(false);
    const urlStartOver = parseStartOverParam(typeof location !== 'undefined' ? location.hash : '');
    if (urlStartOver) startOverVideoRef.current = videoId;
    const forceStartOver = urlStartOver || startOverVideoRef.current === videoId;
    if (direct) {
      const s = { ...parseStream({ name: 'BitTorrent', title: direct.name, url: direct.url, behaviorHints: { filename: direct.name } }, 'BitTorrent', 'en', false), torrentId: direct.torrentId };
      const fileIdx = Number(new URL(direct.url).searchParams.get('f') || 0);
      const p = direct.torrentId ? getProgress(direct.torrentId, fileIdx) : undefined;
      const resumeSec = resolveResumeStartSec({ savedPos: p?.position, duration: p?.duration, forceStartOver, isDirect: true });
      startAt.current = resumeSec;
      if (!startOverShownRef.current) autoResumedRef.current = resumeSec;
      (async () => {
        const src = direct.torrentId ? sourceOf(direct.torrentId) : undefined;
        if (src) await openTorrent(src).catch(() => {});
        if (!live) return;
        setStreams([s]);
        setCurrent(s);
      })();
      return () => { live = false; pickCtrl.abort(); };
    }
    Promise.all([
      getStreams(type, videoId, { originalLang: meta.originalLanguage, anime, imdbId }),
      checkFfmpegInfo(),
    ]).then(async ([r, ffInfo]) => {
      if (!live) return;
      const hasFfmpeg = ffInfo.ok;
      ffmpegOkRef.current = hasFfmpeg;
      h264EncoderRef.current = ffInfo.h264Encoder;
      setFfmpegOk(hasFfmpeg);
      setNoAddons(!r.streamAddons);
      setTorrentOnly(r.streams.filter((s) => !s.url).length);
      const ranked = preferGood(demoteBad(rankStreams(r.streams.filter((s) => s.url), rankOpts(hasFfmpeg)), badStreams(id)), id, anime);
      gateSiblings.current = r.streams;
      // nothing this device can play: what the other copies say still tells whether the film is out at all
      const gate = qualityGateDecision(ranked.length ? ranked : rankStreams(r.streams, rankOpts(hasFfmpeg)), meta.name, r.streams, type === 'movie' ? meta.releaseDate : undefined, type === 'movie' ? meta.digitalDate : undefined);
      gateOk.current = gate.ok;
      setSourcesFailed(r.failed > 0 && !r.streams.length);
      setOnlyCinema(type === 'movie' && gate.blocked && !(r.failed && !r.streams.length) && onlyInCinemas(meta.releaseDate || meta.released, meta.digitalDate, gate));
      // sources that did not answer prove nothing: a block worked out without them is not remembered
      if (!(gate.blocked && r.failed)) cacheQualityGate(type, videoId, gate);
      // real copies exist: the others are never tried, whatever fails
      if (!gate.blocked) failedUrlsRef.current = ranked.filter((s) => s.url && !gate.ok(s)).map((s) => s.url!);
      streamsVideoRef.current = videoId;
      setStreams(ranked);
      const playable = gate.blocked ? ranked : ranked.filter(gate.ok);
      const picked = takePick(videoId);
      if (picked && picked.url) {
        const first = playable.find((s) => s.url === picked.url) || picked;
        manualUrlRef.current = picked.url;
        setCurrent(first);
        return;
      }
      manualUrlRef.current = null;
      if (!playable.length) return;
      if (gate.blocked) {
        // Show the quality gate before making any Real-Debrid API calls.
        setCurrent(playable[0]);
        return;
      }
      // Lazily resolve only the top 4 candidates (1 batch, capped at 7 s) via device-local Real-Debrid.
      const rdKey = activeRdKey();
      let activePlayable = playable;
      let rdAttempted = 0;
      if (rdKey && playable.some((s) => isLazyRdUrl(s.url))) {
        const rdCtrl = new AbortController();
        const onPickAbort = () => rdCtrl.abort();
        pickCtrl.signal.addEventListener('abort', onPickAbort, { once: true });
        const rdCap = setTimeout(() => rdCtrl.abort(), 7000);
        let res: Awaited<ReturnType<typeof resolveTopCandidates>>;
        try {
          res = await resolveTopCandidates(playable, {
            rdKey,
            maxParallel: 4,
            maxBatches: 1,
            needSmoothCheck: hasFfmpeg && playable.length > 1 && isLikelyHardVideo(playable[0]),
            skipUrls: failedUrlsRef.current,
            signal: rdCtrl.signal,
          });
        } finally {
          clearTimeout(rdCap);
          pickCtrl.signal.removeEventListener('abort', onPickAbort);
        }
        if (!live) return;
        rdAttempted = res.attempted;
        if (res.rdError) setRdProblem(res.rdStatus === 429 ? 'limit' : res.rdStatus === 451 ? 'title' : 'account');
        if (res.uncachedUrls.length) {
          const allUncached = res.uncachedUrls.flatMap((u) => {
            const upd = res.resolvedByOrigUrl.get(u)?.url;
            return upd && upd !== u ? [u, upd] : [u];
          });
          failedUrlsRef.current = [...new Set([...failedUrlsRef.current, ...allUncached])];
        }
        if (res.resolvedByOrigUrl.size > 0) {
          const updatedRanked = ranked.map((s) => (s.url && res.resolvedByOrigUrl.get(s.url)) || s);
          setStreams(updatedRanked);
          activePlayable = res.streams;
        }
      }
      const readyPlayable = activePlayable.filter(
        (s) => s.url && !failedUrlsRef.current.includes(s.url) && !isLazyRdUrl(s.url),
      );
      const first = readyPlayable[0]
        || (!rdAttempted ? activePlayable.find((s) => s.url && !failedUrlsRef.current.includes(s.url)) : undefined);
      const viaEngine = !first ? engineFallback(ranked, failedUrlsRef.current) : null;
      if (!first && viaEngine) {
        commitCurrent(viaEngine);
        return;
      }
      if (!first) {
        setFatal(true);
        return;
      }
      if (!hasFfmpeg || first.isHls || first.magnet || readyPlayable.length < 2) {
        setCurrent(first);
        return;
      }
      // On PC: probe top 2-3 candidates in parallel so an HEVC/10-bit/AV1 top choice yields to a smooth H.264 8-bit copy
      // at the same or higher resolution before playback starts. Fast-exits with 0 extra latency when #0 is already smooth H.264.
      const candidates = pickProbeCandidates(readyPlayable, { badKeys: badStreams(id), max: 3 });
      if (candidates.length < 2) {
        setCurrent(first);
        return;
      }
      const wantLang = anime ? seriesAudio(id) : (type === 'series' ? seriesAudioLang(id) : undefined);
      const checkOpts = {
        ...judgeOptsRef.current,
        expectedRuntimeSec: metaRuntimeRef.current,
        wantAudioLang: wantLang,
        targetQuality: first.quality || targetQuality.current,
      };
      const parCtrl = new AbortController();
      const abortPar = () => parCtrl.abort();
      pickCtrl.signal.addEventListener('abort', abortPar, { once: true });
      try {
        const results: ProbedCandidate[] = candidates.map((stream) => ({ stream, probe: null }));
        const settled = candidates.map(() => false);
        let fastWin: StreamInfo | null = null;
        let graceTimer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((resolve) => {
          let remaining = candidates.length;
          const finish = (win?: StreamInfo) => {
            if (fastWin) return;
            if (win) fastWin = win;
            clearTimeout(graceTimer);
            parCtrl.abort();
            resolve();
          };
          candidates.forEach((cand, idx) => {
            const abs = new URL(cand.url!, location.href).href;
            probeStreamOnce(abs, parCtrl.signal, cand.torrentId ? 7000 : 5000).then(({ data, unavailable }) => {
              if (!live || fastWin) return;
              if (unavailable) {
                ffmpegOkRef.current = false;
                h264EncoderRef.current = null;
                setFfmpegOk(false);
                finish(first);
                return;
              }
              results[idx] = { stream: cand, probe: data };
              settled[idx] = true;
              // As soon as a prefix 0..k has all settled and contains a playable smooth H.264 8-bit winner, start immediately.
              let settledPrefix = 0;
              while (settledPrefix < settled.length && settled[settledPrefix]) settledPrefix++;
              if (settledPrefix > 0) {
                const bestSoFar = chooseBestProbedCandidate(results.slice(0, settledPrefix), checkOpts);
                if (bestSoFar && bestSoFar.smooth) {
                  finish(bestSoFar.stream);
                  return;
                }
                // #0 plays but is HEVC/10-bit: alternatives that are no smoother cannot win, so go now;
                // otherwise give the others only a short window
                if (settled[0] && bestSoFar && bestSoFar.playable?.ok && bestSoFar.stream.url === candidates[0].url) {
                  if (candidates.slice(1).every((c) => isLikelyHardVideo(c))) {
                    finish(bestSoFar.stream);
                    return;
                  }
                  if (!graceTimer) {
                    graceTimer = setTimeout(() => {
                      if (!live || fastWin) return;
                      const best = chooseBestProbedCandidate(results.filter((r, i) => settled[i]), checkOpts);
                      finish((best?.playable?.ok ? best.stream : candidates[0]));
                    }, 2500);
                  }
                }
              }
              if (--remaining <= 0) resolve();
            });
          });
        });
        clearTimeout(graceTimer);
        if (!live) return;
        const chosen = fastWin || chooseBestProbedCandidate(results, checkOpts)?.stream || first;
        for (const item of results) {
          if (item.stream.url === chosen.url || !item.probe || item.probe.placeholder) continue;
          const isPh = isDebridPlaceholder({
            duration: item.probe.duration,
            expectedRuntimeSec: metaRuntimeRef.current,
            url: item.probe.finalUrl || item.stream.url,
          });
          if (isPh) continue;
          if (judgeProbe(item.probe, { ...judgeOptsRef.current, expectedRuntimeSec: metaRuntimeRef.current })) {
            markBad(id, item.stream);
          }
        }
        if (chosen.url && results.some((r) => r.stream.url === chosen.url && r.probe)) preprobedCheckedRef.current = chosen.url;
        setCurrent(chosen);
      } finally {
        pickCtrl.signal.removeEventListener('abort', abortPar);
      }
    }).catch(() => live && setStreams([]));
    // resume point
    const h = getState().history[id];
    const v = h?.videos[videoId];
    const resumeSec = resolveResumeStartSec({ savedPos: v?.position, finished: v?.finished, duration: v?.duration, forceStartOver });
    startAt.current = resumeSec;
    if (!startOverShownRef.current) autoResumedRef.current = resumeSec;
    return () => { live = false; pickCtrl.abort(); };
  }, [meta, videoId, searchNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Drive the visit loading budget: starts once streams arrived and a first copy is set; pauses while hidden/sheets/debrid.
  useEffect(() => {
    if (direct || nativeMode === 'on' || fatal) {
      clearTimeout(budgetTimerRef.current);
      budgetTimerRef.current = undefined;
      return;
    }
    const now = Date.now();
    let b = loadBudgetRef.current;
    if (b.done || b.exhausted) {
      clearTimeout(budgetTimerRef.current);
      budgetTimerRef.current = undefined;
      return;
    }
    if (!b.started && streamsVideoRef.current === videoId && current?.url) {
      b = startLoadBudget(b, now, budgetPaused);
    }
    b = setBudgetPaused(b, budgetPaused, now);
    loadBudgetRef.current = b;
    armBudgetTimer();
    return () => {
      clearTimeout(budgetTimerRef.current);
      budgetTimerRef.current = undefined;
    };
  }, [direct, nativeMode, fatal, videoId, streams, current?.url, retryNonce, budgetPaused, firstFrame, armBudgetTimer]);

  // ---------- remux helpers ----------
  const startRemux = useCallback((
    sourceUrl: string,
    audioIdx: number,
    startSec: number,
    reason: 'codec' | 'track' | 'video',
    prevAudioIdx: number,
    videoH264 = false,
    forceResume = false,
  ) => {
    const el = video.current;
    if (!el || nativeModeRef.current === 'on') return;
    capturePlayedRanges();
    clearTimeout(remuxSeekTimer.current);
    pendingSeekRef.current = null;
    dropWindowRef.current = null;
    silentWindowRef.current = null;
    if (silentStageRef.current !== 'done') silentStageRef.current = 'remux';
    const duration = probedDurRef.current || knownDurRef.current;
    const clock = beginRemuxClock(startSec, duration);
    const tStart = clock.requestedStart;
    const resume = forceResume ? true : (sourcePending.current !== null ? resumeAfterLoad.current : !el.paused);
    const useH264 = videoH264 || videoNeedsH264Ref.current;
    const absUrl = new URL(sourceUrl, location.href).href;
    const remuxUrl = `./api/remux?url=${encodeURIComponent(absUrl)}&a=${audioIdx}&t=${tStart}${useH264 ? '&v=h264' : ''}`;
    remuxRef.current = { active: true, url: absUrl, audioIdx, start: tStart, reason, prevAudioIdx, videoH264: useH264 };
    remuxStartRef.current = clock.shift;
    sourcePending.current = clock.pending;
    resumeAfterLoad.current = resume;
    remuxNeedsStart.current = clock.needsSettle;
    setVideoTranscoded(useH264);
    setRemuxGen((n) => n + 1);
    setWaiting(true);
    setAudioTrack(audioIdx);
    el.src = remuxUrl;
    el.load();
    el.playbackRate = rateRef.current;
    if (resume) el.play().catch(() => {});
  }, [capturePlayedRanges]);

  const stopRemuxToDirect = useCallback((sourceUrl: string, startSec: number, targetIdx: number) => {
    const el = video.current;
    if (!el) return;
    const resume = sourcePending.current !== null ? resumeAfterLoad.current : !el.paused;
    capturePlayedRanges();
    clearTimeout(remuxSeekTimer.current);
    pendingSeekRef.current = null;
    dropWindowRef.current = null;
    silentWindowRef.current = null;
    if (silentStageRef.current !== 'done') silentStageRef.current = 'direct';
    remuxRef.current = { active: false, url: '', audioIdx: targetIdx, start: 0, reason: 'none', prevAudioIdx: targetIdx, videoH264: false };
    remuxStartRef.current = 0;
    remuxNeedsStart.current = false;
    setVideoTranscoded(false);
    setRemuxGen((n) => n + 1);
    startAt.current = Math.max(0, startSec);
    sourcePending.current = startAt.current;
    resumeAfterLoad.current = resume;
    setWaiting(true);
    setAudioTrack(targetIdx);
    if (isAudioTapped(el)) {
      releaseAudioTap(el);
      pendingVideoSrcRef.current = { url: sourceUrl, time: Math.max(0, startSec), paused: !resume };
      setVideoKey((k) => k + 1);
      return;
    }
    el.src = sourceUrl;
    el.load();
    el.playbackRate = rateRef.current;
    if (resume) el.play().catch(() => {});
  }, [capturePlayedRanges]);

  const seekTo = useCallback((targetSec: number, immediate = true) => {
    const el = video.current;
    if (!el) return;
    const d = getEffDuration();
    const clamped = Math.max(0, d ? Math.min(d, targetSec) : targetSec);
    if (!remuxRef.current.active) {
      el.currentTime = clamped;
      return;
    }
    const rel = clamped - remuxStartRef.current;
    if (rel >= 0) {
      for (let i = 0; i < el.buffered.length; i++) {
        if (rel >= el.buffered.start(i) && rel <= el.buffered.end(i)) {
          clearTimeout(remuxSeekTimer.current);
          pendingSeekRef.current = null;
          el.currentTime = rel;
          return;
        }
      }
    }
    const activeReason = remuxRef.current.reason === 'codec' || remuxRef.current.reason === 'video'
      ? remuxRef.current.reason
      : 'track';
    if (immediate) {
      startRemux(remuxRef.current.url, remuxRef.current.audioIdx, clamped, activeReason, remuxRef.current.prevAudioIdx, remuxRef.current.videoH264);
      return;
    }
    pendingSeekRef.current = clamped;
    flashOsd(fmt(clamped));
    clearTimeout(remuxSeekTimer.current);
    remuxSeekTimer.current = setTimeout(() => {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      if (target !== null && remuxRef.current.active) {
        const curReason = remuxRef.current.reason === 'codec' || remuxRef.current.reason === 'video'
          ? remuxRef.current.reason
          : 'track';
        startRemux(remuxRef.current.url, remuxRef.current.audioIdx, target, curReason, remuxRef.current.prevAudioIdx, remuxRef.current.videoH264);
      }
    }, 280);
  }, [getEffDuration, startRemux]);

  useEffect(() => () => clearTimeout(remuxSeekTimer.current), []);

  // ---------- debrid placeholder & source failover ----------
  const scheduleDebridRetry = useCallback((target: StreamInfo) => {
    if (!debridSinceRef.current) debridSinceRef.current = Date.now();
    if (Date.now() - debridSinceRef.current >= DEBRID_MAX_WAIT_MS) {
      debridSleepingRef.current = false;
      setDebridRetrying(false);
      setDebridPreparing(false);
      setSourcesOpen(true);
      setFatal(true);
      return;
    }
    debridSleepingRef.current = true;
    setDebridRetrying(true);
    setDebridPreparing(true);
    setFirstFrame(false);
    setWaiting(true);
    clearTimeout(debridTimerRef.current);
    debridTimerRef.current = setTimeout(() => {
      debridSleepingRef.current = false;
      setCurrent(target);
      setRetryNonce((n) => n + 1);
    }, DEBRID_RETRY_MS);
  }, []);

  const handleDebridPlaceholder = useCallback(async (source: StreamInfo, detectedUrl?: string) => {
    if (placeholderHitRef.current) return;
    placeholderHitRef.current = true;
    const el = video.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    setFirstFrame(false);
    setWaiting(true);
    setDebridPreparing(true);

    const ask = ++clipAskRef.current;
    const clip = await askDebridClip(detectedUrl);
    if (ask !== clipAskRef.current) return; // another copy or title by now
    const kind = clip === 'downloading' ? 'downloading' : clip ? 'error' : debridPlaceholderKind(detectedUrl);
    if (clip === 'account' || clip === 'limit') {
      setRdProblem(clip);
      const same = (streams || []).filter((s) => sameDebridAccount(s.url, source.url)).map((s) => s.url!);
      failedUrlsRef.current = [...new Set([...failedUrlsRef.current, ...same])];
    }
    if (!debridCandidateRef.current && kind !== 'error') {
      debridCandidateRef.current = source;
    }
    const failed = source.url && !failedUrlsRef.current.includes(source.url)
      ? [...failedUrlsRef.current, source.url]
      : failedUrlsRef.current;
    failedUrlsRef.current = failed;

    const retryTarget = debridCandidateRef.current || (kind !== 'error' ? source : null);
    const next = nextBetter(source, streams || [], failed, badStreams(id), { preferCached: true })
      || engineFallback(streams, failed);
    if (next) {
      if (!direct && !loadBudgetRef.current.done) {
        const res = recordAutoSwitch(loadBudgetRef.current, Date.now(), { isTorrent: Boolean(source.torrentId) });
        loadBudgetRef.current = res.next;
        if (!res.allowed) {
          if (retryTarget) scheduleDebridRetry(retryTarget);
          else stopLoadBudget();
          return;
        }
      }
      if (next.torrentId) setDebridPreparing(false);
      setCurrent(next);
      return;
    }
    if (retryTarget) {
      scheduleDebridRetry(retryTarget);
    } else {
      setDebridPreparing(false);
      // a refused account refuses every copy: say so instead of opening the list
      if (clip !== 'account' && clip !== 'limit') setSourcesOpen(true);
      setFatal(true);
    }
  }, [direct, streams, id, scheduleDebridRetry, engineFallback, stopLoadBudget]);

  const onSourceError = useCallback((reason: 'error' | 'slow' = 'error') => {
    if (placeholderHitRef.current || debridSleepingRef.current) return;
    if (!direct && loadBudgetRef.current.exhausted) return;
    if (!current?.url || !streams) return;
    // If a manual audio-track remux failed after playback started, revert to direct/previous track instead of discarding the stream.
    if (reason === 'error' && startedAt.current > 0 && remuxRef.current.active && remuxRef.current.reason === 'track') {
      const curPos = getRealTime();
      const prevIdx = remuxRef.current.prevAudioIdx;
      const directIdx = probeTracksRef.current[0]?.i ?? 0;
      const prevTrack = probeTracksRef.current.find((a) => a.i === prevIdx);
      const keepH264 = videoNeedsH264Ref.current || remuxRef.current.videoH264;
      toast(t('audioSwitchFailed'));
      if (prevTrack && isUndecodableCodec(prevTrack.codec, probeContainerRef.current)) {
        startRemux(current.url, prevIdx, curPos, 'codec', prevIdx, keepH264);
      } else if (keepH264) {
        startRemux(current.url, prevIdx, curPos, 'video', prevIdx, true);
      } else {
        stopRemuxToDirect(current.url, curPos, directIdx);
      }
      return;
    }
    if (nativeModeRef.current === 'wait' && !startedAt.current && !firstFrame && /^https?:/i.test(current.url)
      && nativeRescued.current.length < 3 && !nativeRescued.current.includes(current.url)) {
      nativeRescued.current.push(current.url);
      setNativeRescue(current.url);
      return;
    }
    capturePlayedRanges();
    const curIsRd = isRdLink(current);
    const curKey = streamKey(current);
    if (curIsRd) {
      rdFailedKeysRef.current.add(curKey);
      rdPlaybackFailuresRef.current.add(current.url);
    } else {
      rdFailedKeysRef.current.delete(curKey);
    }
    // remembered for next time too: re-entering the title must not go back to a copy that failed
    // only a copy that really failed; a slow start (a 4K transcode warming up) is not proof
    if (reason === 'error') markBad(id, current);
    const failed = failedUrlsRef.current.includes(current.url)
      ? failedUrlsRef.current
      : [...failedUrlsRef.current, current.url];
    failedUrlsRef.current = failed;
    // only copies that really played and failed count toward the limit (uncached RD skips do not)
    playbackFailuresRef.current.add(current.url);
    const next = nextBetter(current, streams, failed, badStreams(id), { preferCached: debridPreparing });
    const engineNext = engineFallback(streams, failed);
    let chosen: StreamInfo | null = null;
    let notify = false;
    // After 2 RD playback failures, prefer the torrent engine over another RD copy.
    if (rdPlaybackFailuresRef.current.size >= 2 && engineNext && (!next || isRdLink(next))) {
      chosen = engineNext;
      notify = true;
    } else if (next && playbackFailuresRef.current.size < 6) {
      chosen = next;
      notify = true;
    } else if (engineNext) {
      chosen = engineNext;
    }
    if (chosen) {
      if (!direct && !loadBudgetRef.current.done) {
        const res = recordAutoSwitch(loadBudgetRef.current, Date.now(), { isTorrent: Boolean(current.torrentId) });
        loadBudgetRef.current = res.next;
        if (!res.allowed) {
          if (debridCandidateRef.current) scheduleDebridRetry(debridCandidateRef.current);
          else stopLoadBudget();
          return;
        }
      }
      const at = getRealTime();
      startAt.current = at > 1 ? at : startAt.current;
      if (notify && !debridPreparing) showSwitchingToast(reason === 'slow' ? t('slowSource') : t('playError'));
      setCurrent(chosen);
    } else if (debridCandidateRef.current) {
      scheduleDebridRetry(debridCandidateRef.current);
    } else {
      setDebridPreparing(false);
      setFatal(true);
    }
  }, [direct, current, streams, id, firstFrame, debridPreparing, t, getRealTime, startRemux, stopRemuxToDirect, capturePlayedRanges, scheduleDebridRetry, engineFallback, stopLoadBudget, showSwitchingToast]);

  // the copy opened but is the wrong one (no original/English audio, under 480p, wrong length, missing anime subs, or silent):
  // remember it for this title and move to the next-best copy without asking; false when there is nothing better to try
  const failoverBadCopy = (source: StreamInfo, opts?: { preferEngSubs?: boolean; preferCompatibleAudio?: boolean }): boolean => {
    if (direct || !streams || !source.url || manualUrlRef.current === source.url) return false;
    markBad(id, source);
    if (autoSwitchRef.current >= 5) return false;
    if (!failedUrlsRef.current.includes(source.url)) failedUrlsRef.current = [...failedUrlsRef.current, source.url];
    const next = nextBetter(source, streams, failedUrlsRef.current, badStreams(id), opts);
    if (!next) return false;
    if (!loadBudgetRef.current.done) {
      const res = recordAutoSwitch(loadBudgetRef.current, Date.now(), { isTorrent: Boolean(source.torrentId) });
      loadBudgetRef.current = res.next;
      if (!res.allowed) {
        stopLoadBudget();
        return true;
      }
    }
    const at = getRealTime();
    if (at > 1) startAt.current = at;
    autoSwitchRef.current += 1;
    showSwitchingToast(t('switchingSource'));
    setCurrent(next);
    return true;
  };
  const failoverRef = useRef(failoverBadCopy);
  failoverRef.current = failoverBadCopy;
  const judgeOptsRef = useRef({ originalLang: origLang, anime });
  judgeOptsRef.current = { originalLang: origLang, anime };

  // ---------- attach the source + probe audio tracks ----------
  useEffect(() => {
    const el = video.current;
    if (!el || !current?.url || nativeModeRef.current === 'on') return;
    loadBudgetRef.current = onCopyChanged(loadBudgetRef.current);
    clipAskRef.current++;
    clearTimeout(debridTimerRef.current);
    debridSleepingRef.current = false;
    placeholderHitRef.current = false;
    const keepTime = startAt.current;
    setWaiting(true);
    setHlsLevels([]); setAudioTracks([]); setAudioTrack(0); setHlsLevel(-1);
    manualAudioTrackRef.current = null;
    setEmbeddedSubs([]);
    setOrigEmbeddedSubs([]);
    hlsRef.current?.destroy();
    hlsRef.current = null;
    el.pause();
    el.removeAttribute('src');
    el.load();
    clearTimeout(remuxSeekTimer.current);
    pendingSeekRef.current = null;
    remuxRef.current = { active: false, url: '', audioIdx: 0, start: 0, reason: 'none', prevAudioIdx: 0, videoH264: false };
    remuxStartRef.current = 0;
    remuxNeedsStart.current = false;
    sourcePending.current = null;
    probedDurRef.current = 0;
    knownDurRef.current = 0;
    probeTracksRef.current = [];
    probeContainerRef.current = undefined;
    chaptersRef.current = undefined;
    setChapters([]);
    probeDoneRef.current = false;
    probeSettledRef.current = false;
    setProbeSettled(false);
    probeHasEmbEngRef.current = false;
    probeAudioCountRef.current = -1;
    probingRef.current = false;
    setProbing(false);
    setProbedVideo(null);
    setDecodedVideo(null);
    setVideoTranscoded(false);
    silentStageRef.current = 'direct';
    silentWindowRef.current = null;
    videoNeedsH264Ref.current = false;
    dropWindowRef.current = null;

    const url = current.url;
    if (!direct && isDebridPlaceholderUrl(url)) {
      handleDebridPlaceholder(current, url);
      return;
    }
    let cancelled = false;
    const probeCtrl = new AbortController();
    webSourceAbortRef.current?.abort();
    webSourceAbortRef.current = probeCtrl;

    if (isLazyRdUrl(url)) {
      const rdKey = activeRdKey();
      if (!rdKey) {
        onSourceError('error');
        return;
      }
      let lazyTimer: ReturnType<typeof setTimeout>;
      Promise.race([
        resolveSingleLazyStream(current, rdKey, probeCtrl.signal),
        new Promise<never>((_, reject) => {
          lazyTimer = setTimeout(() => { probeCtrl.abort(); reject(new Error('RD resolution timeout')); }, 9000);
        }),
      ]).then((res) => {
        clearTimeout(lazyTimer);
        if (cancelled) return;
        if (res.cached && res.stream.url && !isLazyRdUrl(res.stream.url)) {
          if (approvedQualityCopy.current === url) approvedQualityCopy.current = res.stream.url;
          if (manualUrlRef.current === url) manualUrlRef.current = res.stream.url;
          setStreams((prev) => (prev ? prev.map((s) => (s.url === url ? res.stream : s)) : prev));
          commitCurrent(res.stream);
          return;
        }
        const extras = res.cached === false && res.stream.url && res.stream.url !== url ? [url, res.stream.url] : [url];
        const failed = [...new Set([...failedUrlsRef.current, ...extras])];
        failedUrlsRef.current = failed;
        if (res.cached === false) {
          setStreams((prev) => (prev ? prev.map((s) => (s.url === url ? res.stream : s)) : prev));
        }
        const wasManual = manualUrlRef.current === url;
        if (wasManual) toast(t('rdNotCached'));
        const next = (streams ? nextBetter(current, streams, failed, badStreams(id), { preferCached: true }) : null) || engineFallback(streams, failed);
        if (next) {
          if (!direct && !loadBudgetRef.current.done) {
            const sw = recordAutoSwitch(loadBudgetRef.current, Date.now(), { isTorrent: Boolean(current.torrentId) });
            loadBudgetRef.current = sw.next;
            if (!sw.allowed) {
              stopLoadBudget();
              return;
            }
          }
          if (approvedQualityCopy.current === url && next.url) approvedQualityCopy.current = next.url;
          setCurrent(next);
        } else {
          setFatal(true);
        }
      }).catch(() => {
        clearTimeout(lazyTimer);
        if (!cancelled) onSourceError('error');
      });
      return () => { cancelled = true; clearTimeout(lazyTimer); probeCtrl.abort(); };
    }

    const wantSeriesLang = anime ? seriesAudio(id) : (type === 'series' ? seriesAudioLang(id) : undefined);

    const attachDirect = (sourceUrl: string) => {
      if (keepTime > 0) {
        sourcePending.current = keepTime;
        resumeAfterLoad.current = true;
      }
      const go = (u: string, viaRelay: boolean) => {
        relayRef.current = viaRelay ? sourceUrl : null;
        if (!viaRelay && isAudioTapped(el)) {
          // A WebAudio-tapped <video> outputs silence on a non-CORS URL: remount a fresh element.
          releaseAudioTap(el);
          pendingVideoSrcRef.current = { url: u, time: keepTime };
          setVideoKey((k) => k + 1);
          setRemuxGen((n) => n + 1);
          return;
        }
        if (viaRelay) el.crossOrigin = 'anonymous'; else el.removeAttribute('crossorigin');
        el.src = u;
        el.currentTime = keepTime;
        el.playbackRate = rateRef.current;
        el.play().catch(() => {});
      };
      // Phone/TV (new APK): play through the app's relay so the sound can be read for subtitle sync.
      // TV: play the file directly. Routing the sound through the relay and WebAudio puts it ~1 s
      // behind the picture and costs the frames a TV CPU needs (subtitles sync by their files only).
      if (document.documentElement.classList.contains('tv')) { go(sourceUrl, false); return; }
      void relayUrl(sourceUrl).then((u) => { if (!cancelled) go(u || sourceUrl, !!u); });
    };

    const trySmoothAlternativeBeforePlay = (): boolean => {
      if (direct || !streams || !current.url || manualUrlRef.current === current.url) return false;
      if (preprobedCheckedRef.current === current.url || autoSwitchRef.current >= 5) return false;
      const alt = nextSmoothSource(current, streams, failedUrlsRef.current, badStreams(id), {
        knownProbes: probeCacheRef.current,
        judgeOpts: { ...judgeOptsRef.current, expectedRuntimeSec: metaRuntimeRef.current },
        allowUncachedRd: false,
      });
      if (!alt) return false;
      if (!loadBudgetRef.current.done) {
        const sw = recordAutoSwitch(loadBudgetRef.current, Date.now(), { isTorrent: Boolean(current.torrentId) });
        if (!sw.allowed) return false;
        loadBudgetRef.current = sw.next;
      }
      if (!failedUrlsRef.current.includes(current.url)) failedUrlsRef.current = [...failedUrlsRef.current, current.url];
      autoSwitchRef.current += 1;
      startAt.current = keepTime;
      setCurrent(alt);
      return true;
    };

    const attachNonHls = (sourceUrl: string) => {
      const absUrl = new URL(sourceUrl, location.href).href;
      checkFfmpegInfo().then(async (ff) => {
        if (cancelled) return;
        ffmpegOkRef.current = ff.ok;
        h264EncoderRef.current = ff.h264Encoder;
        setFfmpegOk(ff.ok);

        // Phone/TV (no ffmpeg): attach directly right away; ranking already preferred compatible audio
        // and the >8 s silence detector fails over if audio does not decode.
        if (!ff.ok) {
          probeSettledRef.current = true;
          setProbeSettled(true);
          attachDirect(sourceUrl);
          return;
        }

        // PC (ffmpeg available): always /api/probe first before starting playback (reuses pre-play probe cache when present).
        probingRef.current = true;
        setProbing(true);
        setLoadP((x) => Math.max(x, 0.35));

        const finishFallback = async (hasFfmpeg: boolean, h264Enc: string | null) => {
          probingRef.current = false;
          setProbing(false);
          if (cancelled) return;
          const upfrontH264 = await shouldTranscodeVideoToH264({
            hasFfmpeg,
            hasH264Encoder: !!h264Enc,
            isHls: false,
            stream: current,
          });
          if (cancelled) return;
          if (upfrontH264) {
            if (trySmoothAlternativeBeforePlay()) return;
            videoNeedsH264Ref.current = true;
            startRemux(absUrl, 0, keepTime, 'video', 0, true, true);
          } else if (hasFfmpeg && likelyUnsupportedAudio(current)) {
            toast(t('audioRemuxing'));
            startRemux(absUrl, 0, keepTime, 'codec', 0, false, true);
          } else {
            attachDirect(sourceUrl);
          }
          probeSettledRef.current = true;
          setProbeSettled(true);
        };

        const probeTimeoutMs = current.torrentId ? 15000 : 8000;
        const { data: j, unavailable } = await probeStreamOnce(absUrl, probeCtrl.signal, probeTimeoutMs);
        if (cancelled) return;
        if (unavailable) {
          ffmpegOkRef.current = false;
          h264EncoderRef.current = null;
          setFfmpegOk(false);
          await finishFallback(false, null);
          return;
        }
        if (!j) {
          await finishFallback(ff.ok, ff.h264Encoder);
          // a torrent's first pieces may not have arrived yet: read the length and chapters again shortly
          // (skip intro and the next-episode card need the file's real length)
          if (current.torrentId) {
            for (const wait of [15000, 40000]) {
              await new Promise((r) => setTimeout(r, wait));
              if (cancelled || probeDoneRef.current) break;
              const again = await probeStreamOnce(absUrl, probeCtrl.signal, 15000);
              if (cancelled) break;
              const d = again.data;
              if (d?.duration && isFinite(d.duration) && d.duration > 0) {
                probedDurRef.current = d.duration;
                const ch = Array.isArray(d.chapters) ? d.chapters : [];
                chaptersRef.current = ch.length ? ch : undefined;
                setChapters(ch);
                probeDoneRef.current = true;
                setProbeDoneGen((n) => n + 1);
                syncDur();
                break;
              }
            }
          }
          return;
        }

        if (!direct && (j.placeholder || isDebridPlaceholder({
          duration: j.duration,
          expectedRuntimeSec: metaRuntimeRef.current,
          url: j.finalUrl || sourceUrl,
        }))) {
          probingRef.current = false;
          setProbing(false);
          handleDebridPlaceholder(current, j.finalUrl || sourceUrl);
          return;
        }

        if (isProbedClip(j.duration, metaRuntimeRef.current) && approvedQualityCopy.current !== current.url) {
          probingRef.current = false;
          setProbing(false);
          if (failoverRef.current(current)) return;
          cacheQualityGate(type, videoId, { blocked: true, reason: 'extra' });
          el.pause();
          el.removeAttribute('src');
          el.load();
          commitCurrent(null);
          setQualityGate({ stream: current, reason: 'extra' });
          return;
        }

        // Anime without embedded English subtitles: no wait here; the subtitle failover effect below fails over
        // once the probe and the add-on subtitles have both answered.
        const osNow = onlineSubsRef.current;
        const sameSubUrl = osNow.url === current.url;
        const hasAddonEngSubs = sameSubUrl
          ? (osNow.hasEng ? true : osNow.done && !animeExtraPendingRef.current ? false : undefined)
          : undefined;

        const decision = checkPlayable(j, {
          ...judgeOptsRef.current,
          expectedRuntimeSec: metaRuntimeRef.current,
          wantAudioLang: wantSeriesLang,
          url: j.finalUrl || sourceUrl,
          filename: current.filename,
          hasAddonEngSubs,
        });

        if (!direct && !decision.ok && failoverRef.current(current, { preferEngSubs: decision.reason === 'subtitles' })) {
          probingRef.current = false;
          setProbing(false);
          return;
        }

        // Prevent stutter/transcode: if this copy probed as HEVC/AV1/10-bit and an untried good H.264 copy exists, switch first.
        if (isHardVideoProbe(j.video, current) && trySmoothAlternativeBeforePlay()) {
          probingRef.current = false;
          setProbing(false);
          return;
        }

        setProbedVideo(j.video || null);
        const ch = Array.isArray(j.chapters) ? j.chapters : [];
        chaptersRef.current = ch.length ? ch : undefined;
        setChapters(ch);
        probeContainerRef.current = {
          container: j.container,
          format: j.format,
          url: j.finalUrl || sourceUrl,
          filename: current.filename,
        };
        probeHasEmbEngRef.current = decision.hasEmbeddedEngSub;
        const probedTextSubs = (j.subtitles || [])
          .filter((s) => /^(subrip|srt|ass|ssa|webvtt|mov_text|text|ttml)$/i.test(s.codec || ''))
          .map((s) => {
            const rawLang = normLang(s.lang, s.title) || (!s.lang || s.lang === 'und' ? (isDubSub({ label: s.title || '' }) ? 'en' : undefined) : undefined);
            const subLang = rawLang === 'en' ? 'eng' : rawLang === 'he' ? 'heb' : (rawLang || '');
            const baseLabel = s.title || s.lang || '';
            const label = s.hearing_impaired && !/\bsdh\b/i.test(baseLabel) ? `${baseLabel} SDH`.trim() : baseLabel;
            return {
              id: `embedded-${s.index}`,
              embedded: true,
              forced: s.forced,
              lang: subLang,
              label,
              url: `./api/subextract?url=${encodeURIComponent(absUrl)}&s=${s.index}`,
              synced: true,
              score: 100,
            };
          });
        setEmbeddedSubs(probedTextSubs.filter((s) => s.lang === 'heb' || s.lang === 'eng'));
        const wantOrigSub = normLang(judgeOptsRef.current.originalLang);
        setOrigEmbeddedSubs(
          probedTextSubs.filter((s) => !!s.lang && s.lang !== 'heb' && s.lang !== 'eng' && (!wantOrigSub || s.lang === wantOrigSub)),
        );

        if (j.duration && isFinite(j.duration) && j.duration > 0) {
          probedDurRef.current = j.duration;
          syncDur();
        }

        const probedNeedH264 = await shouldTranscodeVideoToH264({
          hasFfmpeg: ff.ok,
          hasH264Encoder: !!ff.h264Encoder,
          isHls: false,
          video: j.video,
          stream: current,
        });
        if (cancelled) return;
        if (probedNeedH264) videoNeedsH264Ref.current = true;
        const wantVideoH264 = probedNeedH264 || videoNeedsH264Ref.current;

        const probed: AudioTrackItem[] = (j.audio || []).map((a) => {
          const cleanLang = normLang(a.lang) ? a.lang!.trim() : undefined;
          const rawTitle = (a.title || '').trim();
          const cleanTitle = rawTitle && !/^(und|xx|mul|zxx)$/i.test(rawTitle) ? rawTitle : '';
          return {
            i: a.index,
            probeIndex: a.index,
            label: cleanTitle || cleanLang || `#${a.index + 1}`,
            lang: cleanLang,
            codec: a.codec,
            default: a.default,
            commentary: a.commentary,
            source: 'probe',
          };
        });
        probeAudioCountRef.current = probed.length;
        probeTracksRef.current = probed;
        probingRef.current = false;
        setProbing(false);

        if (!probed.length) {
          if (wantVideoH264) startRemux(absUrl, 0, keepTime, 'video', 0, true, true);
          else attachDirect(sourceUrl);
          probeDoneRef.current = true;
          probeSettledRef.current = true;
          setProbeDoneGen((n) => n + 1);
          setProbeSettled(true);
          return;
        }

        setAudioTracks(probed);
        const directIdx = decision.defaultAudioIndex;
        const targetIdx = decision.audioIndex;
        const targetUndecodable = decision.needAudioRemux;
        const needTrackSwitch = decision.needTrackSwitch;
        const needRemux = wantVideoH264 || targetUndecodable || needTrackSwitch;

        if (needRemux) {
          const remuxReason = targetUndecodable ? 'codec' : (wantVideoH264 && !needTrackSwitch ? 'video' : 'track');
          if (targetUndecodable && !needTrackSwitch && !wantVideoH264) toast(t('audioRemuxing'));
          startRemux(absUrl, targetIdx, keepTime, remuxReason, directIdx, wantVideoH264, true);
        } else {
          setAudioTrack(targetIdx);
          attachDirect(sourceUrl);
        }
        probeDoneRef.current = true;
        probeSettledRef.current = true;
        setProbeDoneGen((n) => n + 1);
        setProbeSettled(true);
      });
    };

    if (current.magnet && !current.isHls) {
      openTorrent({ magnet: current.magnet }).catch(() => {}).finally(() => {
        if (cancelled) return;
        attachNonHls(url);
      });
      return () => { cancelled = true; probeCtrl.abort(); };
    }

    if (current.isHls && Hls.isSupported()) {
      probeSettledRef.current = true;
      setProbeSettled(true);
      const hls = new Hls({
        enableWorker: true,
        startPosition: keepTime || -1,
        backBufferLength: 60,
        maxBufferHole: 0.5,
        enableCEA708Captions: false,
        enableWebVTT: false,
        enableIMSC1: false,
      });
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(el);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        const best = new Map<number, { height: number; i: number; br: number }>();
        hls.levels.forEach((l, i) => {
          const cur = best.get(l.height);
          if (l.height && (!cur || l.bitrate > cur.br)) best.set(l.height, { height: l.height, i, br: l.bitrate });
        });
        setHlsLevels([...best.values()].sort((a, b) => b.height - a.height));
        el.playbackRate = rateRef.current;
        el.play().catch(() => {});
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        const list: AudioTrackItem[] = hls.audioTracks.map((a, i) => {
          const cleanLang = normLang(a.lang) ? a.lang!.trim() : undefined;
          const cleanName = (a.name || '').trim();
          return { i, label: cleanName || cleanLang || `#${i + 1}`, lang: cleanLang, source: 'hls' };
        });
        setAudioTracks(list);
        const idx = wantSeriesLang ? list.findIndex((a) => !isCommentaryAudio(a) && normLang(a.lang, a.label) === wantSeriesLang) : -1;
        if (idx >= 0) { hls.audioTrack = idx; setAudioTrack(idx); }
        else setAudioTrack(hls.audioTrack);
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_e, data) => {
        if (typeof data?.id === 'number') setAudioTrack(data.id);
      });
      let mediaRecoveries = 0;
      let netRecoveries = 0;
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries++;
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRecoveries < 1) {
          netRecoveries++;
          hls.startLoad();
          return;
        }
        onSourceError('error');
      });
    } else {
      attachNonHls(url);
    }

    return () => {
      cancelled = true;
      probeCtrl.abort();
      if (webSourceAbortRef.current === probeCtrl) webSourceAbortRef.current = null;
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [current?.url, retryNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // slow-source watchdog
  const startedAt = useRef(0);
  useEffect(() => { startedAt.current = 0; }, [current?.url, retryNonce]);
  useEffect(() => {
    if (!current?.url || isLazyRdUrl(current.url) || fatal || sourcesOpen || debridSleepingRef.current || probing || nativeMode === 'on' || nativeRescue) return;
    if (!direct && !startedAt.current && !loadBudgetRef.current.done && budgetPaused) return;
    const isRemux = remuxRef.current.active;
    const limit = startedAt.current ? 25000 : current.torrentId ? 45000 : isRemux ? 25000 : 12000;
    if (!waiting && startedAt.current) return;
    const timer = setTimeout(() => {
      if (debridSleepingRef.current || placeholderHitRef.current || probingRef.current || nativeModeRef.current === 'on') return;
      const el = video.current;
      if (!el || el.paused) return;
      if (!direct && !startedAt.current && !loadBudgetRef.current.done) {
        const b = loadBudgetRef.current;
        const progress = { buffered: videoHasBuffer(el) };
        if (isBudgetExpired(b, Date.now(), progress)) {
          stopLoadBudget();
          return;
        }
        if (current.torrentId && hasRealProgress(b, progress)) return; // a web copy stuck at the start is replaced as before
      }
      onSourceError('slow');
    }, limit);
    return () => clearTimeout(timer);
  }, [direct, current?.url, waiting, playing, fatal, sourcesOpen, retryNonce, remuxGen, probing, nativeMode, nativeRescue, budgetPaused, onSourceError, stopLoadBudget]);

  // A copy that stops again and again (each time for less than the watchdog's limit) is swapped for an easier one.
  const stallsRef = useRef<Stall[]>([]);
  const seekedAtRef = useRef(0);
  const steadyRef = useRef(0);
  useEffect(() => { stallsRef.current = []; }, [current?.url]);
  useEffect(() => { steadyRef.current = 0; }, [videoId]);
  useEffect(() => {
    if (direct || !waiting || !firstFrame || holding || fatal || sourcesOpen || nativeMode === 'on' || !current?.url || !streams) return;
    const from = Date.now();
    // jumping to another place always waits a little: not the copy's fault
    if (from - seekedAtRef.current < 2000) return;
    const before = stallsRef.current;
    const check = () => {
      if (!startedAt.current || video.current?.paused || document.hidden || steadyRef.current >= 3 || manualUrlRef.current === current.url) return;
      if (!stallsTooOften(addStall(before, { from, to: Date.now() }))) return;
      const next = steadierCopy(current, streams, failedUrlsRef.current, badStreams(id),
        (s) => !!approvedQualityCopy.current || !gateOk.current || gateOk.current(s));
      if (!next) return;
      steadyRef.current += 1;
      failedUrlsRef.current = [...failedUrlsRef.current, current.url!];
      const at = getRealTime();
      if (at > 1) startAt.current = at;
      showSwitchingToast(t('steadierCopy'));
      setCurrent(next);
    };
    const iv = setInterval(check, 1000);
    return () => { clearInterval(iv); stallsRef.current = addStall(before, { from, to: Date.now() }); };
  }, [direct, waiting, firstFrame, holding, fatal, sourcesOpen, nativeMode, current?.url, streams]); // eslint-disable-line react-hooks/exhaustive-deps

  // native audio tracks (Safari, Electron with AudioVideoTracks, or Chromium with flag)
  const refreshNativeAudio = () => {
    const el = video.current as any;
    if (!el?.audioTracks || hlsRef.current || remuxRef.current.active) return;
    const raw = Array.from(el.audioTracks as ArrayLike<any>);
    if (raw.length <= 1) return;
    const list = mergeNativeAudioTracks(
      raw,
      probeTracksRef.current,
      (codec) => !isUndecodableCodec(codec, probeContainerRef.current),
    );
    setAudioTracks(list);
    const prevEnabled = raw.findIndex((a: any) => a.enabled);
    const currentItem = list.find((a) => a.nativeIndex === prevEnabled)
      || list.find((a) => a.nativeIndex !== undefined)
      || list[0];
    const want = anime ? seriesAudio(id) : (type === 'series' ? seriesAudioLang(id) : undefined);
    const desired = (manualAudioTrackRef.current !== null
      ? list.find((a) => a.i === manualAudioTrackRef.current)
      : undefined)
      || (want ? list.find((a) => !isCommentaryAudio(a) && normLang(a.lang, a.label) === want) : undefined)
      || currentItem;
    if (desired && desired.nativeIndex !== undefined && !isUndecodableCodec(desired.codec, probeContainerRef.current)) {
      if (desired.nativeIndex !== prevEnabled) {
        raw.forEach((a: any, i) => { a.enabled = i === desired.nativeIndex; });
        // Flush Chromium's audio pipeline when switching from the initial enabled track.
        el.currentTime = (el.currentTime || 0) + 0.001;
      }
      setAudioTrack(desired.i);
    } else if (currentItem) {
      setAudioTrack(currentItem.i);
    }
  };

  // ---------- audio switching ----------
  const selectAudioTrack = useCallback((a: AudioTrackItem) => {
    manualAudioTrackRef.current = a.i;
    autoSubKey.current = '';
    const norm = normLang(a.lang, a.label);
    if (type === 'series' && norm) setSeriesAudioLang(id, norm);
    if (anime && (norm === 'ja' || norm === 'en')) {
      setSeriesAudio(id, norm);
    }

    if (hlsRef.current) {
      hlsRef.current.audioTrack = a.i;
      setAudioTrack(a.i);
      return;
    }

    const el = video.current as any;
    const nativeIdx = a.nativeIndex ?? (a.source === 'native' ? a.i : undefined);
    const canNative = a.source === 'native' && nativeIdx !== undefined && el?.audioTracks?.length > nativeIdx
      && !isUndecodableCodec(a.codec, probeContainerRef.current) && !remuxRef.current.active;
    if (canNative) {
      const at = el.currentTime;
      const resume = !el.paused;
      Array.from(el.audioTracks as ArrayLike<any>).forEach((x: any, i) => { x.enabled = i === nativeIdx; });
      // Chromium keeps decoded frames from the previous track until its pipeline is flushed by a seek.
      el.currentTime = at + 0.001;
      silentWindowRef.current = null;
      if (resume) el.play().catch(() => {});
      setAudioTrack(a.i);
      return;
    }

    if (!current?.url || !ffmpegOkRef.current) return;
    // a browser track we could not match to the file: its number means nothing to the server
    if (a.source === 'native' && a.probeIndex === undefined) return;
    const curPos = getRealTime();
    const targetProbeIdx = a.probeIndex ?? a.i;
    const directIdx = probeTracksRef.current[0]?.i ?? 0;
    const badCodec = isUndecodableCodec(a.codec, probeContainerRef.current);
    const needVideo = videoNeedsH264Ref.current || remuxRef.current.videoH264;
    if (targetProbeIdx === directIdx && !badCodec && !needVideo) {
      if (remuxRef.current.active) stopRemuxToDirect(current.url, curPos, a.i);
      else setAudioTrack(a.i);
      return;
    }
    if (remuxRef.current.active && remuxRef.current.audioIdx === targetProbeIdx && remuxRef.current.videoH264 === needVideo) return;
    const prevProbeIdx = remuxRef.current.active
      ? remuxRef.current.audioIdx
      : (audioTracks.find((x) => x.i === audioTrack)?.probeIndex ?? directIdx);
    startRemux(current.url, targetProbeIdx, curPos, badCodec ? 'codec' : needVideo && targetProbeIdx === directIdx ? 'video' : 'track', prevProbeIdx, needVideo);
  }, [id, type, anime, current?.url, audioTrack, audioTracks, getRealTime, startRemux, stopRemuxToDirect]);

  // ---------- subtitles ----------
  const imdbVideoId = useMemo(() => {
    if (!imdbId) return videoId;
    if (type === 'movie') return imdbId;
    if (videoId.startsWith('tt')) return videoId;
    if (seasonNum !== undefined && epNum !== undefined) return `${imdbId}:${seasonNum}:${epNum}`;
    return videoId;
  }, [imdbId, type, videoId, seasonNum, epNum]);

  // Reset online subtitle state only when changing title / episode (not on copy failover).
  useEffect(() => {
    setSubTracks(null);
    setOrigOnlineSubs([]);
    setSubSel(null);
    setAutoTrEnabled(false);
    setAutoTrSourceTrack(null);
    setAutoTrSourceCues(null);
    setAutoTrSourceLoading(false);
    setAutoTrSourceErr(null);
    setCues([]);
    cuesTrackIdRef.current = null;
    cueLanguage.current = '';
    embeddedCuesCacheRef.current.clear();
    failedSubsRef.current.clear();
    sparseSubsRef.current.clear();
    autoFallbackCountRef.current = 0;
    autoSubKey.current = '';
    setSubErr(null);
  }, [videoId]);

  // On copy switch within the same videoId, keep fetched online subs so they re-score for the new file.
  useEffect(() => {
    if (!current?.url) return;
    setSubTracks((prev) => (prev ? prev.map((x) => (x.synced ? { ...x, synced: false } : x)) : prev));
    setSubSel((prev) => (prev?.embedded ? null : prev ? (prev.synced ? { ...prev, synced: false } : prev) : prev));
    if (subSelRef.current?.embedded) {
      setCues([]);
      cuesTrackIdRef.current = null;
      cueLanguage.current = '';
    }
    embeddedCuesCacheRef.current.clear();
    autoFallbackCountRef.current = 0;
    autoSubKey.current = '';
    setSubErr(null);
  }, [current?.url]);

  // Start ONLINE subtitles immediately (by IMDb id via addons + Wizdom + OpenSubtitles v3 fallback).
  useEffect(() => {
    if (!current?.url || isLazyRdUrl(current.url)) return;
    const subUrl = current.url;
    let live = true;
    let resolveWait!: () => void;
    const promise = new Promise<void>((resolve) => { resolveWait = resolve; });
    onlineSubsRef.current = { url: subUrl, done: false, hasEng: false, resolve: resolveWait, promise };
    setOnlineSubsDoneUrl('');
    const push = (list: SubtitleTrack[]) => {
      if (!live || !list.length) return;
      if (onlineSubsRef.current.url === subUrl && list.some((s) => s.lang === 'eng' && !isSignsSub(s))) {
        onlineSubsRef.current.hasEng = true;
        onlineSubsRef.current.resolve?.();
      }
      setSubTracks((prev) => mergeOnlineSubs(prev, list));
      const origExtra = list.filter((s) => s.lang !== 'heb' && s.lang !== 'eng');
      if (origExtra.length) setOrigOnlineSubs((prev) => mergeOrigSubs(prev, origExtra, judgeOptsRef.current.originalLang));
    };
    const markDone = () => {
      if (onlineSubsRef.current.url === subUrl) {
        onlineSubsRef.current.done = true;
        onlineSubsRef.current.resolve?.();
      }
      if (live) setOnlineSubsDoneUrl(subUrl);
    };
    (async () => {
      if (direct) {
        const ts = await torrentSubs(direct);
        if (live) {
          push(ts);
          setSubTracks((prev) => prev || []);
        }
        markDone();
        return;
      }
      let hash: string | null = null, size: number | null = null;
      if (!current.isHls) {
        try {
          // Never stall online subtitles for 20 s waiting for a range hash; cap at 1.5 s.
          const r = await Promise.race([
            api(`/api/hash?url=${encodeURIComponent(subUrl)}`).then((x) => x.json()),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
          ]);
          if (r) { hash = r.hash; size = r.size; }
        } catch { /* no hash: subtitles by title/id */ }
      }
      if (!live) return;
      const fn = releaseFilename(current) || englishTitle || undefined;
      const jobs: Promise<SubtitleTrack[]>[] = [
        getSubtitles(type, imdbVideoId, { hash, size, filename: fn }).catch(() => [] as SubtitleTrack[]),
      ];
      if (videoId !== imdbVideoId) {
        jobs.push(getSubtitles(type, videoId, { hash, size, filename: fn }).catch(() => [] as SubtitleTrack[]));
      }
      if (imdbId) {
        jobs.push(fetchWizdomSubs(imdbId, type === 'series' ? seasonNum : undefined, type === 'series' ? epNum : undefined));
      }
      if (current.torrentId) {
        jobs.push(torrentSubs({ url: subUrl, name: current.filename || '', torrentId: current.torrentId }));
      }
      // Publish each fast source immediately as it resolves so subtitles show without waiting for slow addons.
      const collected: SubtitleTrack[] = [];
      await Promise.all(jobs.map((p) => p.then((res) => {
        collected.push(...res);
        push(res);
      })));
      if (!live) return;
      const hasHe = collected.some((s) => s.lang === 'heb');
      const hasEn = collected.some((s) => s.lang === 'eng');
      if ((!hasHe || !hasEn) && imdbVideoId.startsWith('tt')) {
        const os = await fetchOpenSubtitlesV3(type, imdbVideoId, judgeOptsRef.current.originalLang);
        push(os);
      }
      if (live) setSubTracks((prev) => prev || []);
      markDone();
    })();
    return () => {
      live = false;
      resolveWait();
    };
  }, [current?.url, videoId, imdbVideoId, imdbId, type, seasonNum, epNum, direct]); // eslint-disable-line react-hooks/exhaustive-deps

  // For anime films, ALSO search online subtitles by English title (Ktuvit/Wizdom/OpenSubtitles).
  useEffect(() => {
    if (!current?.url || direct || type !== 'movie' || !englishTitle) return;
    if (!anime && origLang !== 'ja') return;
    const subUrl = current.url;
    let live = true;
    animeExtraPendingRef.current = true;
    const push = (list: SubtitleTrack[]) => {
      if (!live || !list.length) return;
      if (onlineSubsRef.current.url === subUrl && list.some((s) => s.lang === 'eng' && !isSignsSub(s))) {
        onlineSubsRef.current.hasEng = true;
        onlineSubsRef.current.resolve?.();
      }
      setSubTracks((prev) => mergeOnlineSubs(prev, list));
      const origExtra = list.filter((s) => s.lang !== 'heb' && s.lang !== 'eng');
      if (origExtra.length) setOrigOnlineSubs((prev) => mergeOrigSubs(prev, origExtra, judgeOptsRef.current.originalLang));
    };
    (async () => {
      try {
        const jobs: Promise<void>[] = [];
        // Query installed subtitle addons (Ktuvit/Wizdom/OpenSubtitles) explicitly with the English title.
        jobs.push(
          getSubtitles('movie', imdbVideoId, { filename: englishTitle })
            .then(push)
            .catch(() => {}),
        );
        // Search Wizdom by English title (catches anime films / compilation specials with alternate IMDb ids).
        jobs.push(
          fetchWizdomImdbByTitle(englishTitle, meta?.year).then(async (ids) => {
            if (!live || !ids.length) return;
            const extraIds = ids.filter((x) => x !== imdbId);
            for (const alt of extraIds) {
              if (!live) return;
              const [wz, addonSubs, os] = await Promise.all([
                fetchWizdomSubs(alt),
                getSubtitles('movie', alt, { filename: englishTitle }).catch(() => [] as SubtitleTrack[]),
                fetchOpenSubtitlesV3('movie', alt, judgeOptsRef.current.originalLang),
              ]);
              push([...wz, ...addonSubs, ...os]);
            }
          }).catch(() => {}),
        );
        // If the film had no IMDb id on meta, resolve via Cinemeta English search and fetch subtitles for it.
        if (!imdbId) {
          jobs.push(
            cinemetaSearch(englishTitle).then(async (items) => {
              if (!live) return;
              const hit = items.find((it) => it.type === 'movie' && it.imdbId && titlesClose(englishTitle, it.name));
              if (!hit?.imdbId) return;
              const [wz, addonSubs, os] = await Promise.all([
                fetchWizdomSubs(hit.imdbId),
                getSubtitles('movie', hit.imdbId, { filename: englishTitle }).catch(() => [] as SubtitleTrack[]),
                fetchOpenSubtitlesV3('movie', hit.imdbId, judgeOptsRef.current.originalLang),
              ]);
              push([...wz, ...addonSubs, ...os]);
            }).catch(() => {}),
          );
        }
        await Promise.all(jobs);
      } finally {
        animeExtraPendingRef.current = false;
        if (live) setAnimeExtraDoneGen((n) => n + 1);
      }
    })();
    return () => {
      live = false;
      animeExtraPendingRef.current = false;
    };
  }, [current?.url, direct, type, englishTitle, anime, origLang, imdbVideoId, imdbId, meta?.year]);

  // Anime subtitle failover: once both probe and addon subtitle fetches finish, require English subtitles
  // (embedded text track or addon subs); if missing, switch to another stream preferring one with English subs.
  useEffect(() => {
    if (!anime || direct || !current?.url || !ffmpegOkRef.current) return;
    if (manualUrlRef.current === current.url) return;
    if (!probeDoneRef.current || onlineSubsDoneUrl !== current.url || animeExtraPendingRef.current) return;
    if (probeHasEmbEngRef.current) return;
    const hasAddonEng = (subTracks || []).some((s) => s.lang === 'eng' && !isSignsSub(s));
    if (hasAddonEng) return;
    failoverRef.current(current, { preferEngSubs: true });
  }, [anime, direct, current, onlineSubsDoneUrl, probeDoneGen, animeExtraDoneGen, subTracks]);

  // Actual audio language being heard right now (never lies based on a saved pref that wasn't applied).
  const audioLang = useMemo(() => {
    const activeTrack = audioTracks.find((a) => a.i === audioTrack) || (audioTracks.length === 1 ? audioTracks[0] : undefined);
    if (activeTrack) {
      const n = normLang(activeTrack.lang, activeTrack.label);
      if (n) return n;
    }
    if (current?.audio === 'dub') return current.audioLangs[0] || 'en';
    if (current?.audioLangs.includes('en') && !current.audioLangs.includes('ja') && (anime || origLang !== 'en')) return 'en';
    return anime ? 'ja' : current?.audioLangs[0] || origLang || 'orig';
  }, [anime, audioTracks, audioTrack, current, origLang]);

  // Dub-matching subtitle ranking applies when English audio is a dub (original language is not English).
  const isEnglishDubAudio = audioLang === 'en' && (
    anime
    || (!!origLang && origLang !== 'en')
    || audioTracks.some((a) => !isCommentaryAudio(a) && normLang(a.lang, a.label) === 'ja')
  );
  const subAudioLang = isEnglishDubAudio ? 'en' : (audioLang === 'en' ? 'orig' : audioLang);
  const subAudioLangRef = useRef(subAudioLang);
  subAudioLangRef.current = subAudioLang;

  const chooseSub = useCallback((s: SubtitleTrack | null) => {
    manualSub.current = { key: current?.url || '', lang: s?.lang || 'off', trackId: s?.id };
    sessionSubLangRef.current = s?.lang || 'off';
    setAutoTrEnabled(false);
    setAutoTrSourceTrack(null);
    setAutoTrSourceCues(null);
    setAutoTrSourceLoading(false);
    setAutoTrSourceErr(null);
    setSubErr(null);
    autoFallbackCountRef.current = 0;
    if (s) {
      for (const x of allSubTracks || []) if (x.lang === s.lang) failedSubsRef.current.delete(x.id);
      failedSubsRef.current.delete(s.id);
      setSubSel({ ...s });
      setSubRetry((n) => n + 1);
    } else {
      setSubSel(null);
    }
    if (anime && (audioLang === 'ja' || audioLang === 'en')) {
      setSeriesSub(id, audioLang, s ? { lang: s.lang, dub: isDubMatch(s, allSubTracks) } : { lang: 'off' });
    }
  }, [anime, audioLang, id, allSubTracks, current?.url]);

  const autoSubKey = useRef('');
  useEffect(() => {
    if (!allSubTracks || autoTrEnabledRef.current) return;
    const key = (current?.url || '') + '|' + subAudioLang + '|' + (subTracks !== null ? '1' : '0')
      + '|' + (onlineSubsDoneUrl === current?.url ? '1' : '0')
      + '|' + (probedVideo?.fps || 0) + '|' + allSubTracks.map((s) => `${s.id}:${s.score}:${s.synced ? 1 : 0}`).join(',');
    if (autoSubKey.current === key) return;
    autoSubKey.current = key;
    autoFallbackCountRef.current = 0;
    const usable = allSubTracks.filter((s) => !failedSubsRef.current.has(s.id) && !sparseSubsRef.current.has(s.id));
    const sameStreamManual = !!(manualSub.current && manualSub.current.key === current?.url);
    const manualLang = sameStreamManual ? manualSub.current!.lang : (anime ? undefined : (sessionSubLangRef.current || undefined));
    const saved = anime && (audioLang === 'ja' || audioLang === 'en') ? getState().seriesPrefs[id]?.subs?.[audioLang] : undefined;
    const picked = pickImmediateSub(usable, {
      audio: subAudioLang,
      anime,
      saved,
      preferred: settings.preferredSub,
      uiLang: lang,
      manualLang,
      allowEmbedded: subTracks !== null,
    });
    const cur = subSelRef.current;
    const curLatest = cur ? allSubTracks.find((x) => x.id === cur.id) || cur : null;
    if (shouldKeepCurrentSub(cur, picked, usable, {
      audio: subAudioLang,
      preferredLang: settings.preferredSub,
      sameStreamManual,
      manualLang: sameStreamManual ? manualSub.current!.lang : undefined,
      manualTrackId: sameStreamManual ? manualSub.current!.trackId : undefined,
      playbackStarted: !!startedAt.current && !holdRef.current && onlineSubsDoneUrl === current?.url,
      cueLangReady: cueLanguage.current === cur?.lang,
      curFailedOrSparse: !!cur && (failedSubsRef.current.has(cur.id) || sparseSubsRef.current.has(cur.id)),
      curLatestScore: curLatest?.score ?? cur?.score ?? 0,
      curLatestSynced: !!curLatest?.synced,
    })) {
      return;
    }
    if (picked || subTracks !== null) setSubSel(picked);
  }, [allSubTracks, subTracks, audioLang, subAudioLang, probedVideo?.fps, current?.url, onlineSubsDoneUrl, autoTrEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Background embedded extraction: upgrade to embedded when better (dub match, embedded <-> embedded on audio switch, or embedded Hebrew).
  useEffect(() => {
    if (autoTrEnabledRef.current) return;
    if (!subSel || subSel.id === 'local' || !embeddedSubs.length || !allSubTracks?.length) return;
    const sameStreamManual = !!(manualSub.current && manualSub.current.key === current?.url);
    if (sameStreamManual) return;
    const wantedLang = !anime && (sessionSubLangRef.current === 'heb' || sessionSubLangRef.current === 'eng')
      ? sessionSubLangRef.current
      : settings.preferredSub;
    const embCandidates = orderSubs(
      embeddedSubs.filter((x) => !failedSubsRef.current.has(x.id) && !sparseSubsRef.current.has(x.id) && !isSignsSub(x)),
      subAudioLang,
    );
    const bestEmb = embCandidates.find((cand) => shouldSwitchToEmbedded(subSel, cand, subAudioLang, allSubTracks, wantedLang));
    if (!bestEmb) return;

    const cached = embeddedCuesCacheRef.current.get(bestEmb.url);
    if (cached && cached.length) {
      setSubSel({ ...bestEmb });
      return;
    }

    let live = true;
    const abort = new AbortController();
    streamEmbeddedVtt(bestEmb.url, bestEmb.lang, abort.signal, () => {}).then((finalCues) => {
      if (!live) return;
      const effDur = getEffDuration();
      if (isSparseSub(finalCues.length, effDur)) {
        sparseSubsRef.current.add(bestEmb.id);
        setEmbeddedSubs((list) => list.map((x) => (x.id === bestEmb.id ? { ...x, forced: true } : x)));
        return;
      }
      embeddedCuesCacheRef.current.set(bestEmb.url, finalCues);
      // Primary effect reads embeddedCuesCacheRef immediately with zero restart.
      setSubSel({ ...bestEmb });
    }).catch(() => {
      if (!live) return;
      failedSubsRef.current.add(bestEmb.id);
    });

    return () => { live = false; abort.abort(); };
  }, [subSel?.id, subSel?.embedded, embeddedSubs, allSubTracks, subAudioLang, settings.preferredSub, current?.url, getEffDuration]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch cues for the selected subtitle track (online JSON or streaming progressive WebVTT); auto-fallback on error/sparse.
  useEffect(() => {
    audioStopRef.current?.();
    audioStopRef.current = null;
    audioSyncKey.current = '';
    setSubSyncPending(false);
    setFamilyReady(false);
    setAutoTrSoundReady(false);
    timingOptionsRef.current = [0];
    speechBaseTimingRef.current = [0];
    speechBaseSyncNoteRef.current = null;
    setTimingOptions([0]);
    return () => {
      audioSyncKey.current = '';
      audioStopRef.current?.();
      audioStopRef.current = null;
    };
  }, [subSel, subRetry, current?.url, autoTrEnabled, autoTrTarget, autoTrSourceNonce]);

  useEffect(() => {
    cuesTrackIdRef.current = null;
    speechBaseCuesRef.current = null;
    speechBaseSyncNoteRef.current = null;
    setCues([]);
    setSyncNote(null);
    if (!subSel) { setSubErr(null); return; }
    let live = true; const abort = new AbortController();
    setSubErr(null);
    if (subSel.id === 'local') {
      cueLanguage.current = subSel.lang;
      cuesTrackIdRef.current = subSel.id;
      speechBaseCuesRef.current = { id: subSel.id, cues: localCues.current };
      setCues(localCues.current);
      setFamilyReady(true);
      return () => { live = false; abort.abort(); };
    }

    if (subSel.embedded) {
      const cached = embeddedCuesCacheRef.current.get(subSel.url);
      if (cached && cached.length) {
        cueLanguage.current = subSel.lang;
        cuesTrackIdRef.current = subSel.id;
        speechBaseCuesRef.current = { id: subSel.id, cues: cached };
        setCues(cached);
        setFamilyReady(true);
        return () => { live = false; abort.abort(); };
      }
    }

    const fetchOnlineCues = async (track: SubtitleTrack, signal: AbortSignal): Promise<Cue[]> => {
      const path = `/api/subtitle?url=${encodeURIComponent(track.url)}&lang=${track.lang}`;
      const r = await (runMode === 'server' ? fetch(path, { signal }) : api(path));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const list = Array.isArray(j?.cues) ? (j.cues as Cue[]) : [];
      if (!list.length) throw new Error('empty cues');
      return list;
    };
    const loadOnline = async (track: SubtitleTrack): Promise<Cue[]> => {
      const request = new AbortController();
      const stop = () => request.abort();
      abort.signal.addEventListener('abort', stop, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          fetchOnlineCues(track, request.signal),
          new Promise<never>((_, reject) => { timer = setTimeout(() => { request.abort(); reject(new Error('subtitle timeout')); }, 12000); }),
        ]);
      } finally { clearTimeout(timer); abort.signal.removeEventListener('abort', stop); }
    };

    const run = subSel.embedded
      ? streamEmbeddedVtt(subSel.url, subSel.lang, abort.signal, (partial) => {
          if (!live) return;
          setSubErr(null);
          cueLanguage.current = subSel.lang;
          setCues(partial);
        })
      : loadOnline(subSel);

    run.then(async (mine) => {
      if (!live) return;
      const effDur = getEffDuration();
      const sparseOrDurationBad = subSel.id !== 'local'
        && (isSparseSub(mine.length, effDur) || (!subSel.synced && hasCueDurationMismatch(mine, effDur)));
      if (sparseOrDurationBad) {
        const remaining = orderSubs(
          (allSubTracksRef.current || []).filter(
            (x) => x.lang === subSel.lang && x.id !== subSel.id && !failedSubsRef.current.has(x.id) && !sparseSubsRef.current.has(x.id),
          ),
          subAudioLangRef.current,
        );
        const nextFull = remaining.find((x) => !isSignsSub(x));
        if (nextFull && autoFallbackCountRef.current < 5) {
          sparseSubsRef.current.add(subSel.id);
          if (isSparseSub(mine.length, effDur)) {
            if (subSel.embedded) {
              setEmbeddedSubs((list) => list.map((x) => (x.id === subSel.id ? { ...x, forced: true } : x)));
            } else {
              setSubTracks((list) => (list ? list.map((x) => (x.id === subSel.id ? { ...x, forced: true } : x)) : list));
            }
          }
          autoFallbackCountRef.current++;
          setSubSel({ ...nextFull });
          return;
        }
      }
      if (subSel.embedded) embeddedCuesCacheRef.current.set(subSel.url, mine);
      autoFallbackCountRef.current = 0;
      setSubErr(null);
      cueLanguage.current = subSel.lang;
      cuesTrackIdRef.current = subSel.id;
      speechBaseCuesRef.current = { id: subSel.id, cues: mine };
      speechBaseSyncNoteRef.current = null;
      setCues(mine);
      if (subSel.synced || subSel.embedded) return;
      const usable = (x: SubtitleTrack) => !x.embedded && !isSignsSub(x) && x.id !== subSel.id && !failedSubsRef.current.has(x.id) && !sparseSubsRef.current.has(x.id);
      // A file whose lines run outside the film (e.g. every line hours late) is aligned to any other
      // subtitle, even one in another language and not marked as matching, since nothing could be worse.
      const timingBroken = hasCueDurationMismatch(mine, effDur);
      const onlineRef = (allSubTracksRef.current || []).find((x) => usable(x) && x.synced)
        || (timingBroken ? (allSubTracksRef.current || []).find((x) => usable(x) && x.lang !== subSel.lang) : undefined);
      let refCues: Cue[] = [];
      if (onlineRef) {
        refCues = await loadOnline(onlineRef).catch(() => [] as Cue[]);
      } else {
        const cachedEmb = (allSubTracksRef.current || []).find((x) => x.embedded && !isSignsSub(x) && x.id !== subSel.id && embeddedCuesCacheRef.current.has(x.url));
        if (cachedEmb) refCues = embeddedCuesCacheRef.current.get(cachedEmb.url) || [];
      }
      if (!live) return;
      if (!refCues.length) {
        const fam = await familyAlign(mine, subSel.id, loadOnline, () => live);
        if (!live || !fam) return;
        const aligned = applyAlignment(mine, fam);
        speechBaseCuesRef.current = { id: subSel.id, cues: aligned };
        speechBaseSyncNoteRef.current = { offset: fam.offset, ratio: fam.ratio };
        setCues(aligned);
        setSyncNote({ offset: fam.offset, ratio: fam.ratio });
        return;
      }
      const a = align(mine, refCues);
      if (worthApplying(a, mine, refCues)) {
        const aligned = applyAlignment(mine, a);
        speechBaseCuesRef.current = { id: subSel.id, cues: aligned };
        speechBaseSyncNoteRef.current = { offset: a.offset, ratio: a.ratio };
        setCues(aligned);
        setSyncNote({ offset: a.offset, ratio: a.ratio });
      }
    }).catch(() => {
      if (!live) return;
      failedSubsRef.current.add(subSel.id);
      const sameLang = orderSubs(
        (allSubTracksRef.current || []).filter((x) => x.lang === subSel.lang && !sparseSubsRef.current.has(x.id)),
        subAudioLangRef.current,
      );
      const fallback = autoFallbackCountRef.current < 5
        ? sameLang.find((x) => x.id !== subSel.id && !failedSubsRef.current.has(x.id))
        : undefined;
      if (fallback) {
        autoFallbackCountRef.current++;
        setSubSel({ ...fallback });
      } else {
        setSubErr(t('subLoadFailed'));
      }
    }).finally(() => { if (live) setFamilyReady(true); });

    return () => { live = false; abort.abort(); };
  }, [subSel, subRetry, current?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- automatic Hebrew subtitle translation (item 66) ----------
  const origSubTracks = useMemo(
    () => [...origOnlineSubs, ...origEmbeddedSubs],
    [origOnlineSubs, origEmbeddedSubs],
  );
  const hasHebrewTrack = useMemo(
    () => (allSubTracks || []).some((s) => s.lang === 'heb'),
    [allSubTracks],
  );
  const autoTrCandidates = useMemo(
    () => pickAutoTranslateCandidates({
      target: autoTrTarget,
      allSubTracks,
      origSubTracks,
      audio: subAudioLang,
      origLang,
      activeTrack: subSel,
      failedIds: failedSubsRef.current,
      sparseIds: sparseSubsRef.current,
    }),
    [allSubTracks, origSubTracks, subAudioLang, origLang, subSel, autoTrTarget],
  );
  const autoTrCandidatesRef = useRef(autoTrCandidates);
  autoTrCandidatesRef.current = autoTrCandidates;

  // Fetch source English / original-language cues when auto-translation is turned on without already-loaded cues.
  useEffect(() => {
    if (!autoTrEnabled || autoTrSourceCues?.length) {
      setAutoTrSourceLoading(false);
      return;
    }
    const candidates = autoTrCandidatesRef.current;
    if (!candidates.length) {
      setAutoTrSourceLoading(false);
      setAutoTrSourceErr(t('subAutoTranslateFailed'));
      return;
    }

    let live = true;
    const abort = new AbortController();
    setAutoTrSourceLoading(true);
    setAutoTrSourceErr(null);

    const fetchOnline = async (track: SubtitleTrack): Promise<Cue[]> => {
      const request = new AbortController();
      const stop = () => request.abort();
      abort.signal.addEventListener('abort', stop, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const path = `/api/subtitle?url=${encodeURIComponent(track.url)}&lang=${track.lang}`;
        return await Promise.race([
          (async () => {
            const r = await (runMode === 'server' ? fetch(path, { signal: request.signal }) : api(path));
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const j = await r.json();
            const list = Array.isArray(j?.cues) ? (j.cues as Cue[]) : [];
            if (!list.length) throw new Error('empty cues');
            return list;
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => { request.abort(); reject(new Error('subtitle timeout')); }, 12000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        abort.signal.removeEventListener('abort', stop);
      }
    };

    const loadCandidate = async (track: SubtitleTrack): Promise<Cue[]> => {
      if (track.id === 'local') {
        if (!localCues.current.length) throw new Error('empty cues');
        return localCues.current;
      }
      if (track.embedded) {
        const cached = embeddedCuesCacheRef.current.get(track.url);
        if (cached && cached.length) return cached;
        const extracted = await streamEmbeddedVtt(track.url, track.lang, abort.signal, () => {});
        embeddedCuesCacheRef.current.set(track.url, extracted);
        return extracted;
      }
      return fetchOnline(track);
    };

    (async () => {
      const effDur = getEffDuration();
      let bestSpare: { track: SubtitleTrack; cues: Cue[] } | null = null;
      for (const cand of candidates.slice(0, 4)) {
        if (!live || abort.signal.aborted) return;
        try {
          let loaded = await loadCandidate(cand);
          if (!live || abort.signal.aborted) return;
          if (!loaded.length) continue;
          const bad = cand.id !== 'local' && (isSparseSub(loaded.length, effDur) || (!cand.synced && hasCueDurationMismatch(loaded, effDur)));
          if (bad) {
            if (!bestSpare) bestSpare = { track: cand, cues: loaded };
            continue;
          }
          // Align non-synced source cues against any synced reference before translating so timing matches the video.
          if (!cand.synced) {
            const refOnline = (allSubTracksRef.current || []).find(
              (x) => !x.embedded && !isSignsSub(x) && x.id !== cand.id && x.synced && !failedSubsRef.current.has(x.id),
            );
            const refCachedEmb = (allSubTracksRef.current || []).find(
              (x) => x.embedded && !isSignsSub(x) && x.id !== cand.id && embeddedCuesCacheRef.current.has(x.url),
            );
            const refCues = refOnline
              ? await fetchOnline(refOnline).catch(() => [] as Cue[])
              : (refCachedEmb ? embeddedCuesCacheRef.current.get(refCachedEmb.url) || [] : []);
            if (!live || abort.signal.aborted) return;
            if (refCues.length) {
              const a = align(loaded, refCues);
              if (worthApplying(a, loaded, refCues)) {
                loaded = applyAlignment(loaded, a);
                setSyncNote({ offset: a.offset, ratio: a.ratio });
              }
            } else {
              // translate a source already moved to this copy's timing family, so the Hebrew lands in sync
              const fam = await familyAlign(loaded, cand.id, (tr) => fetchOnline(tr), () => live);
              if (!live || abort.signal.aborted) return;
              if (fam) {
                loaded = applyAlignment(loaded, fam);
                setSyncNote({ offset: fam.offset, ratio: fam.ratio });
              }
            }
          }
          autoTrBaseCuesRef.current = { id: cand.id, cues: loaded };
          setAutoTrSourceTrack(cand);
          setAutoTrSourceCues(loaded);
          setAutoTrSourceLoading(false);
          setAutoTrSourceErr(null);
          return;
        } catch {
          failedSubsRef.current.add(cand.id);
        }
      }
      if (!live || abort.signal.aborted) return;
      if (bestSpare) {
        autoTrBaseCuesRef.current = { id: bestSpare.track.id, cues: bestSpare.cues };
        setAutoTrSourceTrack(bestSpare.track);
        setAutoTrSourceCues(bestSpare.cues);
        setAutoTrSourceLoading(false);
        setAutoTrSourceErr(null);
        return;
      }
      setAutoTrSourceLoading(false);
      setAutoTrSourceErr(t('subAutoTranslateRetry'));
    })();

    return () => { live = false; abort.abort(); };
  }, [autoTrEnabled, autoTrSourceCues, autoTrSourceNonce, current?.url, getEffDuration, t]);

  const autoTrFrom = useMemo(() => {
    if (!autoTrSourceTrack) return 'auto';
    if (autoTrSourceTrack.lang === 'eng') return 'en';
    return normLang(autoTrSourceTrack.lang, autoTrSourceTrack.label) || normLang(origLang) || 'auto';
  }, [autoTrSourceTrack, origLang]);

  // Sound-based subtitle sync. PC: the local server measures 2.5 min of the film's speech in a few
  // seconds (/api/speech); phone/TV: the player listens ~2 min through the app's relay. Lines stay
  // hidden ('מסנכרן כתוביות…') until the timing is settled, so out-of-sync text is never shown.
  const soundTrack = autoTrEnabled ? autoTrSourceTrack : subSel;
  const soundCues = autoTrEnabled ? autoTrSourceCues : cues;
  const soundReady = autoTrEnabled ? !!autoTrSourceCues?.length : familyReady;
  const activeAudioObj = audioTracks.find((x) => x.i === audioTrack);
  const activeProbeAudioIdx = remuxRef.current.active
    ? remuxRef.current.audioIdx
    : (activeAudioObj?.probeIndex ?? (activeAudioObj?.source === 'probe' ? activeAudioObj.i : (probeTracksRef.current[0]?.i ?? 0)));
  useEffect(() => {
    const el = video.current;
    if (!el || !soundReady || !soundTrack || !soundCues?.length || (!autoTrEnabled && cuesTrackIdRef.current !== soundTrack.id)) return;
    if (soundTrack.embedded || soundTrack.synced || soundCues.length < 20) {
      setSyncDoneId(soundTrack.id);
      setSubSyncPending(false);
      if (autoTrEnabled) setAutoTrSoundReady(true);
      return;
    }
    if (runMode === 'server' && ffmpegOk === null) {
      setSubSyncPending(true);
      return;
    }
    const viaServer = runMode === 'server' && ffmpegOkRef.current && !!current?.url && /^https?:\/\//.test(current.url);
    // Wait until /api/probe has settled the playing audio track so /api/speech samples the real track index.
    if (viaServer && !probeSettledRef.current) {
      setSubSyncPending(true);
      return;
    }
    const key = JSON.stringify([soundTrack.id, current?.url, activeProbeAudioIdx, audioTrack, autoTrEnabled, autoTrTarget, subRetry, autoTrSourceNonce]);
    if (audioSyncKey.current === key) return;
    if (audioSyncKey.current) {
      audioStopRef.current?.();
      audioStopRef.current = null;
    }
    if (!viaServer && (document.documentElement.classList.contains('tv') || !canHear(el))) {
      setSyncDoneId(soundTrack.id);
      setSubSyncPending(false);
      if (autoTrEnabled) setAutoTrSoundReady(true);
      return;
    }
    setSubSyncPending(true);
    // the PC reads the sound from the file itself: no need to wait for playback
    if (!playing && !viaServer) return;
    audioStopRef.current?.();
    audioSyncKey.current = key;
    const baseline = autoTrEnabled
      ? (autoTrBaseCuesRef.current?.id === soundTrack.id ? autoTrBaseCuesRef.current.cues : soundCues)
      : (speechBaseCuesRef.current?.id === soundTrack.id ? speechBaseCuesRef.current.cues : soundCues);
    const request = new AbortController();
    let cancelled = false;
    let settled = false;
    const familyCands = (async () => {
      if (speechBaseTimingRef.current.length > 1) return [...speechBaseTimingRef.current];
      const pool = (allSubTracksRef.current || []).filter((x) => !x.embedded && !isSignsSub(x) && x.id !== soundTrack.id && (x.lang === 'eng' || x.lang === 'heb')).slice(0, 5);
      const out = [0];
      // fetched in parallel, merged in pool order
      const found = await Promise.all(pool.map(async (tr) => {
        if (cancelled) return null;
        try {
          const path = '/api/subtitle?url=' + encodeURIComponent(tr.url) + '&lang=' + tr.lang;
          const r = await (runMode === 'server' ? fetch(path, { signal: request.signal }) : api(path));
          const list: Cue[] = r.ok ? ((await r.json())?.cues || []) : [];
          return list.length ? align(baseline, list) : null;
        } catch { return null; }
      }));
      for (const a of found) {
        if (a && a.ratio === 1 && a.confidence >= 0.3 && a.matched >= 25 && !out.some((o) => Math.abs(o - a.offset) < 0.6)) out.push(Math.round(a.offset * 100) / 100);
      }
      return out;
    })();
    const finish = async (samples: { t: number; e: number }[] | null) => {
      if (settled || cancelled || audioSyncKey.current !== key) return;
      settled = true;
      // A stalled subtitle provider must not extend the speech deadline indefinitely.
      let familyTimer: ReturnType<typeof setTimeout> | undefined;
      const cands = await Promise.race([familyCands, new Promise<number[]>((resolve) => {
        familyTimer = setTimeout(() => resolve([0]), 2000);
      })]);
      clearTimeout(familyTimer);
      if (cancelled || audioSyncKey.current !== key) return;
      const r = samples ? bestSpeechShift(samples, baseline, 25, cands.length > 1 ? cands : []) : null;
      (window as any).__acSync = { via: viaServer ? 'server' : 'live', a: activeProbeAudioIdx, samples: samples?.length || 0, cands, r, debug: lastSpeechDebug };
      if (r && Math.abs(r.offset) >= 0.3) {
        const aligned = applyAlignment(baseline, { offset: r.offset, ratio: 1, matched: 0, confidence: 1 });
        if (autoTrEnabled) setAutoTrSourceCues(aligned); else setCues(aligned);
        setTimingOptions(cands.map((o) => Math.round((o - r.offset) * 100) / 100));
        setSyncNote({ offset: r.offset, ratio: 1 });
        // applied quietly: no message over the film
      } else {
        if (autoTrEnabled) {
          if (autoTrSourceCues !== baseline) setAutoTrSourceCues(baseline);
        } else if (cuesRef.current !== baseline) {
          setCues(baseline);
        }
        setTimingOptions(cands);
        setSyncNote(speechBaseSyncNoteRef.current);
      }
      setSubSyncPending(false);
      setSyncDoneId(soundTrack.id);
      if (autoTrEnabled) setAutoTrSoundReady(true);
      request.abort();
      stopListening?.();
    };
    const got: { t: number; e: number }[] = [];
    let liveStarted = false;
    // the file could not be read ahead in time (e.g. a slow torrent): start with the subtitle files' own
    // timing and keep listening while it plays; a confident result is applied quietly
    const listenLive = () => {
      if (liveStarted || cancelled || settled) return;
      liveStarted = true;
      request.abort();
      setSyncDoneId(soundTrack.id);
      setSubSyncPending(false);
      if (autoTrEnabled) setAutoTrSoundReady(true);
      stopListening = listenForSpeech(el, 120, (samples) => { void finish(samples); });
    };
    const giveUp = window.setTimeout(() => {
      if (viaServer && !got.length && !cancelled && canHear(el)) { listenLive(); return; }
      void finish(got.length ? got : null);
    }, viaServer ? 30000 : 180000);
    // phone/TV listen for about two minutes: the lines are not held back that long; they show after
    // 20 s with the best timing known so far, and the sound result still corrects them when it arrives
    const softReveal = viaServer ? 0 : window.setTimeout(() => {
      if (audioSyncKey.current === key) {
        setSubSyncPending(false);
        if (autoTrEnabled) setAutoTrSoundReady(true);
      }
    }, 20000);
    let stopListening: (() => void) | undefined;
    audioStopRef.current = () => { cancelled = true; request.abort(); stopListening?.(); window.clearTimeout(giveUp); window.clearTimeout(softReveal); };
    if (viaServer) {
      const a = activeProbeAudioIdx;
      const dur = getEffDuration() || 0;
      const here = Math.max(30, Math.round(getRealTime()));
      // a torrent downloads in order: read the sound just ahead (far windows would wait for pieces nobody has yet)
      const fromTorrent = !!current?.torrentId || current!.url!.includes('/api/torrent/');
      const starts = (fromTorrent ? [here] : [here, here + 700]).map((x) => (dur > 400 ? Math.min(x, dur - 200) : x)).filter((x, i, l) => l.indexOf(x) === i);
      Promise.all(starts.map((from) => fetch('/api/speech?url=' + encodeURIComponent(current!.url!) + '&from=' + from + '&dur=' + (fromTorrent ? 70 : 80) + '&a=' + a, { signal: request.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (Array.isArray(j?.samples)) for (const [tt, e] of j.samples as [number, number][]) got.push({ t: tt, e }); })
        .catch(() => null)))
        .then(() => {
          window.clearTimeout(giveUp);
          if (liveStarted) return;
          if (!got.length && !cancelled && canHear(el)) { listenLive(); return; }
          void finish(got.length ? got : null);
        });
    } else {
      stopListening = listenForSpeech(el, 120, (samples) => { window.clearTimeout(giveUp); void finish(samples); });
    }
  }, [soundTrack, soundReady, playing, current?.url, autoTrEnabled, autoTrTarget, subRetry, autoTrSourceNonce, audioTrack, activeProbeAudioIdx, remuxGen, probeSettled, ffmpegOk, t]); // eslint-disable-line react-hooks/exhaustive-deps
  // start once every subtitle source answered and the chosen track is synced (or none is chosen)
  useEffect(() => {
    if (!holding || !current?.url || onlineSubsDoneUrl !== current.url) return;
    if (soundTrack) {
      if (syncDoneId !== soundTrack.id) return;
      const id = window.setTimeout(releaseHold, 400);
      return () => window.clearTimeout(id);
    }
    // none chosen: the file's own (embedded) subtitles may still come from the probe
    const id = window.setTimeout(releaseHold, probeDoneRef.current ? 1500 : 4000);
    return () => window.clearTimeout(id);
  }, [holding, current?.url, onlineSubsDoneUrl, soundTrack, syncDoneId, probeDoneGen, releaseHold]);

  const autoTr = useAutoTranslate({
    enabled: autoTrEnabled && autoTrSoundReady && !!autoTrSourceCues?.length,
    sourceCues: autoTrSourceCues,
    from: autoTrFrom,
    to: autoTrTarget,
    title: englishTitle || meta?.name || undefined,
    titleId: imdbVideoId || videoId,
    release: currentReleaseName || currentReleaseId || undefined,
    sourceTrackId: autoTrSourceTrack?.id,
    priorityTime: getRealTime(),
    getPriorityTime: getRealTime,
  });

  const autoTrStatus: 'idle' | 'loading' | 'translating' | 'ready' | 'error' = !autoTrEnabled
    ? 'idle'
    : autoTrSourceErr
      ? 'error'
      : autoTrSourceLoading || !autoTrSourceCues?.length
        ? 'loading'
        : autoTr.status === 'idle'
          ? 'translating'
          : autoTr.status;

  const autoTrErrorMsg = autoTrSourceErr
    ? autoTrSourceErr
    : autoTr.status === 'error'
      ? t('subAutoTranslateRetry')
      : null;

  const prevAutoStatusRef = useRef(autoTrStatus);
  useEffect(() => {
    if (autoTrStatus === 'error' && prevAutoStatusRef.current !== 'error') {
      toast(t('subAutoTranslateFailed'));
    }
    prevAutoStatusRef.current = autoTrStatus;
  }, [autoTrStatus, t]);

  const startAutoTranslate = useCallback((target: 'he' | 'en' = 'he') => {
    if (autoTrEnabled && autoTrTarget === target && autoTrStatus !== 'error') return;
    const best = pickAutoTranslateCandidates({ target, allSubTracks, origSubTracks, audio: subAudioLang, origLang, activeTrack: subSel, failedIds: failedSubsRef.current, sparseIds: sparseSubsRef.current })[0];
    if (!best) return;
    setAutoTrTarget(target);
    manualSub.current = { key: current?.url || '', lang: target === 'he' ? 'heb-auto' : 'eng-auto', trackId: best.id };
    sessionSubLangRef.current = manualSub.current.lang;
    setSubErr(null);
    setAutoTrSourceErr(null);
    // Reload the source: displayed cues may still be in family/speech alignment, or already shifted.
    setAutoTrSourceTrack(best);
    setAutoTrSourceCues(null);
    setAutoTrSoundReady(false);
    setAutoTrSourceNonce((n) => n + 1);
    setSubSel(null);
    setAutoTrEnabled(true);
    flashOsd(t('subAutoTranslating'));
  }, [autoTrEnabled, autoTrTarget, autoTrStatus, allSubTracks, origSubTracks, subAudioLang, origLang, current?.url, subSel, flashOsd, t]);

  const retryAutoTranslate = useCallback(() => {
    setAutoTrSourceErr(null);
    if (!autoTrSourceCues?.length) {
      for (const c of autoTrCandidatesRef.current) failedSubsRef.current.delete(c.id);
      setAutoTrSourceNonce((n) => n + 1);
    } else {
      autoTr.retry();
    }
    flashOsd(t('subAutoTranslating'));
  }, [autoTrSourceCues, autoTr, flashOsd, t]);

  // ---------- progress ----------
  const save = useCallback(() => {
    const el = video.current;
    if (!el || !meta || sourcePending.current !== null || holdRef.current || nativeModeRef.current !== 'off') return;
    capturePlayedRanges();
    const pos = getRealTime();
    const effDur = getEffDuration();
    if (!effDur || !isFinite(effDur) || pos < 5) return;
    if (direct) {
      if (direct.torrentId) {
        saveProgress({
          id: direct.torrentId,
          file: Number(new URL(direct.url).searchParams.get('f') || 0),
          name: direct.name,
          position: pos,
          duration: effDur,
          at: Date.now(),
        });
      }
      savedAt.current = Date.now();
      return;
    }
    recordProgress({
      item: meta,
      videoId,
      season: seasonNum,
      episode: epNum,
      epTitle: episode?.title,
      epThumb: episode?.thumbnail,
      position: pos,
      duration: effDur,
      runtimeSec: metaRuntimeRef.current || probedDurRef.current || undefined,
      playedRanges: playedRangesRef.current,
    });
    savedAt.current = Date.now();
  }, [meta, videoId, seasonNum, epNum, episode, direct, capturePlayedRanges, getRealTime, getEffDuration]);

  useEffect(() => {
    const on = () => save();
    window.addEventListener('beforeunload', on);
    return () => { window.removeEventListener('beforeunload', on); save(); };
  }, [save]);

  // ---------- watch together ----------
  const party = useParty();
  const remoteUntil = useRef(0);
  const shareState = useCallback(() => {
    const el = video.current;
    if (!el || sourcePending.current !== null || getParty().status !== 'open' || Date.now() < remoteUntil.current) return;
    broadcast({ k: 'state', playing: !el.paused, time: getRealTime(), videoId, by: partyName() });
  }, [videoId, getRealTime]);

  useEffect(() => {
    if (party.status === 'open' && meta && !direct) broadcast({ k: 'title', type, id, videoId, name: meta.name });
  }, [party.status, party.people.length, meta, type, id, videoId, direct]);

  useEffect(() => onPartyMessage((m) => {
    const el = video.current;
    if (!el || m.k !== 'state' || m.videoId !== videoId) return;
    remoteUntil.current = Date.now() + 900;
    if (Math.abs(getRealTime() - m.time) > 1.5) seekTo(m.time, true);
    if (m.playing && el.paused) el.play().catch(() => {});
    if (!m.playing && !el.paused) { el.pause(); toast(`${m.by} ${t('partyPaused')}`); }
  }), [videoId, t, getRealTime, seekTo]);

  useEffect(() => {
    if (party.status !== 'open' || party.role !== 'host') return;
    const timer = setInterval(() => { const el = video.current; if (el && !el.paused) shareState(); }, 5000);
    return () => clearInterval(timer);
  }, [party.status, party.role, shareState]);

  // ---------- idle controls ----------
  const idleTimer = useRef<ReturnType<typeof setTimeout>>();
  const poke = useCallback(() => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    const delay = document.documentElement.classList.contains('tv') ? 5000 : 3200;
    idleTimer.current = setTimeout(() => setIdle(true), delay);
  }, []);
  useEffect(() => { poke(); return () => clearTimeout(idleTimer.current); }, [poke]);
  useEffect(() => { if (!playing || menu || barDragging) { setIdle(false); clearTimeout(idleTimer.current); } else poke(); }, [playing, menu, barDragging, poke]);
  // When controls auto-hide on TV, blur any hidden control so pressing OK never clicks an invisible button
  useEffect(() => {
    if (!idle || !playing || subtitleDragging || barDragging) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active.closest('.pl-layer') && !active.closest('.pl-menu')) {
      active.blur();
    }
  }, [idle, playing, subtitleDragging, barDragging]);

  // ---------- actions ----------
  const togglePlay = useCallback(() => {
    const el = video.current;
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => {});
      setFlash('play');
      if (isPhoneDevice() && !userExitedFsRef.current && !phoneImmersiveGestureRef.current && !document.fullscreenElement) {
        phoneImmersiveGestureRef.current = true;
        void requestPhoneImmersive(wrap.current);
      }
    } else {
      el.pause();
      setFlash('pause');
    }
    setTimeout(() => setFlash(null), 500);
  }, []);

  const seekBy = useCallback((d: number) => {
    const base = pendingSeekRef.current ?? getRealTime();
    seekTo(base + d, !remuxRef.current.active);
    poke();
  }, [getRealTime, seekTo, poke]);

  const handleStartOver = useCallback(() => {
    clearTimeout(startOverTimerRef.current);
    startOverFocusedRef.current = false;
    autoResumedRef.current = 0;
    startAt.current = 0;
    playedRangesRef.current = [];
    setStartOverOpen(false);
    const active = document.activeElement as HTMLElement | null;
    if (active?.classList.contains('pl-startover')) active.blur();
    seekTo(0, true);
    flashOsd(t('startOver'));
    poke();
  }, [seekTo, flashOsd, t, poke]);

  const toggleFs = useCallback(() => {
    const isFs = !!(document.fullscreenElement || (document as any).webkitFullscreenElement);
    if (isFs) {
      userExitedFsRef.current = true;
      exitPhoneImmersive();
    } else {
      userExitedFsRef.current = false;
      if (isPhoneDevice()) {
        void requestPhoneImmersive(wrap.current);
      } else {
        wrap.current?.requestFullscreen().catch(() => {});
      }
    }
  }, []);

  useEffect(() => {
    const on = () => setFs(!!(document.fullscreenElement || (document as any).webkitFullscreenElement));
    document.addEventListener('fullscreenchange', on);
    document.addEventListener('webkitfullscreenchange', on);
    return () => {
      document.removeEventListener('fullscreenchange', on);
      document.removeEventListener('webkitfullscreenchange', on);
    };
  }, []);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.volume = volume; el.muted = muted;
    localStorage.setItem('ac-vol', String(volume));
  }, [volume, muted]);
  useEffect(() => { if (video.current) video.current.playbackRate = rate; }, [rate]);
  // Attach any pending non-CORS fallback URL on a fresh <video>, and close AudioContext on unmount/remount.
  useEffect(() => {
    const el = video.current;
    if (el) {
      el.volume = volume;
      el.muted = muted;
      el.playbackRate = rateRef.current;
      const pending = pendingVideoSrcRef.current;
      if (pending) {
        pendingVideoSrcRef.current = null;
        el.removeAttribute('crossorigin');
        el.src = pending.url;
        if (pending.time > 0) el.currentTime = pending.time;
        // a film the viewer paused stays paused (the element itself is set to start on its own)
        if (pending.paused) { el.autoplay = false; el.pause(); } else el.play().catch(() => {});
      }
    }
    return () => { releaseAudioTap(el); };
  }, [videoKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchStream = (s: StreamInfo) => {
    if (!s.url) { setMenu(null); return; }
    clearTimeout(debridTimerRef.current);
    debridSleepingRef.current = false;
    debridCandidateRef.current = null;
    debridSinceRef.current = 0;
    placeholderHitRef.current = false;
    setDebridPreparing(false);
    setSourcesOpen(false);
    setFatal(false);
    if (s.url === current?.url && !fatal) { setMenu(null); return; }
    streamsVideoRef.current = videoId;
    resetLoadBudget();
    capturePlayedRanges();
    if (s.quality) targetQuality.current = s.quality;
    if (streams) setStreams(preferGood(demoteBad(rankStreams(streams, rankOpts(ffmpegOkRef.current)), badStreams(id)), id, anime));
    manualUrlRef.current = s.url;
    const pos = getRealTime();
    if (pos > 0 || !startAt.current) startAt.current = pos;
    save();
    setCurrent(s);
    if (s.url === current?.url) setRetryNonce((n) => n + 1);
    setMenu(null);
  };

  const selectAltAudio = (a: AltAudioOption) => {
    if (type === 'series') setSeriesAudioLang(id, a.lang);
    if (anime && (a.lang === 'ja' || a.lang === 'en')) {
      setSeriesAudio(id, a.lang);
      autoSubKey.current = '';
    }
    switchStream(a.stream);
  };

  // a film in a series: the next film, offered near the end like a next episode
  const [nextFilm, setNextFilm] = useState<FItem | null>(null);
  const [filmOpen, setFilmOpen] = useState(false);
  useEffect(() => {
    setNextFilm(null); setFilmOpen(false);
    const tt = meta?.imdbId || (id.startsWith('tt') ? id : '');
    if (type !== 'movie' || !tt) return;
    let live = true;
    getFranchise(tt, 'movie').then((f) => live && setNextFilm(f.next)).catch(() => {});
    return () => { live = false; };
  }, [type, id, meta?.imdbId]);

  const goNextFilm = useCallback(() => {
    if (!nextFilm) return;
    save();
    navigate(watchHref('movie', nextFilm.imdb, nextFilm.imdb), true);
  }, [nextFilm, save]);

  const reportBadCopy = () => {
    if (!current) return;
    markBad(id, current);
    const failed = current.url ? [...new Set([...failedUrlsRef.current, current.url])] : failedUrlsRef.current;
    failedUrlsRef.current = failed;
    const next = (streams ? nextBetter(current, streams, failed, badStreams(id), {}) : null) || engineFallback(streams, failed);
    const at = getRealTime();
    startAt.current = at > 1 ? at : startAt.current;
    toast(t(next ? 'badCopySwitching' : 'badCopyNoOther'));
    if (next) setCurrent(next);
  };

  // the app's own torrent engine: a copy with no data (15 s) or too slow (25 s) while loading
  // is swapped for the next one within the visit's loading budget
  useEffect(() => {
    const tid = current?.torrentId, url = current?.url;
    if (direct || !tid || !url || firstFrame || fatal || runMode !== 'server' || nativeMode === 'on') return;
    if (loadBudgetRef.current.done || loadBudgetRef.current.exhausted) return;
    let cancelled = false;
    const iv = setInterval(() => {
      if (cancelled) return;
      const b = loadBudgetRef.current;
      if (b.done || b.exhausted || b.paused) return;
      fetch(`./api/torrent/stats/${encodeURIComponent(tid)}`).then((r) => r.json()).then((j: { down?: number }) => {
        if (cancelled) return;
        const cur = loadBudgetRef.current;
        if (cur.done || cur.exhausted || cur.paused) return;
        const now = Date.now();
        const res = recordTorrentPoll(cur, Number(j?.down) || 0, now, { buffered: videoHasBuffer(video.current) });
        loadBudgetRef.current = res.next;
        if (res.action === 'stop') {
          clearInterval(iv);
          if (torrentPollTimerRef.current === iv) torrentPollTimerRef.current = undefined;
          stopLoadBudget();
          return;
        }
        if (res.action !== 'switch') return;
        clearInterval(iv);
        if (torrentPollTimerRef.current === iv) torrentPollTimerRef.current = undefined;
        failedUrlsRef.current = [...new Set([...failedUrlsRef.current, url])];
        const next = (streams && current ? nextBetter(current, streams, failedUrlsRef.current, badStreams(id), {}) : null)
          || engineFallback(streams, failedUrlsRef.current);
        const sw = recordAutoSwitch(loadBudgetRef.current, now, { isTorrent: true });
        loadBudgetRef.current = sw.next;
        if (next && sw.allowed) {
          showSwitchingToast(t('slowSourceSwitching'));
          setCurrent(next);
        } else if (debridCandidateRef.current) {
          scheduleDebridRetry(debridCandidateRef.current);
        } else {
          stopLoadBudget();
        }
      }).catch(() => {});
    }, 5000);
    torrentPollTimerRef.current = iv;
    return () => {
      cancelled = true;
      clearInterval(iv);
      if (torrentPollTimerRef.current === iv) torrentPollTimerRef.current = undefined;
    };
  }, [direct, current?.url, firstFrame, fatal, nativeMode, retryNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const goNext = useCallback(() => {
    if (!nextEp) return;
    save();
    navigate(watchHref(type, id, nextEp.id), true);
  }, [nextEp, save, type, id]);

  // the card counts down only while the video plays; at zero it moves on (Netflix-like)
  useEffect(() => {
    if (!nextOpen || !nextEp || !playing) return;
    const timer = window.setTimeout(goNext, nextCountdown * 1000);
    return () => window.clearTimeout(timer);
  }, [nextOpen, nextEp, playing, nextCountdown, goNext]);

  const leave = useCallback(() => {
    save();
    if (isPhoneDevice()) exitPhoneImmersive();
    // back always lands on the title's page (to pick another episode), not wherever the history happens to lead
    if (direct) { if (history.length > 1) back(); else navigate('/', true); }
    else navigate(titleHref(type, id), true);
  }, [save, type, id, direct]);

  // Android TV / phone Back button (ac-back): close sources/menu -> hide visible controls -> exit player
  const backHandlerRef = useRef<(e: Event) => void>(() => {});
  // TV Back inside a submenu steps up one level (subtitle Timing/Size/Position, More -> Quality/Party/Stats)
  const menuStepBack = () => {
    const sub = wrap.current?.querySelector<HTMLElement>('.pl-menu .sm-back');
    if (sub) { sub.click(); return true; }
    if (menu === 'quality' || menu === 'party' || menu === 'engine') { setMenu('more'); return true; }
    return false;
  };
  backHandlerRef.current = (e: Event) => {
    e.preventDefault();
    if (sourcesOpen) { setSourcesOpen(false); return; }
    const tv = document.documentElement.classList.contains('tv');
    if (menu && tv && menuStepBack()) return;
    if (menu) { setMenu(null); return; }
    if (qualityGate) { leave(); return; }
    if (tv && !idle && playing && firstFrame && !fatal && nativeModeRef.current === 'off') {
      clearTimeout(idleTimer.current);
      setIdle(true);
      const active = document.activeElement as HTMLElement | null;
      if (active && active.closest('.pl-layer')) active.blur();
      return;
    }
    leave();
  };
  useEffect(() => {
    const onBack = (e: Event) => backHandlerRef.current(e);
    window.addEventListener('ac-back', onBack);
    return () => window.removeEventListener('ac-back', onBack);
  }, []);

  // Single persistent keydown listener delegating to latest handler ref (no listener churn).
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    const tv = document.documentElement.classList.contains('tv');
    const k = e.key.toLowerCase();
    const backKey = k === 'escape' || k === 'goback' || k === 'browserback';
    // TV: Back still works while a form control (the Episodes season <select>) has focus
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName) && !(tv && backKey)) return;
    if (qualityGate || sourcesOpen) return;

    // TV remote Back / Escape: close menu -> hide visible controls -> exit player
    if (backKey) {
      e.preventDefault();
      if (menu && tv && menuStepBack()) return;
      if (menu) { setMenu(null); return; }
      if (tv && !idle && playing && firstFrame && !fatal && nativeModeRef.current === 'off') {
        clearTimeout(idleTimer.current);
        setIdle(true);
        const active = document.activeElement as HTMLElement | null;
        if (active && active.closest('.pl-layer')) active.blur();
        return;
      }
      if (!document.fullscreenElement) leave();
      return;
    }

    // Dedicated Android TV remote controls (OK = play/pause + show controls, Left/Right = seek or step buttons, Up/Down = controls/tracks)
    if (tv && !menu) {
      const root = wrap.current;
      const active = document.activeElement as HTMLElement | null;
      const controlsHidden = idle && playing && !subtitleDragging;
      const bar = root?.querySelector<HTMLElement>('.pl-controls') || null;
      const progressEl = root?.querySelector<HTMLElement>('.pl-progress') || null;
      const topBtn = root?.querySelector<HTMLElement>('.pl-top button') || null;
      const skipBtn = root?.querySelector<HTMLElement>('.pl-skip') || null;
      const startOverBtn = root?.querySelector<HTMLElement>('.pl-startover') || null;
      const promptBtns = [startOverBtn, skipBtn].filter((b): b is HTMLElement => !!b);
      const nextBtns = root ? [...root.querySelectorAll<HTMLElement>('.pl-next button:not([disabled])')] : [];
      const barBtns = bar ? [...bar.querySelectorAll<HTMLElement>('button:not(.tv-hide):not([disabled])')].filter((b) => b.offsetParent !== null) : [];
      const inBar = !!bar && !!active && bar.contains(active);
      const onProgress = !!progressEl && active === progressEl;
      const inTop = !!active && !!active.closest('.pl-top');
      const inNext = !!active && !!active.closest('.pl-next');
      const onPrompt = (!!active && promptBtns.includes(active)) || inNext;

      if (k === 'mediaplaypause' || k === 'mediaplay' || k === 'mediapause') {
        e.preventDefault();
        togglePlay();
        poke();
        return;
      }
      if (k === 'mediafastforward' || k === 'mediarewind') {
        e.preventDefault();
        const delta = k === 'mediafastforward' ? 10 : -10;
        seekBy(delta);
        flashOsd(delta > 0 ? '+10s' : '-10s');
        return;
      }
      if (k === 'enter' || k === ' ') {
        if (statusOpen) {
          if (active?.closest('.pl-status')) {
            poke();
            return; // let focused error-panel button's click run
          }
          const btn = root?.querySelector<HTMLElement>('.pl-status .btn-primary:not([disabled]), .pl-status button:not([disabled])');
          if (btn) {
            e.preventDefault();
            btn.focus({ preventScroll: true });
            btn.click();
          }
          return;
        }
        if (controlsHidden) {
          if (onPrompt) { poke(); return; }
          e.preventDefault();
          togglePlay();
          poke();
          return;
        }
        if (inBar || inTop || onPrompt || active?.closest('.pl-status')) {
          poke();
          return; // let focused button's click run
        }
        e.preventDefault();
        togglePlay();
        poke();
        return;
      }
      if (k === 'arrowleft' || k === 'arrowright') {
        e.preventDefault();
        if (!controlsHidden && inBar && barBtns.length) {
          const idx = barBtns.indexOf(active!);
          const step = k === 'arrowright' ? 1 : -1;
          const next = barBtns[Math.max(0, Math.min(barBtns.length - 1, idx + step))];
          next?.focus({ preventScroll: true });
          poke();
          return;
        }
        // the Next card keeps its own Left/Right even after the controls auto-hide
        if (inNext && nextBtns.length) {
          const idx = nextBtns.indexOf(active!);
          const step = k === 'arrowright' ? 1 : -1;
          nextBtns[Math.max(0, Math.min(nextBtns.length - 1, idx + step))]?.focus({ preventScroll: true });
          poke();
          return;
        }
        if (active && promptBtns.includes(active) && promptBtns.length > 1) {
          const idx = promptBtns.indexOf(active);
          const step = k === 'arrowright' ? 1 : -1;
          promptBtns[Math.max(0, Math.min(promptBtns.length - 1, idx + step))]?.focus({ preventScroll: true });
          poke();
          return;
        }
        const delta = k === 'arrowright' ? 10 : -10;
        seekBy(delta);
        flashOsd(delta > 0 ? '+10s' : '-10s');
        return;
      }
      if (k === 'arrowdown') {
        e.preventDefault();
        poke();
        if (controlsHidden) {
          barBtns[0]?.focus({ preventScroll: true });
          return;
        }
        if (inTop) {
          (promptBtns[0] || progressEl || barBtns[0])?.focus({ preventScroll: true });
        } else if (onPrompt) {
          (progressEl || barBtns[0])?.focus({ preventScroll: true });
        } else if (onProgress || !inBar) {
          barBtns[0]?.focus({ preventScroll: true });
        }
        return;
      }
      if (k === 'arrowup') {
        e.preventDefault();
        poke();
        if (controlsHidden) {
          const tracksBtn = bar?.querySelector<HTMLElement>('[data-tv-tracks]') || null;
          (promptBtns[0] || nextBtns[0] || tracksBtn || progressEl || barBtns[0])?.focus({ preventScroll: true });
          return;
        }
        if (inBar) {
          (progressEl || promptBtns[0] || topBtn)?.focus({ preventScroll: true });
        } else if (onProgress) {
          (promptBtns[0] || nextBtns[0] || topBtn)?.focus({ preventScroll: true });
        } else if (onPrompt) {
          // Skip / Start over / Next prompt sits above the progress bar: Up goes on to the top bar, never back down
          topBtn?.focus({ preventScroll: true });
        } else if (!inTop) {
          (progressEl || topBtn)?.focus({ preventScroll: true });
        }
        return;
      }
      return;
    }

    if (k === ' ' || k === 'k' || (k === 'enter' && !menu && !(e.target as HTMLElement)?.closest?.('button'))) { e.preventDefault(); togglePlay(); }
    else if (k === 'mediaplaypause') togglePlay();
    else if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && (k === 'arrowright' || k === 'arrowleft')) {
      const chs = normalizeChapters(chaptersRef.current, getEffDuration());
      if (chs.length >= 2) {
        e.preventDefault();
        const hit = chapterJumpTarget(chs, pendingSeekRef.current ?? getRealTime(), getEffDuration(), k === 'arrowright' ? 1 : -1);
        if (hit) {
          seekTo(hit.chapter.start, true);
          const lbl = hit.chapter.title || `${t('chapter')} ${hit.index + 1}`;
          flashOsd(`${lbl} · ${fmt(hit.chapter.start)}`);
        }
      }
    }
    else if (k === 'arrowright') seekBy(10);
    else if (k === 'arrowleft') seekBy(-10);
    else if (k === 'arrowup') { e.preventDefault(); setVolume((v) => Math.min(1, v + 0.1)); setMuted(false); }
    else if (k === 'arrowdown') { e.preventDefault(); setVolume((v) => Math.max(0, v - 0.1)); }
    else if (k === 'f') toggleFs();
    else if (k === 'm') setMuted((m) => !m);
    else if (k === 'c') {
      if (subSel || autoTrEnabled) {
        chooseSub(null);
      } else {
        const pref = settings.preferredSub === 'off' ? null : settings.preferredSub;
        const pool = allSubTracks || [];
        const pick = (pref && orderSubs(pool.filter((x) => x.lang === pref), subAudioLang)[0]) || orderSubs(pool, subAudioLang)[0] || null;
        chooseSub(pick);
      }
    }
    else if (k === 'g') {
      const next = Math.round((offset - 0.25) * 100) / 100;
      setOffset(next);
      flashOsd(`${t('subSync')} ${next > 0 ? '+' : ''}${next.toFixed(2)}s`);
    }
    else if (k === 'h') {
      const next = Math.round((offset + 0.25) * 100) / 100;
      setOffset(next);
      flashOsd(`${t('subSync')} ${next > 0 ? '+' : ''}${next.toFixed(2)}s`);
    }
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      const next = Math.min(1.8, Math.round((settings.subtitleSize + 0.05) * 100) / 100);
      updateSettings({ subtitleSize: next });
      flashOsd(`${t('subSize')} ${Math.round(next * 100)}%`);
    }
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '-' || e.key === '_')) {
      e.preventDefault();
      const next = Math.max(0.5, Math.round((settings.subtitleSize - 0.05) * 100) / 100);
      updateSettings({ subtitleSize: next });
      flashOsd(`${t('subSize')} ${Math.round(next * 100)}%`);
    }
    else if (k === 'n') goNext();
    poke();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---------- derived ----------
  const qualities = useMemo(() => {
    if (!streams || !current) return [];
    const sameAudio = streams.filter((s) => s.url && (!anime || s.audioLangs.join() === current.audioLangs.join() || s.audio === current.audio));
    const pool = sameAudio.length ? sameAudio : streams;
    const by = new Map<number, StreamInfo>();
    for (const s of pool) if (!by.has(s.quality)) by.set(s.quality, s);
    return [...by.entries()].sort((a, b) => b[0] - a[0]).map(([q, s]) => ({ q, s }));
  }, [streams, current, anime]);

  // Source-switch fallback when internal multi-track switching is unavailable (or has <= 1 language).
  const hasRealAudioChoices = audioMenu.length > 1;
  const altAudio = useMemo(() => {
    if (!streams || !current || hasRealAudioChoices) return [];
    return pickAltAudioStreams(streams, current, {
      anime,
      origLang,
      hasFfmpeg: !!ffmpegOk,
      failedUrls: failedUrlsRef.current,
    });
  }, [streams, current, hasRealAudioChoices, anime, origLang, ffmpegOk]);
  const hasAltAudioChoices = !hasRealAudioChoices && altAudio.length > 1;
  const hasAudioOptions = hasRealAudioChoices || hasAltAudioChoices;

  // Check next-episode / next-film prompts directly on timeupdate (no per-tick React state).
  const checkEndPrompts = useCallback(() => {
    const d = getEffDuration();
    if (!d) return;
    const now = getRealTime();
    const rem = d - now;
    const sk = skipsRef.current;
    // skip-intro / skip-recap button only while inside them (never skips by itself)
    const inside = (r?: { start: number; end: number }) => !!r && now >= r.start - 0.5 && now < r.end - 3;
    const want = inside(sk.recap) ? 'recap' : inside(sk.intro) ? 'intro' : null;
    if (want !== skipPrompt) setSkipPrompt(want);
    // next episode: a button from the credits on; the countdown only in the file's last seconds (the
    // credits are not the end: a closing scene or a preview may follow them)
    const plan = episodeEndPlan(sk, d);
    const hint = !!nextEp && d > 120 && now >= plan.offerAt && now < plan.countdownAt && rem > 0;
    if (hint !== nextHint) setNextHint(hint);
    if (nextEp && settings.autoplayNext && d > 120 && now >= plan.countdownAt && rem > 0 && !nextOpen && !nextDismissedRef.current) {
      setNextCountdown(Math.max(1, Math.min(8, rem)));
      setNextOpen(true);
    } else if (nextOpen && now < plan.countdownAt - 5) {
      setNextOpen(false);
    setNextHint(false);
    }
    const tail = Math.min(480, Math.max(120, d * 0.04));
    if (nextFilm && d > 1200 && rem < tail && rem > 0 && !filmOpen) setFilmOpen(true);
    else if (rem > tail + 30 && filmOpen) setFilmOpen(false);
  }, [getEffDuration, getRealTime, nextEp, nextFilm, nextOpen, nextHint, filmOpen, settings.autoplayNext, skipPrompt]);

  // Safety-net silent-audio detector: if video plays > 8 s while webkitAudioDecodedByteCount stays 0,
  // escalate first to remux-AAC (on PC), then failover to the next source.
  const checkSilentAudio = useCallback((el: HTMLVideoElement) => {
    if (silentStageRef.current === 'done' || !current?.url || nativeModeRef.current === 'on') return;
    if (placeholderHitRef.current || debridSleepingRef.current || probingRef.current) return;
    if (el.paused || el.seeking || el.readyState < 3 || el.muted || el.volume === 0 || sourcePending.current !== null) {
      silentWindowRef.current = null;
      return;
    }
    const v = el as any;
    const isRemux = remuxRef.current.active;
    const canRemux = ffmpegOkRef.current && !current.isHls;
    const res = evaluateSilence(silentWindowRef.current, {
      now: Date.now(),
      pos: el.currentTime,
      audioDecodedBytes: typeof v.webkitAudioDecodedByteCount === 'number' ? v.webkitAudioDecodedByteCount : undefined,
      videoDecodedBytes: typeof v.webkitVideoDecodedByteCount === 'number' ? v.webkitVideoDecodedByteCount : undefined,
      mozHasAudio: typeof v.mozHasAudio === 'boolean' ? v.mozHasAudio : undefined,
      canRemux,
      alreadyRemux: isRemux || silentStageRef.current === 'remux',
    });
    silentWindowRef.current = res.nextWindow;
    if (res.action === 'ok') {
      silentStageRef.current = 'done';
      return;
    }
    if (res.action === 'remux') {
      silentStageRef.current = 'remux';
      toast(t('audioRemuxing'));
      startRemux(current.url, audioTrack || 0, getRealTime(), 'codec', audioTrack || 0, videoNeedsH264Ref.current, true);
      return;
    }
    if (res.action === 'failover') {
      silentStageRef.current = 'done';
      failoverRef.current(current, { preferCompatibleAudio: !ffmpegOkRef.current });
    }
  }, [current, audioTrack, getRealTime, startRemux, t]);

  // Safety-net stutter detector: on > 15% dropped frames over 12 s, switch to the next good H.264 copy
  // (keeping position); fall back to high-quality H.264 transcode only when no smooth copy exists.
  const checkFrameDrops = useCallback((el: HTMLVideoElement) => {
    if (!current?.url || current.isHls || remuxRef.current.videoH264 || nativeModeRef.current === 'on') return;
    if (el.paused || el.seeking || el.readyState < 3 || sourcePending.current !== null || document.visibilityState === 'hidden') {
      dropWindowRef.current = null;
      return;
    }
    if (typeof el.getVideoPlaybackQuality !== 'function') return;
    const q = el.getVideoPlaybackQuality();
    const res = evaluateFrameDrops(dropWindowRef.current, {
      now: Date.now(),
      dropped: q.droppedVideoFrames,
      total: q.totalVideoFrames,
    });
    dropWindowRef.current = res.nextWindow;
    if (!res.trigger) return;
    dropWindowRef.current = null;
    const curPos = getRealTime();
    const alt = !direct && streams && autoSwitchRef.current < 5
      ? nextSmoothSource(current, streams, failedUrlsRef.current, badStreams(id), {
          knownProbes: probeCacheRef.current,
          judgeOpts: { ...judgeOptsRef.current, expectedRuntimeSec: metaRuntimeRef.current },
          allowUncachedRd: false,
        })
      : null;
    if (alt) {
      capturePlayedRanges();
      // left for this viewing only, not remembered as bad: the film itself is fine, this device was slow
      if (!failedUrlsRef.current.includes(current.url)) failedUrlsRef.current = [...failedUrlsRef.current, current.url];
      autoSwitchRef.current += 1;
      manualUrlRef.current = null;
      startAt.current = curPos > 1 ? curPos : startAt.current;
      toast(t('switchingSmoother'));
      setCurrent(alt);
      return;
    }
    if (ffmpegOkRef.current && h264EncoderRef.current) {
      videoNeedsH264Ref.current = true;
      const activeAudioIdx = remuxRef.current.active ? remuxRef.current.audioIdx : (audioTrack || 0);
      startRemux(current.url, activeAudioIdx, curPos, 'video', activeAudioIdx, true);
    }
  }, [current, direct, streams, id, audioTrack, getRealTime, capturePlayedRanges, startRemux, t]);

  const title = pickAppTitle({
    lang,
    metaName: meta?.name,
    heName: locTitleMatch?.he,
    enName: locTitleMatch?.en,
    originalName: meta?.originalName,
    searchName: meta?.searchName,
  });
  const loadTitle = seasonArt.name && !hasCjkOrKana(seasonArt.name) && !(lang === 'en' && hasHebrew(seasonArt.name))
    ? seasonArt.name
    : title;
  const seasonPrefix = seasonArt.name && seasonArt.name !== title && !hasCjkOrKana(seasonArt.name) ? `${seasonArt.name} · ` : '';
  const subtitle = episode
    ? `${seasonPrefix}${t('season')} ${episode.season} · ${t('episode')} ${episode.episode}${episode.title ? ' · ' + episode.title : ''}`
    : meta?.year || '';
  const displayedCues = autoTrEnabled ? (autoTr.cues || []) : cues;

  // ---- TV: hand the copy to the APK's own player (hardware decoding, like Stremio) ----
  // The web player still finds a copy that really plays (not a Real-Debrid "downloading" placeholder),
  // held paused behind the loading screen; once the subtitles are ready the native player takes over.
  const nativeStartedRef = useRef('');
  // one failure (e.g. a format this TV cannot decode) and the web player keeps this title
  const nativeFailedRef = useRef(false);
  const nativeNetRetries = useRef(0);
  const rescueFailedRef = useRef(onSourceError);
  rescueFailedRef.current = onSourceError;
  const nativeLastPosRef = useRef(0);
  const [subsWaitOver, setSubsWaitOver] = useState(false);
  useEffect(() => {
    setSubsWaitOver(false);
    if (!firstFrame && nativeRescue !== current?.url) return;
    const t = window.setTimeout(() => setSubsWaitOver(true), 12000);
    return () => window.clearTimeout(t);
  }, [current?.url, firstFrame, nativeRescue]);
  // Never wait longer than 6 s for subtitle alignment after the online subtitle search answered.
  const [subsAfterOnlineOver, setSubsAfterOnlineOver] = useState(false);
  useEffect(() => {
    setSubsAfterOnlineOver(false);
    if (!current?.url || onlineSubsDoneUrl !== current.url) return;
    const t = window.setTimeout(() => setSubsAfterOnlineOver(true), 6000);
    return () => window.clearTimeout(t);
  }, [current?.url, onlineSubsDoneUrl]);
  useEffect(() => {
    nativeFailedRef.current = false;
    nativeNetRetries.current = 0;
    nativeStartedRef.current = '';
    if (direct || !document.documentElement.classList.contains('tv')) return;
    let live = true;
    void nativePlayerSupported().then((ok) => { if (ok && live && !nativeFailedRef.current) setNativeMode('wait'); });
    return () => { live = false; };
  }, [direct, videoId]);
  useEffect(() => {
    const url = current?.url;
    if (nativeMode !== 'wait' || !url || !url.startsWith('http') || !meta || (!firstFrame && nativeRescue !== url) || nativeStartedRef.current === url) return;
    // a real film or episode, not a 30-second placeholder clip
    if ((nativeRescue !== url && getEffDuration() < 300) || placeholderHitRef.current) return;
    // start with everything in place: the subtitles found and (when one is chosen) loaded and synced
    const subsReady = onlineSubsDoneUrl === url
      && (subsAfterOnlineOver
        || ((!subSel || (!!cues?.length && (subSel.synced || subSel.embedded || familyReady)))
          && (!autoTrEnabled || !!autoTr.cues?.length)));
    if (!subsReady && !subsWaitOver) return;
    if (!skipsSettled && !subsWaitOver) return;
    nativeStartedRef.current = url;
    const el = video.current;
    const startSec = Math.max(startAt.current || 0, getRealTime() || 0);
    nativeLastPosRef.current = startSec;
    // Mark native mode synchronously before tearing down web media so unload events cannot trigger error/save.
    nativeModeRef.current = 'on';
    setNativeMode('on');
    // Free WebView video buffers, HTTP sockets, HLS workers, and web-only remux work before ExoPlayer starts.
    webSourceAbortRef.current?.abort();
    webSourceAbortRef.current = null;
    clearTimeout(remuxSeekTimer.current);
    clearTimeout(debridTimerRef.current);
    pendingSeekRef.current = null;
    remuxRef.current = { active: false, url: '', audioIdx: 0, start: 0, reason: 'none', prevAudioIdx: 0, videoH264: false };
    remuxStartRef.current = 0;
    remuxNeedsStart.current = false;
    sourcePending.current = null;
    relayRef.current = null;
    dropWindowRef.current = null;
    silentWindowRef.current = null;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    unloadWebVideo(el);
    const list = displayedCues?.length ? [{ vtt: cuesToVtt(displayedCues, offset), label: subSel?.label || (autoTrEnabled ? 'auto' : ''), lang: subSel?.lang || autoTrTarget }] : [];
    // what the TV reports about its own playback, kept on the account (read from the PC when it stutters)
    const report = (diag?: string) => {
      if (diag) updateSettings({ tvPlaybackReport: `${new Date().toISOString()} ${meta.name} | ${diag}` });
    };
    const record = (pos: number, dur: number, diag?: string) => {
      report(diag);
      if (pos > 0) nativeLastPosRef.current = pos;
      if (!dur || pos < 5) return;
      recordProgress({ item: meta, videoId, season: seasonNum, episode: epNum, epTitle: episode?.title, epThumb: episode?.thumbnail, position: pos, duration: dur, runtimeSec: metaRuntimeRef.current || dur });
    };
    void playNative({
      url,
      title: meta.name,
      subtitle: type === 'series' ? [seasonNum !== undefined ? `S${seasonNum}E${epNum}` : '', episode?.title].filter(Boolean).join(' · ') : undefined,
      startMs: Math.round(startSec * 1000),
      audioLang: (anime ? seriesAudio(id) : origLang) || undefined,
      subtitles: list,
      subtitleIndex: list.length ? 0 : -1,
      mimeType: current?.isHls ? 'application/x-mpegURL' : undefined,
      // skip intro and the next episode inside the TV player too
      skipIntro: skipsRef.current.intro ? { startMs: Math.round(skipsRef.current.intro.start * 1000), endMs: Math.round(skipsRef.current.intro.end * 1000) } : undefined,
      creditsMs: skipsRef.current.credits !== undefined ? Math.round(skipsRef.current.credits * 1000) : undefined,
      nextTitle: nextEp ? `${t('season')} ${nextEp.season} · ${t('episode')} ${nextEp.episode}${nextEp.title ? ' · ' + nextEp.title : ''}` : undefined,
    }, record).then((r) => {
      record(r.positionMs / 1000, r.durationMs / 1000, r.diag);
      if ((r.next || r.ended) && nextEp) navigate(watchHref(type, id, nextEp.id), true);
      else navigate(titleHref(type, id), true);
    }).catch((err: unknown) => {
      if (nativeRescue === url && nativeLastPosRef.current <= startSec + 1) {
        // neither player opens this copy: on to the next one
        report(`FAILED ${(err as Error)?.message || ''}`);
        nativeModeRef.current = 'wait';
        setNativeMode('wait');
        setNativeRescue('');
        rescueFailedRef.current('error');
        return;
      }
      // the native player could not play it: restore the web player from the native position
      // a dropped connection is not a format problem: back to the TV's own player (twice at most), because the
      // web player drops frames on a TV and used to keep the rest of the film
      const again = isNativeNetworkError(String((err as Error)?.message || err)) && nativeNetRetries.current < 2;
      if (again) nativeNetRetries.current++;
      nativeFailedRef.current = !again;
      const data = (err as { data?: { positionMs?: number; diag?: string } })?.data;
      report(`FAILED ${(err as Error)?.message || ''} ${data?.diag || ''}`);
      const at = nativeErrorPositionSec(err, nativeLastPosRef.current);
      try { localStorage.setItem('ac-native-error', String((err as Error)?.message || err)); } catch { /* ignore */ }
      if (again) { nativeStartedRef.current = ''; setFirstFrame(false); }
      nativeModeRef.current = again ? 'wait' : 'off';
      setNativeMode(again ? 'wait' : 'off');
      startAt.current = at > 1 ? at : 0;
      setRetryNonce((n) => n + 1);
    });
  }, [nativeMode, nativeRescue, current?.url, meta, firstFrame, onlineSubsDoneUrl, subSel, cues, familyReady, autoTrEnabled, autoTr.cues, subsWaitOver, subsAfterOnlineOver, skipsSettled]); // eslint-disable-line react-hooks/exhaustive-deps
  const rtlSub = autoTrEnabled ? autoTrTarget === 'he' : subSel?.lang === 'heb';
  const loadBg = seasonArt.background || episode?.thumbnail || meta?.background;
  const loadIsPoster = !!loadBg && !!seasonArt.poster && loadBg === seasonArt.poster;
  const subBgOpacity = settings.subBackground || 0;

  const settleRemux = (el: HTMLVideoElement) => {
    if (!remuxNeedsStart.current || !el.buffered.length) return;
    // MP4 timestamps can start at a nonzero keyframe. Normalize that origin exactly once and notify subtitles/HUD.
    const origin = el.buffered.start(0);
    const end = el.buffered.end(0);
    if (!Number.isFinite(origin) || !Number.isFinite(end) || end <= origin) return;
    const curClock: RemuxClock = {
      active: remuxRef.current.active,
      requestedStart: remuxRef.current.start,
      shift: remuxStartRef.current,
      needsSettle: remuxNeedsStart.current,
      pending: sourcePending.current,
    };
    const { clock: next, seekMediaTo, settled } = settleRemuxClock(curClock, origin, el.currentTime);
    if (!settled) return;
    remuxStartRef.current = next.shift;
    remuxNeedsStart.current = next.needsSettle;
    sourcePending.current = next.pending;
    setRemuxGen((n) => n + 1);
    if (seekMediaTo !== null) el.currentTime = seekMediaTo;
    if (resumeAfterLoad.current) el.play().catch(() => {});
  };

  const qualityBadge = current ? formatQualityBadge({
    stream: current,
    probedVideo,
    decodedVideo,
    hlsHeight: hlsLevel >= 0 ? hlsLevels.find((l) => l.i === hlsLevel)?.height : undefined,
    transcodedH264: videoTranscoded,
  }) : '';
  const moreMenuOpen = menu === 'more' || menu === 'quality' || menu === 'party' || menu === 'engine';

  return (
    <div
      ref={wrap}
      className={`player${phoneUi ? ' pl-phone' : ''}${(fatal && !sourcesOpen) || (streams && !streams.length) ? ' pl-dead' : ''}${idle && playing && !subtitleDragging && !barDragging ? ' idle' : ''}`}
      // Touch works like YouTube: a tap on an empty spot shows the controls, the next tap hides them.
      // Touches also fire emulated mouse events, which must not count as 'show'.
      onMouseMove={() => { if (Date.now() - lastTouchAt.current > 1000) poke(); }}
      onTouchStart={() => { lastTouchAt.current = Date.now(); }}
      onPointerUp={(e) => {
        if (e.pointerType !== 'touch') return;
        if (Date.now() - menuClosedAt.current < 500) return;
        const el = e.target as Element;
        if (el.closest('button, a, input, select, [role="slider"], .pl-progress, .pl-top, .pl-bottom, .sm-menu, .pl-menu, .quality-gate, .subtitle-layer')) { poke(); return; }
        if (menu) return;
        if (idle) poke(); else { clearTimeout(idleTimer.current); setIdle(true); }
      }}
      style={{
        ['--sub-scale' as any]: settings.subtitleSize,
        ['--sub-color' as any]: settings.subColor === 'yellow' ? '#ffe14d' : '#fff',
        ['--sub-bg' as any]: subBgOpacity > 0 ? `rgba(0,0,0,${subBgOpacity})` : 'transparent',
        ['--sub-pad' as any]: subBgOpacity > 0 ? '0.08em 0.35em' : '0',
      }}
    >
      <video
        key={videoKey}
        ref={video}
        poster={BLANK_VIDEO_POSTER}
        playsInline
        autoPlay
        style={{ objectFit: fill ? 'cover' : 'contain' }}
        onPointerUp={(e) => {
          if (menu) { e.stopPropagation(); setMenu(null); return; }
          if (Date.now() - menuClosedAt.current < 500) return;
          if (e.pointerType !== 'touch') { togglePlay(); return; }
          if (isPhoneDevice() && !userExitedFsRef.current && !phoneImmersiveGestureRef.current && !document.fullscreenElement) {
            phoneImmersiveGestureRef.current = true;
            void requestPhoneImmersive(wrap.current);
          }
          const now = Date.now();
          const rect = e.currentTarget.getBoundingClientRect();
          const third = rect.width > 0 ? (e.clientX - rect.left) / rect.width : e.clientX / window.innerWidth;
          const zone: 'left' | 'center' | 'right' = third < 0.35 ? 'left' : third > 0.65 ? 'right' : 'center';
          const prev = lastTap.current;
          if (now - prev.at < 300 && prev.zone === zone) {
            e.stopPropagation();
            if (zone !== 'center') {
              seekBy(zone === 'left' ? -10 : 10);
              setSkipFlash(zone === 'left' ? 'back' : 'fwd');
              clearTimeout(skipFlashTimer.current);
              skipFlashTimer.current = setTimeout(() => setSkipFlash(null), 600);
            } else {
              setFill((f) => !f);
            }
            lastTap.current = { at: 0, zone: 'center' };
            return;
          }
          lastTap.current = { at: now, zone };
        }}
        onDoubleClick={() => { if (Date.now() - lastTouchAt.current > 1000) toggleFs(); }}
        onPlay={() => { setPlaying(true); shareState(); }}
        onPause={() => { dropWindowRef.current = null; silentWindowRef.current = null; setPlaying(false); save(); shareState(); }}
        onSeeking={() => { seekedAtRef.current = Date.now(); }}
        onSeeked={() => { seekedAtRef.current = Date.now(); dropWindowRef.current = null; silentWindowRef.current = null; shareState(); }}
        onWaiting={() => { dropWindowRef.current = null; silentWindowRef.current = null; setWaiting(true); }}
        onPlaying={(e) => {
          if (placeholderHitRef.current) { e.currentTarget.pause(); return; }
          settleRemux(e.currentTarget);
          clearTimeout(debridTimerRef.current);
          debridSleepingRef.current = false;
          debridCandidateRef.current = null;
          debridSinceRef.current = 0;
          setDebridRetrying(false);
          setDebridPreparing(false);
          setWaiting(false);
          setFirstFrame(true);
          loadBudgetRef.current = markFirstFrame(loadBudgetRef.current, Date.now());
          clearTimeout(budgetTimerRef.current);
          budgetTimerRef.current = undefined;
          clearInterval(torrentPollTimerRef.current);
          torrentPollTimerRef.current = undefined;
          setBudgetExhausted(false);
          // a copy that is really playing is never "won't open": drop an error left over from an earlier copy
          setFatal(false);
          if (holdRef.current && silentListen && canHear(e.currentTarget)) {
            // listen behind the loading screen: no sound on the speakers, faster than real time
            const v = e.currentTarget;
            if (holdFromRef.current === null) holdFromRef.current = v.currentTime;
            setHeard(v, false);
            v.playbackRate = 2.5;
            return;
          }
          if (holdRef.current || nativeModeRef.current !== 'off') { e.currentTarget.pause(); return; }
          startedAt.current = startedAt.current || Date.now();
        }}
        onCanPlay={(e) => {
          if (placeholderHitRef.current) return;
          settleRemux(e.currentTarget);
          setWaiting(false);
          bumpLoad(e.currentTarget);
        }}
        onProgress={(e) => {
          if (placeholderHitRef.current) return;
          const el = e.currentTarget;
          // Fragmented MP4 may begin after zero; enter its first buffered range once, rather than waiting for a manual seek.
          settleRemux(el);
          bumpLoad(el);
        }}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (!direct && current && isDebridPlaceholder({
            duration: el.duration,
            expectedRuntimeSec: metaRuntimeRef.current,
            url: el.currentSrc || current.url,
            isRemux: remuxRef.current.active,
          })) {
            handleDebridPlaceholder(current, el.currentSrc || current.url);
            return;
          }
          if (el.videoWidth > 0 && el.videoHeight > 0) {
            setDecodedVideo({ width: el.videoWidth, height: el.videoHeight });
          }
          if (remuxRef.current.active) settleRemux(el);
          bumpLoad(el);
          syncDur();
          refreshNativeAudio();
          if (!remuxRef.current.active && sourcePending.current !== null) {
            el.currentTime = sourcePending.current;
            sourcePending.current = null;
            startAt.current = 0;
            setRemuxGen((n) => n + 1);
            if (resumeAfterLoad.current) el.play().catch(() => {});
          } else if (startAt.current && !hlsRef.current && !remuxRef.current.active) {
            if (Math.abs(el.currentTime - startAt.current) > 0.5) el.currentTime = startAt.current;
            startAt.current = 0;
            setRemuxGen((n) => n + 1);
          }
        }}
        onDurationChange={() => syncDur()}
        onTimeUpdate={(e) => {
          if (remuxNeedsStart.current) settleRemux(e.currentTarget);
          if (sourcePending.current !== null) return;
          checkEndPrompts();
          checkSilentAudio(e.currentTarget);
          checkFrameDrops(e.currentTarget);
          if (current?.url && goodMarkedRef.current !== current.url && e.currentTarget.currentTime - (startAt.current || 0) > 60) {
            goodMarkedRef.current = current.url;
            if (anime || current.audio !== 'dub') markGood(id, current);
          }
          if (startOverOpen && Date.now() - startOverOpenedAtRef.current > 1000 && getRealTime() < 10) {
            clearTimeout(startOverTimerRef.current);
            setStartOverOpen(false);
          }
          if (Date.now() - savedAt.current > 10000) save();
        }}
        onEnded={() => {
          save();
          const d = getEffDuration();
          const nearEnd = !remuxRef.current.active || !d || getRealTime() >= d - 60;
          if (nearEnd && nextEp && settings.autoplayNext) goNext();
        }}
        onError={(e) => {
          if (nativeModeRef.current === 'on') return;
          // the relay failed (not the copy): play the same copy directly, without sound-based sync
          if (relayRef.current) {
            const orig = relayRef.current;
            relayRef.current = null;
            if (isAudioTapped(e.currentTarget)) {
              releaseAudioTap(e.currentTarget);
              pendingVideoSrcRef.current = { url: orig, time: e.currentTarget.currentTime || startAt.current || 0 };
              setVideoKey((k) => k + 1);
              setRemuxGen((n) => n + 1);
              return;
            }
            e.currentTarget.removeAttribute('crossorigin');
            e.currentTarget.src = orig;
            e.currentTarget.play().catch(() => {});
            return;
          }
          if (e.currentTarget.getAttribute('src') || hlsRef.current) onSourceError('error');
        }}
      />

      {qualityGate ? <div className="quality-gate" onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); leave(); }
        if (e.key !== 'Tab') return;
        const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button');
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }} role="dialog" aria-modal="true" aria-labelledby="quality-gate-title" style={{ backgroundImage: loadBg ? 'linear-gradient(#080808b8, #080808ef), url(' + JSON.stringify(loadBg) + ')' : undefined }}>
        <div className="quality-gate-card">
          <h1 id="quality-gate-title">{t('qualityGateTitle')}</h1>
          <p>{t(qualityGate.reason === 'extra' ? 'qualityGateExtra' : qualityGate.reason === 'hardsub' ? 'qualityGateHardSub' : 'qualityGateCam')}</p>
          <div className="quality-gate-actions">
            <button autoFocus className="btn btn-primary" onClick={() => {
              approvedQualityCopy.current = qualityGate.stream.url || null;
              manualUrlRef.current = qualityGate.stream.url || null;
              commitCurrent({ ...qualityGate.stream, qualityLabel: qualityGate.reason === 'cam' ? 'CAM' : qualityGate.reason === 'extra' ? 'EXTRA' : 'HC' });
              setQualityGate(null);
            }}>{t('qualityGatePlayAnyway')}</button>
            <button className="btn btn-glass" onClick={() => {
              if (!meta) return;
              if (!getState().myList.some((item) => item.id === meta.id)) toggleMyList(meta);
              toast(t('qualityGateSaved'));
              navigate(titleHref(type, id));
            }}>{t('qualityGateNotify')}</button>
            <button className="btn btn-glass" onClick={leave}>{t('back')}</button>
          </div>
        </div>
      </div> : null}
      <Reactions />
      {/* no "syncing" banner during playback: syncing happens behind the loading screen; a late result is applied quietly */}
      <SubtitleOverlay fill={fill} videoRef={video} cues={(subSyncPending && (holding || (runMode === 'server' && !direct))) || (!autoTrEnabled && !!subSel && !subSel.synced && !subSel.embedded && !familyReady) || (autoTrEnabled && !autoTrSoundReady) ? NO_CUES : displayedCues} offset={offset} rtl={rtlSub} autoTranslated={autoTrEnabled} playing={playing} remuxGen={remuxGen} getTime={getRealTime} onDragChange={setSubtitleDragging} />

      <AnimatePresence>
        {!qualityGate && !sourcesOpen && ((!fatal && streams?.length !== 0 && (!firstFrame || holding || nativeMode !== 'off')) || debridPreparing) ? (
          <LoadingScreen
            key="load"
            name={loadTitle}
            logo={seasonArt.logo}
            background={loadBg}
            isPoster={loadIsPoster}
            torrentId={current?.torrentId}
            phase={debridPreparing ? 'debrid' : !streams ? 'sources' : 'loading'}
            progress={debridPreparing ? 0.35 : !streams ? 0.08 : !current ? 0.15 : loadP}
          />
        ) : null}
      </AnimatePresence>
      {firstFrame && !holding && waiting && !fatal ? <div className="pl-spinner" /> : null}
      {osd ? <div className="pl-osd" dir="auto">{osd}</div> : null}

      {streams && !streams.length && !fatal ? (
        <div className="pl-status">
          <div className="box">
            {noAddons ? <IconPuzzle width={48} height={48} /> : <IconAlert width={48} height={48} />}
            <h3>{onlyCinema ? cinemaNow(lang) : noAddons ? t('noAddons') : torrentOnly ? t('needRd') : sourcesFailed ? t('sourcesDown') : t('noStreams')}</h3>
            <p>{onlyCinema ? noDigitalYet(lang) : noAddons ? t('addAddonHint') : torrentOnly ? t('needRdHint') : sourcesFailed ? t('sourcesDownHint') : ''}</p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              {!onlyCinema && (noAddons || torrentOnly) ? <button className="btn btn-primary" onClick={() => navigate('/settings/sources', true)}>{t('goSettings')}</button> : null}
              {!onlyCinema && !noAddons && !torrentOnly && sourcesFailed ? <button className="btn btn-primary" onClick={() => setSearchNonce((n) => n + 1)}>{t('retry')}</button> : null}
              <button className="btn btn-glass" onClick={leave}>{t('back')}</button>
            </div>
          </div>
        </div>
      ) : null}
      {fatal && !sourcesOpen ? (
        <div className="pl-status">
          <div className="box">
            <IconAlert width={48} height={48} />
            <h3>{rdProblem ? t(rdProblem === 'limit' ? 'rdLimit' : rdProblem === 'title' ? 'rdTitle' : 'rdRefused') : budgetExhausted ? t('noWorkingCopy') : t('playError')}</h3>
            {rdProblem ? <p>{t(rdProblem === 'limit' ? 'rdLimitHint' : rdProblem === 'title' ? 'rdTitleHint' : 'rdRefusedHint')}</p> : budgetExhausted ? <p>{t('noWorkingCopyHint')}</p> : null}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              {!direct && rdProblem === 'limit' ? <button className="btn btn-primary" onClick={() => setSearchNonce((n) => n + 1)}>{t('retry')}</button>
                : !direct ? <button className="btn btn-primary" onClick={() => setSourcesOpen(true)}>{t('sources')}</button> : null}
              <button className="btn btn-glass" onClick={leave}>{t('back')}</button>
            </div>
          </div>
        </div>
      ) : null}
      {!direct ? (
        <SourcesSheet
          open={sourcesOpen}
          onClose={() => setSourcesOpen(false)}
          type={type}
          videoId={videoId}
          seriesId={id}
          title={title}
          anime={anime}
          originalLang={meta?.originalLanguage}
          onPick={(s) => switchStream(s)}
        />
      ) : null}

      <AnimatePresence>
        {skipFlash && (
          <motion.div className={`pl-skipflash ${skipFlash}`} initial={{ opacity: 0.9, scale: 0.8 }} animate={{ opacity: 0, scale: 1.1 }} exit={{ opacity: 0 }} transition={{ duration: 0.6 }}>
            {skipFlash === 'back' ? <IconRewind /> : <IconForward />}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {flash && (
          <motion.div className="pl-center" initial={{ opacity: 0.9, scale: 0.7 }} animate={{ opacity: 0, scale: 1.3 }} exit={{ opacity: 0 }} transition={{ duration: 0.5 }}>
            {flash === 'play' ? <IconPlay /> : <IconPause />}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="pl-layer">
        <div className="pl-top">
          <button className="icon-btn" onClick={leave} aria-label={t('back')}>{lang === 'he' ? <IconBack style={{ transform: 'scaleX(-1)' }} /> : <IconBack />}</button>
          <div className="titles">
            <div className="t1">{title}</div>
            <div className="t2">{subtitle}</div>
          </div>
          {autoTrEnabled ? (
            <span className={`tag sub-auto-tag ${autoTrStatus === 'error' ? 'warn' : ''}`}>
              {autoTrStatus === 'error'
                ? t('subAutoTranslateFailed')
                : (autoTrStatus === 'loading' || autoTrStatus === 'translating')
                  ? (autoTr.total > 0 && autoTr.done > 0 && autoTr.done < autoTr.total
                      ? `${t('subAutoTranslatedTag')} · ${Math.round((autoTr.done / autoTr.total) * 100)}%`
                      : t('subAutoTranslating'))
                  : t('subAutoTranslatedTag')}
            </span>
          ) : null}
          {current ? (
            <span className="tag" style={{ fontSize: 12 }}>
              {qualityBadge}
            </span>
          ) : null}
        </div>

        {phoneUi && !menu && !statusOpen && !qualityGate ? (
          <div className="pl-center-controls">
            <button type="button" className="pl-center-btn" onClick={(e) => { e.stopPropagation(); seekBy(-10); }} aria-label="-10"><IconRewind /></button>
            <button
              type="button"
              className={`pl-center-btn pl-center-play${firstFrame && !holding && waiting && !fatal ? ' buffering' : ''}`}
              onClick={(e) => { e.stopPropagation(); togglePlay(); }}
              aria-label={playing ? t('pause') : t('play')}
            >
              {playing ? <IconPause /> : <IconPlay />}
            </button>
            <button type="button" className="pl-center-btn" onClick={(e) => { e.stopPropagation(); seekBy(10); }} aria-label="+10"><IconForward /></button>
          </div>
        ) : null}

        <div className="pl-bottom" onClick={(e) => e.stopPropagation()}>
          {phoneUi ? (
            <>
              <div className="pl-seek-row">
                <TimeDisplay mode="current" videoRef={video} dur={dur} idle={idle && playing} getTime={getShownTime} remuxGen={remuxGen} previewSetterRef={previewSetterRef} />
                <ProgressBar videoRef={video} dur={dur} idle={idle && playing} remuxStartRef={remuxStartRef} getTime={getShownTime} remuxGen={remuxGen} onSeek={(pos) => seekTo(pos, true)} onDragPreview={onDragPreview} onDragChange={setBarDragging} chapters={chapters} />
                <span className="pl-time pl-time-dur">{fmt(dur)}</span>
              </div>
              <div className="pl-phone-row">
                <div className="pl-phone-actions">
                  {type === 'series' && meta ? (
                    <button type="button" className={`pl-phone-btn${menu === 'episodes' ? ' active' : ''}`} data-menu-btn onClick={() => setMenu(menu === 'episodes' ? null : 'episodes')} aria-expanded={menu === 'episodes'}>
                      <IconStack /><span>{t('episodes')}</span>
                    </button>
                  ) : null}
                  {nextEp ? (
                    <button type="button" className="pl-phone-btn" onClick={goNext}>
                      <IconNext /><span>{t('nextEpisode')}</span>
                    </button>
                  ) : null}
                  <button type="button" className={`pl-phone-btn${menu === 'subs' ? ' active' : ''}`} data-menu-btn data-tv-tracks="1" onClick={() => setMenu(menu === 'subs' ? null : 'subs')} aria-expanded={menu === 'subs'}>
                    <IconSubs /><span className="pl-label-long">{t('subsAndAudio')}</span><span className="pl-label-short">{t('subtitles')}</span>
                  </button>
                  {hasAudioOptions ? (
                    <button type="button" className={`pl-phone-btn${menu === 'audio' ? ' active' : ''}`} data-menu-btn onClick={() => setMenu(menu === 'audio' ? null : 'audio')} aria-expanded={menu === 'audio'}>
                      <IconAudio /><span>{t('audio')}</span>
                    </button>
                  ) : null}
                  <button type="button" className={`pl-phone-btn${menu === 'speed' ? ' active' : ''}`} data-menu-btn onClick={() => setMenu(menu === 'speed' ? null : 'speed')} aria-expanded={menu === 'speed'}>
                    <IconSpeed /><span>{t('speed')}</span>{rate !== 1 ? <bdi className="pl-phone-pill">{rate}×</bdi> : null}
                  </button>
                  <button type="button" className={`pl-phone-btn${moreMenuOpen ? ' active' : ''}${party.status === 'open' ? ' party-on' : ''}`} data-menu-btn onClick={() => setMenu(moreMenuOpen ? null : 'more')} aria-expanded={moreMenuOpen}>
                    <IconMore /><span>{t('showMore')}</span>
                    {party.status === 'open' && party.people.length > 1 ? <span className="pl-phone-dot">{party.people.length}</span> : null}
                  </button>
                </div>
                <button type="button" className="icon-btn pl-phone-fs" onClick={toggleFs} title={t('fullscreen')} aria-label={t('fullscreen')}>{fs ? <IconExitFull /> : <IconFull />}</button>
              </div>
            </>
          ) : (
            <>
              <ProgressBar videoRef={video} dur={dur} idle={idle && playing} remuxStartRef={remuxStartRef} getTime={getShownTime} remuxGen={remuxGen} onSeek={(pos) => seekTo(pos, true)} onDragPreview={onDragPreview} onDragChange={setBarDragging} chapters={chapters} />
              <div className="pl-controls">
                <button className="icon-btn" onClick={togglePlay} aria-label={t('play')}>{playing ? <IconPause /> : <IconPlay />}</button>
                <button className="icon-btn pl-seek" onClick={() => seekBy(-10)} aria-label="-10"><IconRewind /></button>
                <button className="icon-btn pl-seek" onClick={() => seekBy(10)} aria-label="+10"><IconForward /></button>
                <div className="pl-volwrap tv-hide">
                  <button className="icon-btn" onClick={() => setMuted((m) => !m)} aria-label={t('mute')}>{muted || volume === 0 ? <IconMute /> : <IconVolume />}</button>
                  <input className="pl-vol" type="range" min={0} max={1} step={0.02} value={muted ? 0 : volume} onChange={(e) => { setVolume(Number(e.target.value)); setMuted(false); }} aria-label="volume" />
                </div>
                <TimeDisplay videoRef={video} dur={dur} idle={idle && playing} getTime={getShownTime} remuxGen={remuxGen} previewSetterRef={previewSetterRef} />
                <div className="pl-grow" />
                {type === 'series' && meta ? <button className="icon-btn" data-menu-btn onClick={() => setMenu(menu === 'episodes' ? null : 'episodes')} title={t('episodes')} aria-label={t('episodes')} aria-expanded={menu === 'episodes'}><IconStack /></button> : null}
                {nextEp ? <button className="icon-btn" onClick={goNext} title={t('nextEpisode')} aria-label={t('nextEpisode')}><IconNext /></button> : null}
                {/* Netflix-like: one button for subtitles + audio, the rarely used ones (quality, fill, watch together, stream stats) under 'more' */}
                <button className={`icon-btn${menu === 'subs' || menu === 'audio' ? ' active' : ''}`} data-menu-btn data-tv-tracks="1" onClick={() => setMenu(menu === 'subs' ? null : 'subs')} title={`${t('subtitles')} / ${t('audio')}`} aria-label={`${t('subtitles')} / ${t('audio')}`}><IconSubs /></button>
                <button className={`icon-btn tv-hide${menu === 'speed' ? ' active' : ''}`} data-menu-btn onClick={() => setMenu(menu === 'speed' ? null : 'speed')} title={t('speed')} aria-label={t('speed')}><IconSpeed /></button>
                <button className={`icon-btn${moreMenuOpen ? ' active' : ''}${party.status === 'open' ? ' party-on' : ''}`} data-menu-btn onClick={() => setMenu(moreMenuOpen ? null : 'more')} title={t('showMore')} aria-label={t('showMore')} aria-expanded={moreMenuOpen}>
                  <IconMore />
                  {party.status === 'open' && party.people.length > 1 ? <span className="party-count">{party.people.length}</span> : null}
                </button>
                <button className="icon-btn tv-hide" onClick={toggleFs} title={t('fullscreen')} aria-label={t('fullscreen')}>{fs ? <IconExitFull /> : <IconFull />}</button>
              </div>
            </>
          )}
        </div>

        {(() => {
          if (!menu && document.documentElement.classList.contains('tv')) return null;
          const menuBody = (
            <>
              {menu === 'episodes' && meta && <EpisodePanel meta={meta} videoId={videoId} season={seasonNum ?? 1} onClose={() => setMenu(null)} onChoose={(ep) => {
                save(); setMenu(null);
                if (ep.id !== videoId) navigate(watchHref(type, id, ep.id), true);
              }} />}
              {menu === 'audio' && hasAudioOptions && (
                <>
                  <h4>{t('audio')}</h4>
                  {hasRealAudioChoices ? audioMenu.map((a) => {
                    const checked = isAudioTrackChecked(a, audioTracks, audioTrack, audioMenu);
                    return (
                      <button key={a.i} className="pl-opt" onClick={() => { selectAudioTrack(a); setMenu(null); }}>
                        <span className="ck">{checked ? <IconCheck /> : null}</span>
                        <span className="grow">{langName(a.lang, a.label, t, origLang, audioMenu.length > 1, a.i)}</span>
                      </button>
                    );
                  }) : altAudio.map((a) => {
                    const on = isAltAudioChecked(a, altAudio, current?.url, audioLang);
                    return (
                      <button key={a.lang} className="pl-opt" onClick={() => selectAltAudio(a)}>
                        <span className="ck">{on ? <IconCheck /> : null}</span>
                        <span className="grow">{langName(a.lang, '', t, origLang, false)}</span>
                      </button>
                    );
                  })}
                </>
              )}
              {menu === 'subs' && (
                <>
                  {(hasAudioOptions || audioMenu.length > 0) && <h4>{t('audio')}</h4>}
                  {hasRealAudioChoices ? audioMenu.map((a) => {
                    const checked = isAudioTrackChecked(a, audioTracks, audioTrack, audioMenu);
                    return (
                      <button key={a.i} className="pl-opt" onClick={() => selectAudioTrack(a)}>
                        <span className="ck">{checked ? <IconCheck /> : null}</span>
                        <span className="grow">{langName(a.lang, a.label, t, origLang, audioMenu.length > 1, a.i)}</span>
                      </button>
                    );
                  }) : hasAltAudioChoices ? altAudio.map((a) => {
                    const on = isAltAudioChecked(a, altAudio, current?.url, audioLang);
                    return (
                      <button key={a.lang} className="pl-opt" onClick={() => selectAltAudio(a)}>
                        <span className="ck">{on ? <IconCheck /> : null}</span>
                        <span className="grow">{langName(a.lang, '', t, origLang, false)}</span>
                      </button>
                    );
                  }) : audioMenu.map((a) => {
                    const checked = isAudioTrackChecked(a, audioTracks, audioTrack, audioMenu);
                    return (
                      <button key={a.i} className="pl-opt" onClick={() => selectAudioTrack(a)}>
                        <span className="ck">{checked ? <IconCheck /> : null}</span>
                        <span className="grow">{langName(a.lang, a.label, t, origLang, audioMenu.length > 1, a.i)}</span>
                      </button>
                    );
                  })}

                  <SubtitleMenuWithPos
                    timingOptions={timingOptions}
                    tracks={allSubTracks}
                    selected={subSel}
                    choose={chooseSub}
                    audio={subAudioLang}
                    anime={anime}
                    syncNote={syncNote}
                    subErr={subErr}
                    searching={!!current?.url && onlineSubsDoneUrl !== current.url}
                    autoTranslate={{
                      available: true,
                      targets: (['he', 'en'] as const).filter((target) =>
                        !(allSubTracks || []).some((s) => normLang(s.lang) === target)
                        && pickAutoTranslateCandidates({ target, allSubTracks, origSubTracks, audio: subAudioLang, origLang }).length > 0),
                      target: autoTrTarget,
                      active: autoTrEnabled,
                      status: autoTrStatus,
                      done: autoTr.done,
                      total: autoTr.total,
                      error: autoTrErrorMsg,
                      onSelect: startAutoTranslate,
                      onRetry: retryAutoTranslate,
                    }}
                    offset={offset}
                    setOffset={setOffset}
                    size={settings.subtitleSize}
                    setSize={(v) => updateSettings({ subtitleSize: v })}
                    setPosition={setSubPos}
                    onLocalFile={loadLocalSub}
                  />
                </>
              )}
              {menu === 'quality' && (
                <>
                  <h4>{t('quality')}</h4>
                  {hlsLevels.length > 1 ? (
                    <>
                      <button className="pl-opt" onClick={() => { if (hlsRef.current) hlsRef.current.currentLevel = -1; setHlsLevel(-1); setMenu(null); }}>
                        <span className="ck">{hlsLevel === -1 ? <IconCheck /> : null}</span><span className="grow">Auto</span>
                      </button>
                      {hlsLevels.map((l) => (
                        <button key={l.i} className="pl-opt" onClick={() => { if (hlsRef.current) hlsRef.current.currentLevel = l.i; setHlsLevel(l.i); setMenu(null); }}>
                          <span className="ck">{hlsLevel === l.i ? <IconCheck /> : null}</span><span className="grow">{l.height >= 2160 ? '4K' : `${l.height}p`}</span>
                        </button>
                      ))}
                    </>
                  ) : qualities.map(({ q, s }) => (
                    <button key={q} className="pl-opt" onClick={() => switchStream(s)}>
                      <span className="ck">{current?.quality === q ? <IconCheck /> : null}</span>
                      <span className="grow">{q === 2160 ? '4K' : q ? `${q}p` : 'SD'}</span>
                      <small>{[s.sizeLabel, s.hdr, s.codec, ffmpegOk === false && likelyUnsupportedAudio(s) ? t('noAudioInBrowser') : ''].filter(Boolean).join(' · ')}</small>
                    </button>
                  ))}
                </>
              )}
              {menu === 'party' && <PartyPanel />}
              {menu === 'engine' && current?.torrentId && (
                <EngineStatsBridge torrentId={current.torrentId} getTime={getRealTime} dur={dur} />
              )}
              {menu === 'speed' && (
                <>
                  <h4>{t('speed')}</h4>
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <button key={r} className="pl-opt" onClick={() => { setRate(r); setMenu(null); }}>
                      <span className="ck">{rate === r ? <IconCheck /> : null}</span><span className="grow"><bdi>{r}×</bdi></span>
                    </button>
                  ))}
                </>
              )}
              {menu === 'more' && (
                <>
                  <h4>{t('showMore')}</h4>
                  <button type="button" className="pl-opt" onClick={() => setMenu('quality')}>
                    <span className="pl-more-ic"><IconHD /></span>
                    <span className="grow">{t('quality')}</span>
                    {qualityBadge ? <small>{qualityBadge}</small> : null}
                  </button>
                  <button type="button" className="pl-opt" onClick={() => { setFill((f) => !f); setMenu(null); }}>
                    <span className="pl-more-ic">
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{fill
                        ? <><rect x="5" y="7" width="14" height="10" rx="1.5" /><path d="M2 4h4M18 4h4M2 20h4M18 20h4" /></>
                        : <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M8 12h8M12 9v6" /></>}</svg>
                    </span>
                    <span className="grow">{fill ? t('fitScreen') : t('fillScreen')}</span>
                  </button>
                  <button type="button" className={`pl-opt${party.status === 'open' ? ' party-on' : ''}`} onClick={() => setMenu('party')}>
                    <span className="pl-more-ic"><IconPeople width={20} height={20} /></span>
                    <span className="grow">{t('watchTogether')}</span>
                    {party.status === 'open' && party.people.length > 1 ? <small>{party.people.length}</small> : null}
                  </button>
                  {current?.torrentId ? (
                    <button type="button" className="pl-opt" onClick={() => setMenu('engine')}>
                      <span className="pl-more-ic">
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="18" r="2.5" /><circle cx="19" cy="18" r="2.5" /><path d="M11 7.2 6.2 15.8M13 7.2l4.8 8.6M7.5 18h9" /></svg>
                      </span>
                      <span className="grow">{t('engineStats')}</span>
                    </button>
                  ) : null}
                </>
              )}
            </>
          );
          if (document.documentElement.classList.contains('tv')) {
            return (
              <div
                className={`pl-menu ${menu === 'episodes' ? 'pl-episodes' : ''}`}
                dir={lang === 'he' ? 'rtl' : 'ltr'}
                onClick={(e) => e.stopPropagation()}
              >
                {menuBody}
              </div>
            );
          }
          return (
            <AnimatePresence>
              {menu && (
                <motion.div
                  className={`pl-menu ${menu === 'episodes' ? 'pl-episodes' : ''}`}
                  dir={lang === 'he' ? 'rtl' : 'ltr'}
                  onClick={(e) => e.stopPropagation()}
                  initial={{ opacity: 0, y: 16, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.98 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                >
                  {menuBody}
                </motion.div>
              )}
            </AnimatePresence>
          );
        })()}
      </div>

      <AnimatePresence>
        {filmOpen && nextFilm && (
          <motion.div className="pl-next" initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 40 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
            <img src={`https://images.metahub.space/background/medium/${nextFilm.imdb}/img`} alt="" onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />
            <div className="in">
              <div className="muted" style={{ fontSize: 12.5 }}>{t('nextInSeries')}</div>
              <div style={{ fontWeight: 700, marginBottom: 10 }} dir="auto">{fItemName(nextFilm, lang)}{nextFilm.year ? ` (${nextFilm.year})` : ''}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-primary btn-sm" onClick={goNextFilm}><IconPlay />{t('play')}</button>
                <button className="btn btn-glass btn-sm" onClick={() => setFilmOpen(false)}>{t('back')}</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {startOverOpen && !menu && !qualityGate && !fatal && !sourcesOpen ? (
          <motion.button
            key="start-over"
            type="button"
            className="pl-startover"
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            onFocus={() => { startOverFocusedRef.current = true; clearTimeout(startOverTimerRef.current); }}
            onBlur={() => { startOverFocusedRef.current = false; armStartOverTimer(4000); }}
            onClick={(e) => { e.stopPropagation(); handleStartOver(); }}
          >
            <IconRestart />
            <span>{t('startOver')}</span>
          </motion.button>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {skipPrompt && skips[skipPrompt] ? (
          <motion.button
            key={skipPrompt}
            type="button"
            className="pl-skip"
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            onClick={() => { const r = skips[skipPrompt]; if (r) seekTo(r.end); setSkipPrompt(null); }}
          >
            {skipPrompt === 'recap' ? t('skipRecap') : t('skipOpening')}
          </motion.button>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {nextHint && !nextOpen && !skipPrompt && nextEp ? (
          <motion.button
            key="next-hint"
            type="button"
            className="pl-skip pl-next-hint"
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            onClick={goNext}
          >
            {t('nextEpisode')} ›
          </motion.button>
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {nextOpen && nextEp && (
          <motion.div className="pl-next" initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 40 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
            {nextEp.thumbnail ? <img src={nextEp.thumbnail} alt="" /> : null}
            <div className="bar" style={{ animationDuration: `${nextCountdown}s`, animationPlayState: playing ? 'running' : 'paused', '--pl-next-dur': `${nextCountdown}s`, '--pl-next-state': playing ? 'running' : 'paused' } as CSSProperties} />
            <div className="in">
              <div className="muted" style={{ fontSize: 12.5 }}>{t('nextEpisode')}</div>
              <div style={{ fontWeight: 700, marginBottom: 10 }}>{t('season')} {nextEp.season} · {t('episode')} {nextEp.episode}{nextEp.title ? ' · ' + nextEp.title : ''}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-primary btn-sm" onClick={goNext}><IconPlay />{t('play')}</button>
                <button className="btn btn-glass btn-sm" onClick={() => { nextDismissedRef.current = true; setNextOpen(false); }}>{t('watchCredits')}</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Display only the localized language, never release or codec labels. Unnamed tracks inherit origLang only when alone. */
function langName(code: string | undefined, label: string, t: ReturnType<typeof useT>, origLang?: string, multipleTracks = false, trackIndex?: number) {
  return audioTrackLabel(
    { i: trackIndex, lang: code, label },
    {
      origLang,
      multipleTracks,
      strings: {
        audio: t('audio'),
        japanese: t('japanese'),
        english: t('english'),
        hebrew: t('hebrew'),
        displayLanguage: (c) => {
          try {
            return new Intl.DisplayNames([document.documentElement.lang || 'he'], { type: 'language' }).of(c);
          } catch {
            return undefined;
          }
        },
      },
    },
  );
}

/** The subtitle files inside a torrent, as tracks (language from the file name: .he. / .heb. / .en. …). */
async function torrentSubs(direct: DirectPlay): Promise<SubtitleTrack[]> {
  if (!direct.torrentId) return [];
  try {
    const list: { i: number; name: string }[] = await fetch(`./api/torrent/subs/${direct.torrentId}`).then((r) => r.json());
    if (!Array.isArray(list)) return [];
    const langOf = (n: string) => /[._ -](he|heb|hebrew)[._ -]/i.test(n) ? 'heb' : /[._ -](en|eng|english)[._ -]/i.test(n) ? 'eng' : '';
    return list
      .map((f) => ({ id: 'tsub-' + f.i, lang: langOf(f.name), url: new URL(`./api/torrent/stream/${direct.torrentId}?f=${f.i}`, location.href).href, label: f.name, synced: true, score: 50 }))
      .filter((s) => s.lang) as SubtitleTrack[];
  } catch {
    return [];
  }
}
