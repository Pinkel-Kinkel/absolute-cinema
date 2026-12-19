// ffmpeg helpers for the computer's server: audio track list (/api/probe), on-the-fly remux with a
// chosen audio track as AAC (/api/remux) and an availability check (/api/ffmpeg).
// ffmpeg / ffprobe come from PATH, or FFMPEG_PATH / FFPROBE_PATH. No shell, args are always arrays,
// and full URLs are never logged (they can carry tokens).
import { spawn } from 'node:child_process';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH
  || (process.env.FFMPEG_PATH ? process.env.FFMPEG_PATH.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1') : 'ffprobe');
// only plain network protocols: a playlist or redirect can't make ffmpeg read local files
const INPUT = ['-protocol_whitelist', 'http,https,tcp,tls,crypto'];
const MAX_REMUX = 6;
const MAX_EXTRACT = 3;
const MAX_SPEECH = 4;
const SPEECH_TIMEOUT_MS = 30000;
const PROBE_TTL = 10 * 60 * 1000;
const DEBRID_PLACEHOLDER_URL_RE = /\/videos\/[^?#]*(?:downloading|failed|denied|limit)/i;

export const H264_ENCODERS = [
  {
    name: 'h264_qsv',
    args: ['-vf', 'format=nv12', '-c:v', 'h264_qsv', '-global_quality', '22', '-preset', 'faster', '-g', '48'],
  },
  {
    name: 'h264_nvenc',
    args: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '21', '-pix_fmt', 'yuv420p', '-g', '48'],
  },
  {
    name: 'h264_amf',
    args: ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '22', '-pix_fmt', 'yuv420p', '-g', '48'],
  },
  {
    name: 'libx264',
    args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-g', '48'],
  },
];

// High-quality transcode profile used when no smooth H.264 stream exists: preserves source resolution (never scales down).
export const H264_HIGH_QUALITY = {
  // Quick Sync's quality mode lands near 1.6 Mbps on a 1080p film and looks soft (SSIM 0.963);
  // a fixed 10 Mbps gets within 0.004 of an uncompressed copy and still encodes ~4.5x faster than real time.
  h264_qsv: ['-vf', 'format=nv12', '-c:v', 'h264_qsv', '-b:v', '10M', '-maxrate', '15M', '-bufsize', '20M', '-preset', 'medium', '-g', '48'],
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '19', '-pix_fmt', 'yuv420p', '-g', '48'],
  h264_amf: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '19', '-qp_p', '19', '-pix_fmt', 'yuv420p', '-g', '48'],
  libx264: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-g', '48'],
};

function probeEncoder(enc) {
  return new Promise((resolve) => {
    let done = false;
    let p;
    const fin = (ok) => { if (done) return; done = true; clearTimeout(timer); resolve(ok); };
    const timer = setTimeout(() => {
      if (p && p.exitCode === null && !p.killed) p.kill('SIGKILL');
      fin(false);
    }, 6000);
    timer.unref();
    try {
      const args = [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=24:d=1',
        ...enc.args,
        '-f', 'null', '-',
      ];
      p = spawn(FFMPEG, args, { stdio: 'ignore', windowsHide: true });
      p.once('error', () => fin(false));
      p.once('close', (code) => fin(code === 0));
    } catch {
      fin(false);
    }
  });
}

/** Tests H.264 encoders in priority order (QSV → NVENC → AMF → libx264) and returns the first that succeeds. */
export async function pickH264Encoder(testFn = probeEncoder) {
  for (const enc of H264_ENCODERS) {
    if (await testFn(enc)) return enc.name;
  }
  return null;
}

let encoderPromise = null;
async function getH264Encoder() {
  if (!(await has(FFMPEG))) return null;
  if (!encoderPromise) encoderPromise = pickH264Encoder().catch(() => null);
  return encoderPromise;
}

export function isDebridPlaceholderUrl(url) {
  return typeof url === 'string' && DEBRID_PLACEHOLDER_URL_RE.test(url);
}

const send = (res, status, body) => {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

function httpUrl(s) {
  try { const p = new URL(s || ''); return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : null; } catch { return null; }
}

// does the binary run? (cached; a missing binary is re-checked every 30 s)
const present = new Map();
function has(bin) {
  const c = present.get(bin);
  if (c && (c.ok || Date.now() - c.at < 30000)) return Promise.resolve(c.ok);
  return new Promise((resolve) => {
    let done = false;
    const fin = (ok) => { if (done) return; done = true; present.set(bin, { ok, at: Date.now() }); resolve(ok); };
    try {
      const p = spawn(bin, ['-version'], { stdio: 'ignore', windowsHide: true });
      p.on('error', () => fin(false));
      p.on('close', (code) => fin(code === 0));
      setTimeout(() => { p.kill(); fin(false); }, 8000).unref();
    } catch { fin(false); }
  });
}

const probes = new Map();

async function resolveFinalUrl(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    let r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: ctrl.signal });
    if (r.status === 405 || r.status === 501) {
      r = await fetch(url, { method: 'GET', headers: { Range: 'bytes=0-0' }, redirect: 'follow', signal: ctrl.signal });
      r.body?.cancel().catch(() => {});
    }
    return httpUrl(r.url) || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function runProbe(url) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', ...INPUT, '-probesize', '3M', '-analyzeduration', '3M', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', '-i', url];
    const p = spawn(FFPROBE, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => { p.kill(); reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })); }, 15000);
    p.stdout.on('data', (c) => { size += c.length; if (size > 5e6) p.kill(); else chunks.push(c); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('probe failed'));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('bad probe output')); }
    });
  });
}

function parseFps(rate) {
  if (typeof rate === 'number') {
    return Number.isFinite(rate) && rate > 0 && rate <= 240 ? Math.round(rate * 1000) / 1000 : undefined;
  }
  if (typeof rate !== 'string' || !rate) return undefined;
  const parts = rate.split('/');
  const num = Number(parts[0]);
  const den = parts.length > 1 ? Number(parts[1]) : 1;
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return undefined;
  const fps = num / den;
  if (fps <= 0 || fps > 240) return undefined;
  return Math.round(fps * 1000) / 1000;
}

function detectContainer(j) {
  const fmt = String(j.format?.format_name || '').toLowerCase().trim();
  const rawName = String(j.format?.filename || '');
  let ext = '';
  if (rawName) {
    try {
      const p = new URL(rawName).pathname;
      const m = /\.([a-z0-9]{2,5})$/i.exec(p);
      if (m) ext = m[1].toLowerCase();
    } catch {
      const m = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(rawName);
      if (m) ext = m[1].toLowerCase();
    }
  }
  if (ext === 'webm' || fmt === 'webm') return 'webm';
  if (ext === 'mkv' || ext === 'mka') return 'mkv';
  if (ext === 'mp4' || ext === 'm4v' || ext === 'mov') return 'mp4';
  if (fmt.includes('matroska')) return 'mkv';
  if (fmt.includes('mp4') || fmt.includes('mov')) return 'mp4';
  if (ext) return ext;
  return fmt || undefined;
}

/** Audio streams: `index` counts audio streams only (0 = first), the value /api/remux takes as `a`. */
export function summarise(j) {
  const streams = j.streams || [];
  const videoStreams = streams.filter((s) => s.codec_type === 'video');
  const vStream = videoStreams.find((s) => s.disposition?.attached_pic !== 1) || videoStreams[0];
  let video;
  if (vStream) {
    const v = {};
    if (vStream.codec_name) v.codec = String(vStream.codec_name).toLowerCase();
    if (vStream.pix_fmt) v.pix_fmt = String(vStream.pix_fmt);
    const width = Number(vStream.width || vStream.coded_width);
    const height = Number(vStream.height || vStream.coded_height);
    if (Number.isFinite(width) && width > 0) v.width = width;
    if (Number.isFinite(height) && height > 0) v.height = height;
    const fps = parseFps(vStream.avg_frame_rate) ?? parseFps(vStream.r_frame_rate);
    if (fps) v.fps = fps;
    if (Object.keys(v).length) video = v;
  }
  const audio = streams.filter((s) => s.codec_type === 'audio').map((s, i) => {
    const lang = s.tags?.language || s.tags?.LANGUAGE;
    const title = s.tags?.title || s.tags?.TITLE;
    const o = { index: i };
    if (lang && lang !== 'und') o.lang = String(lang);
    if (title) o.title = String(title);
    if (s.codec_name) o.codec = String(s.codec_name).toLowerCase();
    if (s.disposition?.default === 1) o.default = true;
    if (s.disposition?.comment === 1) o.commentary = true;
    return o;
  });
  const dur = [j.format?.duration, ...streams.map((s) => s.duration)].map(parseFloat).filter((n) => Number.isFinite(n) && n > 0);
  const subtitles = streams.filter((s) => s.codec_type === 'subtitle').map((s, index) => ({
    index, lang: s.tags?.language || s.tags?.LANGUAGE,
    title: s.tags?.title || s.tags?.TITLE, codec: s.codec_name,
    forced: !!s.disposition?.forced, hearing_impaired: !!s.disposition?.hearing_impaired,
  }));
  const out = { audio, subtitles };
  const container = detectContainer(j);
  if (container) out.container = container;
  if (j.format?.format_name) out.format = String(j.format.format_name).toLowerCase();
  if (video) out.video = video;
  if (dur.length) out.duration = Math.max(...dur);
  // chapters of the file itself ('Opening', 'Ending'…): exact intro/credits times for this very copy
  const chapters = (j.chapters || []).map((c) => ({
    start: parseFloat(c.start_time), end: parseFloat(c.end_time), title: String(c.tags?.title || c.tags?.TITLE || ''),
  })).filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start);
  if (chapters.length) out.chapters = chapters.slice(0, 64);
  return out;
}

async function probe(res, url) {
  if (isDebridPlaceholderUrl(url)) return send(res, 200, { audio: [], subtitles: [], placeholder: true, finalUrl: url });
  const hit = probes.get(url);
  if (hit && hit.at > Date.now() - PROBE_TTL) return send(res, 200, hit.out);
  if (!(await has(FFPROBE))) return send(res, 501, { error: 'ffprobe missing' });
  try {
    const finalUrl = await resolveFinalUrl(url);
    if (isDebridPlaceholderUrl(finalUrl)) {
      return send(res, 200, { audio: [], subtitles: [], placeholder: true, finalUrl });
    }
    const out = summarise(await runProbe(finalUrl || url));
    // Never cache very short clips (< 120 s): they may be uncached debrid placeholders that resolve on retry.
    if (!out.duration || out.duration >= 120) {
      if (probes.size > 200) probes.delete(probes.keys().next().value);
      probes.set(url, { at: Date.now(), out });
    }
    send(res, 200, out);
  } catch (e) {
    send(res, e?.code === 'TIMEOUT' ? 504 : 502, { error: 'probe failed' });
  }
}

let running = 0;

export const textSubtitleCodec = (codec) => /^(subrip|srt|ass|ssa|webvtt|mov_text|text|ttml)$/.test(codec || '');
const extracted = new Map();
let extracting = 0;

/** Fast subtitle-only WebVTT extraction: small probe budget, skip video/audio/data, flush packets immediately. */
export function subextractArgs(url, index) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', ...INPUT,
    '-probesize', '5M', '-analyzeduration', '5M',
    '-i', url,
    '-vn', '-an', '-dn',
    '-map', `0:s:${index}`,
    '-c:s', 'webvtt',
    '-flush_packets', '1',
    '-f', 'webvtt',
    'pipe:1',
  ];
}

async function subextract(req, res, q) {
  const url = httpUrl(q.get('url'));
  const index = Number(q.get('s'));
  if (!url || q.get('s') === null || !Number.isInteger(index) || index < 0 || index > 63) return send(res, 400, { error: 'bad subtitle request' });
  const key = `${index}|${url}`;
  const hit = extracted.get(key);
  if (hit && Date.now() - hit.at < PROBE_TTL) {
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(hit.body);
  }
  if (extracting >= MAX_EXTRACT) return send(res, 429, { error: 'too many extractions' });
  extracting++;
  let released = false;
  const release = () => { if (!released) { released = true; extracting--; } };
  try {
    if (!(await has(FFMPEG)) || !(await has(FFPROBE))) { release(); return send(res, 501, { error: 'ffmpeg missing' }); }
    const cached = probes.get(url);
    const info = cached && Date.now() - cached.at < PROBE_TTL ? cached.out : summarise(await runProbe(url));
    if (!textSubtitleCodec(info.subtitles?.find((s) => s.index === index)?.codec)) {
      release();
      return send(res, 422, { error: 'unsupported subtitle codec' });
    }
    if (res.destroyed) { release(); return; }

    let p;
    try {
      p = spawn(FFMPEG, subextractArgs(url, index), { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch {
      release();
      return send(res, 501, { error: 'ffmpeg missing' });
    }

    const chunks = [];
    let size = 0;
    let cacheable = true;
    let aborted = false;
    let idleTimer;
    const kill = () => { if (p.exitCode === null && !p.killed) p.kill('SIGKILL'); };
    const resetIdle = (ms) => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { aborted = true; kill(); }, ms);
    };
    resetIdle(25000);
    const maxTimer = setTimeout(() => { aborted = true; kill(); }, 240000);

    const onAbort = () => {
      if (res.writableEnded) return;
      aborted = true;
      kill();
    };
    res.once('close', onAbort);
    req.once('aborted', onAbort);

    const cleanup = () => {
      clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      res.off('close', onAbort);
      req.off('aborted', onAbort);
      release();
    };

    p.stdout.on('data', (c) => {
      if (res.destroyed || aborted) { kill(); return; }
      resetIdle(45000);
      size += c.length;
      if (size > 16e6) { aborted = true; kill(); return; }
      if (size <= 8e6) chunks.push(c); else cacheable = false;
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      }
      res.write(c);
    });

    p.once('error', () => {
      cleanup();
      if (!res.headersSent) send(res, 502, { error: 'subtitle extraction failed' });
      else if (!res.writableEnded) res.end();
    });

    p.once('close', (code) => {
      cleanup();
      if (code === 0 && !aborted && cacheable && chunks.length) {
        const body = Buffer.concat(chunks);
        if (body.includes(Buffer.from('-->'))) {
          if (extracted.size >= 8) extracted.delete(extracted.keys().next().value);
          extracted.set(key, { body, at: Date.now() });
        }
      }
      if (!res.headersSent) {
        send(res, code === 0 ? 422 : 502, { error: code === 0 ? 'empty subtitles' : 'subtitle extraction failed' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  } catch {
    release();
    if (!res.destroyed && !res.headersSent) send(res, 502, { error: 'subtitle extraction failed' });
  }
}

// Short fragments let Chromium start/resume without waiting for a distant video keyframe.
export function remuxArgs(url, a, t, videoEncoder, opts) {
  const enc = videoEncoder && videoEncoder !== 'copy'
    ? H264_ENCODERS.find((e) => e.name === videoEncoder) || H264_ENCODERS[H264_ENCODERS.length - 1]
    : null;
  const videoArgs = enc
    ? (opts?.highQuality && H264_HIGH_QUALITY[enc.name] ? H264_HIGH_QUALITY[enc.name] : enc.args)
    : ['-c:v', 'copy'];
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', ...INPUT,
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
    ...(t > 0 ? ['-ss', String(t)] : []),
    '-i', url,
    '-map', '0:v:0', '-map', `0:a:${a}`, '-sn', '-dn',
    ...videoArgs, '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
    '-avoid_negative_ts', 'make_zero',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-frag_duration', '1000000', 'pipe:1',
  ];
}

async function remux(req, res, q) {
  const url = httpUrl(q.get('url'));
  if (!url) return send(res, 400, { error: 'bad url' });
  const a = q.get('a') === null ? 0 : Number(q.get('a'));
  const t = q.get('t') === null ? 0 : Number(q.get('t'));
  const v = q.get('v') || '';
  if (!Number.isInteger(a) || a < 0 || a > 63) return send(res, 400, { error: 'bad a' });
  if (!Number.isFinite(t) || t < 0 || t > 86400) return send(res, 400, { error: 'bad t' });
  if (v && v !== 'h264') return send(res, 400, { error: 'bad v' });
  if (!(await has(FFMPEG))) return send(res, 501, { error: 'ffmpeg missing' });
  let encoder = null;
  if (v === 'h264') {
    encoder = await getH264Encoder();
    if (!encoder) return send(res, 501, { error: 'no h264 encoder' });
  }
  if (res.destroyed) return;
  if (running >= MAX_REMUX) return send(res, 429, { error: 'too many streams' });

  // seeking = the client opens a new request with another t, so every request starts at t
  const args = remuxArgs(url, a, t, encoder, { highQuality: true });
  let p;
  try { p = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { return send(res, 501, { error: 'ffmpeg missing' }); }
  running++;
  let gone = false;
  const stop = () => { if (!gone) { gone = true; running--; } if (p.exitCode === null && !p.killed) p.kill('SIGKILL'); };
  res.on('close', stop); // client left (or finished): never leave ffmpeg running
  req.on('aborted', stop);
  p.on('error', () => { stop(); send(res, 501, { error: 'ffmpeg missing' }); });
  p.on('close', () => {
    if (!gone) { gone = true; running--; }
    if (!res.headersSent) send(res, 502, { error: 'remux failed' }); else res.end();
  });
  // headers only once the first bytes exist, so a failure can still be a real error status
  p.stdout.once('data', (first) => {
    if (res.destroyed) return stop();
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' });
    res.write(first);
    p.stdout.pipe(res);
  });
}

/** Handles /api/probe, /api/remux and /api/ffmpeg. Returns false for other paths. */
// ---------- speech energy for subtitle sync ----------
// Decodes only the sound of a stretch of the film (mono 16 kHz) and returns, every 100 ms, the
// voice-band loudness weighted by its share of the sound: the same measure the player uses live
// (src/lib/audioSync.ts), so the PC can sync subtitles before showing them instead of after 2 min.
function fftPower(re) {
  const n = re.length, im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  const out = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) out[i] = re[i] * re[i] + im[i] * im[i];
  return out;
}

let speechRunning = 0;

export async function handleSpeech(req, res, q, deps) {
  const url = httpUrl(q.get('url'));
  if (!url) return send(res, 400, { error: 'bad url' });
  const fromRaw = q.get('from');
  const from = fromRaw === null || fromRaw === '' ? 0 : Number(fromRaw);
  if (!Number.isFinite(from) || from < 0 || from > 86400) return send(res, 400, { error: 'bad from' });
  const durRaw = q.get('dur');
  const durNum = durRaw === null || durRaw === '' ? 150 : Number(durRaw);
  if (!Number.isFinite(durNum) || durNum <= 0 || durNum > 300) return send(res, 400, { error: 'bad dur' });
  const dur = Math.max(30, durNum);
  const aRaw = q.get('a');
  const a = aRaw === null || aRaw === '' ? 0 : Number(aRaw);
  if (!Number.isInteger(a) || a < 0 || a > 63) return send(res, 400, { error: 'bad a' });
  const checkBin = deps?.has ?? has;
  if (!(await checkBin(FFMPEG))) return send(res, 501, { error: 'ffmpeg missing' });
  if (res.destroyed) return;
  const maxConcurrent = deps?.maxConcurrent ?? MAX_SPEECH;
  if (speechRunning >= maxConcurrent) return send(res, 429, { error: 'too many speech requests' });
  speechRunning++;
  let released = false;
  const release = () => { if (!released) { released = true; speechRunning--; } };
  try {
    const RATE = 16000, HOP = 1600, N = 2048;
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...INPUT, '-ss', String(from), '-i', url, '-t', String(dur),
      '-map', `0:a:${a}`, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'];
    const spawnFn = deps?.spawn ?? spawn;
    let p;
    try {
      p = spawnFn(FFMPEG, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return send(res, 501, { error: 'ffmpeg missing' });
    }
    let timedOut = false;
    let aborted = false;
    let spawnErr = false;
    const kill = () => { try { if (p.exitCode === null && !p.killed) p.kill('SIGKILL'); } catch { /* gone */ } };
    const onAbort = () => {
      if (res.writableEnded) return;
      aborted = true;
      kill();
    };
    res.once?.('close', onAbort);
    req.once?.('aborted', onAbort);
    const chunks = [];
    let totalBytes = 0;
    const maxBytes = RATE * 2 * (dur + 5);
    const timeoutMs = deps?.timeoutMs ?? SPEECH_TIMEOUT_MS;
    let timer;
    const code = await new Promise((resolve) => {
      let settled = false;
      const fin = (c) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        res.off?.('close', onAbort);
        req.off?.('aborted', onAbort);
        resolve(c);
      };
      timer = setTimeout(() => { timedOut = true; kill(); fin(-1); }, timeoutMs);
      timer.unref?.();
      p.stdout?.on('data', (c) => {
        if (aborted || timedOut || res.destroyed) { kill(); return; }
        totalBytes += c.length;
        if (totalBytes > maxBytes) { kill(); return; }
        chunks.push(c);
      });
      p.once('error', () => { spawnErr = true; kill(); fin(-1); });
      p.once('close', (c) => fin(c));
    });
    if (aborted || res.destroyed) return;
    if (spawnErr) return send(res, 501, { error: 'ffmpeg missing' });
    if (timedOut) return send(res, 504, { error: 'speech timeout' });
    const buf = Buffer.concat(chunks);
    const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
    if (pcm.length < RATE * 20) return send(res, 502, { error: 'no sound', code });
    const hz = RATE / N, samples = [];
    for (let start = 0; start + N <= pcm.length; start += HOP) {
      const frame = new Float64Array(N);
      for (let i = 0; i < N; i++) frame[i] = pcm[start + i] / 32768 * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)));
      const pw = fftPower(frame);
      let voice = 0, all = 0;
      for (let i = 1; i < pw.length; i++) {
        const f = i * hz;
        if (f > 8000) break;
        all += pw[i];
        if (f >= 300 && f <= 3400) voice += pw[i];
      }
      samples.push([+(from + start / RATE).toFixed(2), all > 0 ? +(Math.sqrt(voice) * (voice / all)).toExponential(4) : 0]);
    }
    return send(res, 200, { samples });
  } finally {
    release();
  }
}

export function ffmpegRoute(req, res, u) {
  const p = u.pathname;
  if (p !== '/api/probe' && p !== '/api/remux' && p !== '/api/ffmpeg' && p !== '/api/subextract' && p !== '/api/speech') return false;
  if (req.method !== 'GET') { send(res, 405, { error: 'method' }); return true; }
  const done = (async () => {
    if (p === '/api/ffmpeg') {
      const ok = (await has(FFMPEG)) && (await has(FFPROBE));
      const h264Encoder = ok ? await getH264Encoder() : null;
      return send(res, 200, { ok, h264Encoder });
    }
    if (p === '/api/remux') return remux(req, res, u.searchParams);
    if (p === '/api/subextract') return subextract(req, res, u.searchParams);
    if (p === '/api/speech') return handleSpeech(req, res, u.searchParams);
    const url = httpUrl(u.searchParams.get('url'));
    return url ? probe(res, url) : send(res, 400, { error: 'bad url' });
  })();
  done.catch(() => send(res, 500, { error: 'ffmpeg route' }));
  return true;
}

// Run the 1-second H.264 encoder self-test once at server startup (skip during unit tests).
const isTestRun = !!process.env.NODE_TEST_CONTEXT
  || process.execArgv.some((a) => a === '--test' || a.startsWith('--test-'))
  || process.argv.some((a) => /\.test\.[cm]?[jt]s$/i.test(a));
if (!isTestRun) {
  getH264Encoder().catch(() => {});
}
