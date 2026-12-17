import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasProperSource,
  hasUnwantedAudio,
  inCinemaWindow,
  isCamRip,
  isExtra,
  isForeignHardSub,
  nextSource,
  parseStream,
  rankStreams,
  streamScore,
} from '../src/lib/streams.ts';
import { qualityGateDecision, qualityGateReason } from '../src/lib/qualityGate.ts';
import {
  badStreams,
  chooseBestProbedCandidate,
  judgeProbe,
  nextBetter,
  nextSmoothSource,
  pickProbeCandidates,
  streamKey,
} from '../src/lib/failover.ts';
import { mergeStreams, parseTorrentioStreams } from '../src/api/sourcesCore.ts';

interface CorpusCase {
  id: string;
  name: string;
  title: string;
  filename?: string;
  movieTitle?: string;
  origLang?: string;
  anime?: boolean;
  expectCam?: boolean;
  expectGate?: 'cam' | 'extra' | 'hardsub' | null;
  expectProper?: boolean;
  expectUnwantedAudio?: boolean;
  expectMultiAudio?: boolean;
  expectQuality?: number;
}

const mkRaw = (c: CorpusCase, i: number) => ({
  name: c.name,
  title: c.title,
  url: `https://addon.example/stream/${i}-${encodeURIComponent(c.id)}.mp4`,
  behaviorHints: c.filename ? { filename: c.filename } : undefined,
});

// 80+ realistic release names & Torrentio/addon-style stream titles
const CORPUS: CorpusCase[] = [
  // ==================== 1. TRUE CAM / TS / TC / SCR / PRE-DVD / HARDSUB / LINE (28 cases) ====================
  {
    id: 'cam-hdcam-torrentio',
    name: 'Torrentio\n1080p',
    title: 'Deadpool.and.Wolverine.2024.1080p.HDCAM.x264-C1NEM4\n👤 940 💾 2.15 GB ⚙️ 1337x',
    filename: 'Deadpool.and.Wolverine.2024.1080p.HDCAM.x264-C1NEM4.mkv',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'cam-camrip-rd',
    name: '[RD+] Torrentio\nCAM',
    title: 'Gladiator.II.2024.CAMRip.XviD-EVO\n👤 310 💾 1.38 GB ⚙️ TPB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'cam-hq-cam-hyphen',
    name: '[RD⚡] Comet\n720p',
    title: 'Wicked.2024.720p.HQ-Cam.AAC.H264\n👤 180 💾 1.65 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'cam-hd-cam-dot',
    name: 'Knightcrawler\n1080p',
    title: 'Mufasa.The.Lion.King.2024.1080p.HD.CAM.x264\n👥 120 💾 2.4 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'ts-plain',
    name: 'Torrentio\n1080p',
    title: 'Dune.Part.Two.2024.1080p.TS.x264-RGB\n👤 612 💾 3.12 GB ⚙️ TorrentGalaxy',
    filename: 'Dune.Part.Two.2024.1080p.TS.x264-RGB.mp4',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'ts-hdts',
    name: '[RD+] MediaFusion\n1080p',
    title: 'Kraven.the.Hunter.2024.1080p.HDTS.AC3.x264-Slot\n👤 245 💾 2.8 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'ts-hq-ts-no-hyphen',
    name: 'Torrentio\n1080p',
    title: 'Moana.2.2024.1080p.HQTS.x264\n👤 95 💾 2.1 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'ts-telesync-word',
    name: 'Torrentio\nTeleSync',
    title: 'Sonic.the.Hedgehog.3.2024.1080p.TELESYNC.x264-COLLECTiVE\n👤 410 💾 4.56 GB ⚙️ 1337x',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'ts-tele-dot-sync',
    name: '[RD⚡] Torrentio\n720p',
    title: 'Nosferatu.2024.720p.Tele.Sync.AAC\n👤 55 💾 1.45 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'tc-plain',
    name: 'Torrentio\n720p',
    title: 'Spider.Man.No.Way.Home.2021.720p.TC.x264\n👤 88 💾 1.9 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'tc-hdtc',
    name: '[RD+] Torrentio\n1080p',
    title: 'Avatar.The.Way.of.Water.2022.1080p.HDTC.x264\n👤 144 💾 3.4 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'tc-telecine',
    name: 'Torrentio\n1080p',
    title: 'Tenet.2020.1080p.TELECINE.x264\n👤 32 💾 2.9 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'scr-dvdscr',
    name: 'Torrentio\n480p',
    title: 'The.Holdovers.2023.DVDSCR.x264-EVO\n👤 170 💾 1.1 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'scr-plain',
    name: '[RD+] Jackettio\n1080p',
    title: 'Anora.2024.1080p.SCR.AAC.x264\n👤 75 💾 2.2 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'scr-webscr',
    name: 'Torrentio\n1080p',
    title: 'Poor.Things.2023.1080p.WEBSCR.x264\n👤 60 💾 2.0 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'predvd-rip',
    name: 'Torrentio\n720p',
    title: 'Pushpa.2.2024.720p.PreDVDRip.x264\n👤 190 💾 1.7 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'new-source-cam',
    name: 'Torrentio\n1080p',
    title: 'Venom.The.Last.Dance.2024.1080p.New Source.x264\n👤 220 💾 2.5 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'new-dot-source',
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Red.One.2024.1080p.New.Source.AAC.mp4\n👤 130 💾 2.1 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 's-print',
    name: 'Torrentio\n1080p',
    title: 'Kalki.2898.AD.2024.1080p.S-Print.x264\n👤 140 💾 2.3 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 's-dot-print',
    name: 'Torrentio\n720p',
    title: 'Stree.2.2024.720p.HQ.S.Print.AAC\n👤 85 💾 1.4 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'workprint',
    name: 'Torrentio\n480p',
    title: 'X-Men.Origins.Wolverine.2009.WORKPRINT.XviD\n👤 19 💾 700 MB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'line-audio-only',
    name: 'Torrentio\n1080p',
    title: 'Superman.2025.1080p.Line.Audio.x264\n👤 210 💾 2.6 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'hq-line-audio',
    name: '[RD+] Torrentio\n1080p',
    title: 'Fantastic.Four.2025.1080p.HQ.Line.AAC.x264\n👤 115 💾 2.1 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'mic-dubbed',
    name: 'Torrentio\n720p',
    title: 'Thunderbolts.2025.720p.Mic.Audio.x264\n👤 40 💾 1.3 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'cinema-city',
    name: 'Torrentio\n1080p',
    title: 'Jujutsu.Kaisen.Execution.2025.1080p.CinemaCity.mp4\n👤 30 💾 1.9 GB',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'korsub',
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Parasite.2019.1080p.HDRip.KORSUB.x264\n👤 90 💾 2.4 GB',
    expectCam: true, expectGate: 'hardsub',
  },
  {
    id: 'hc-hdrip',
    name: 'Torrentio\n1080p',
    title: 'The.Batman.2022.1080p.HC.HDRip.x264\n👤 120 💾 2.7 GB',
    expectCam: true, expectGate: 'hardsub',
  },
  {
    id: 'hardsub-dot',
    name: 'Torrentio\n1080p',
    title: 'Godzilla.Minus.One.2023.1080p.Hard.Sub.x264\n👤 75 💾 2.5 GB',
    expectCam: true, expectGate: 'hardsub',
  },

  // ==================== 2. FOREIGN HARDSUBS & FOREIGN DUBS & EXTRAS (14 cases) ====================
  {
    id: 'ar-sub-tag',
    name: 'Torrentio\n1080p',
    title: 'Oppenheimer.2023.1080p.WEB-DL.AR-SUB.x264\n👤 300 💾 3.1 GB',
    expectCam: false, expectGate: 'hardsub',
  },
  {
    id: 'arabic-script-mutarjam',
    name: 'Torrentio\n1080p',
    title: 'Movie.2025.1080p.WEB-DL.مترجم\n👤 450 💾 2.2 GB',
    expectCam: false, expectGate: 'hardsub',
  },
  {
    id: 'egybest-tag',
    name: 'Personal Cinema\n1080p',
    title: '[EgyBest] Dune.Part.Two.2024.1080p.BluRay.x264\n💾 2.4 GB',
    expectCam: false, expectGate: 'hardsub',
  },
  {
    id: 'akwam-tag',
    name: 'Personal Cinema\n1080p',
    title: 'Akwam.Dune.2024.1080p.WEB-DL.mp4\n💾 2.0 GB',
    expectCam: false, expectGate: 'hardsub',
  },
  {
    id: 'chs-hardsub',
    name: 'Torrentio\n1080p',
    title: '[YYeTs] Inception.2010.1080p.BluRay.[CHS].mp4\n👤 40 💾 2.5 GB',
    expectCam: false, expectGate: 'hardsub',
  },
  {
    id: 'chinese-embedded-neiqian',
    name: 'Torrentio\n1080p',
    title: 'Movie.2024.1080p.WEB-DL.简繁内嵌.mp4\n👤 25 💾 2.1 GB',
    expectCam: false, expectGate: 'hardsub',
  },
  {
    id: 'foreign-dub-russian',
    name: 'Torrentio\n1080p',
    title: 'Inception.2010.1080p.BluRay.RUS.x264\n👤 500 💾 3.5 GB 🇷🇺',
    expectCam: false, expectGate: null, expectUnwantedAudio: true,
  },
  {
    id: 'foreign-dub-latino',
    name: 'Torrentio\n1080p',
    title: 'Avengers.Endgame.2019.1080p.WEB-DL.LAT.x264\n👤 400 💾 3.0 GB 🇲🇽',
    expectCam: false, expectGate: null, expectUnwantedAudio: true,
  },
  {
    id: 'foreign-dub-hindi',
    name: 'Torrentio\n1080p',
    title: 'Spider.Man.2023.1080p.WEB-DL.Hindi.AAC\n👤 350 💾 2.2 GB',
    expectCam: false, expectGate: null, expectUnwantedAudio: true,
  },
  {
    id: 'extra-trailer',
    name: 'Torrentio\n1080p',
    title: 'Dune.Part.Three.2026.Official.Trailer.1080p.mp4\n👤 50 💾 120 MB',
    expectCam: false, expectGate: 'extra',
  },
  {
    id: 'extra-sample-file',
    name: 'Torrentio\n1080p',
    title: 'Dune.2024.1080p.BluRay.Sample.mkv\n👤 10 💾 45 MB',
    filename: 'Sample/Dune.2024.1080p.BluRay.Sample.mkv',
    expectCam: false, expectGate: 'extra',
  },
  {
    id: 'extra-samples-dir',
    name: 'Torrentio\n1080p',
    title: 'Dune.2024.1080p.BluRay.x264\n👤 10 💾 45 MB',
    filename: 'Samples/clip01.mkv',
    expectCam: false, expectGate: 'extra',
  },
  {
    id: 'extra-featurette',
    name: 'Torrentio\n1080p',
    title: 'Oppenheimer.2023.Behind.the.Scenes.Featurette.1080p.WEB-DL.mkv\n👤 15 💾 350 MB',
    movieTitle: 'Oppenheimer',
    expectCam: false, expectGate: 'extra',
  },
  {
    id: 'extra-stage-greeting',
    name: '[RD+] Personal Cinema\n1080p',
    title: 'Extras/Opening Day Stage Greeting.mkv\n💾 3.8 GB',
    movieTitle: 'JUJUTSU KAISEN: Execution',
    expectCam: false, expectGate: 'extra',
  },

  // ==================== 3. TRUE GOOD COPIES WITH TRICKY SUBSTRINGS (MUST NOT TRIGGER CAM/EXTRA/DUB) (40 cases) ====================
  {
    id: 'good-cameron',
    name: '[RD+] Torrentio\n1080p',
    title: 'Cameron.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX\n👤 120 💾 3.8 GB ⚙️ 1337x',
    filename: 'Cameron.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX.mkv',
    movieTitle: 'Cameron',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false, expectQuality: 1080,
  },
  {
    id: 'good-camera-obscura',
    name: 'Torrentio\n1080p',
    title: 'Camera.Obscura.2020.1080p.BluRay.x264-ROVERS\n👤 42 💾 7.6 GB',
    movieTitle: 'Camera Obscura',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-scream-vi',
    name: 'Torrentio\n4k',
    title: 'Scream.VI.2023.2160p.UHD.BluRay.Remux.DV.HDR.TrueHD.7.1.Atmos-FraMeSToR\n👤 85 💾 54.2 GB',
    movieTitle: 'Scream VI',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false, expectQuality: 2160,
  },
  {
    id: 'good-tsunami',
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Tsunami.2024.1080p.NF.WEB-DL.DDP5.1.H.264-NTb\n👤 210 💾 4.1 GB',
    movieTitle: 'Tsunami',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-its-always-sunny',
    name: 'Torrentio\n1080p',
    title: 'Its.Always.Sunny.in.Philadelphia.S16E01.1080p.WEB-DL.DDP5.1.H.264-NTb\n👤 160 💾 1.4 GB',
    movieTitle: "It's Always Sunny in Philadelphia",
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-toy-story',
    name: '[RD+] Torrentio\n4K HDR',
    title: 'Toy.Story.4.2019.2160p.DSNP.WEB-DL.DTS-HD.MA.7.1.HEVC-FLUX\n👤 340 💾 14.8 GB 🇬🇧',
    movieTitle: 'Toy Story 4',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false, expectQuality: 2160,
  },
  {
    id: 'good-h264-ts-mp4-container',
    name: 'Torrentio\n1080p',
    title: 'The.Arrival.2016.1080p.WEB-DL.H.264.TS.MP4\n👤 95 💾 2.8 GB',
    filename: 'The.Arrival.2016.1080p.WEB-DL.H.264.TS.MP4',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false, expectQuality: 1080,
  },
  {
    id: 'good-h264-ts-mp4-no-webdl',
    name: 'Addon\n1080p',
    title: 'Broadcast.Special.2024.1080p.H.264.TS.MP4\n👤 30 💾 1.9 GB',
    filename: 'Broadcast.Special.2024.1080p.H.264.TS.MP4',
    expectCam: false, expectGate: null, expectUnwantedAudio: false, expectQuality: 1080,
  },
  {
    id: 'good-mpeg-ts-ext',
    name: 'Addon\n1080p',
    title: 'Channel.Concert.2024.1080p.HDTV.x264.ts\n👤 40 💾 3.5 GB',
    filename: 'Channel.Concert.2024.1080p.HDTV.x264.ts',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-dts-hd-ma',
    name: 'Torrentio\n1080p',
    title: 'Interstellar.2014.1080p.BluRay.DTS-HD.MA.5.1.x264-SPARKS\n👤 420 💾 14.5 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-dts-x',
    name: '[RD+] Comet\n4k',
    title: 'Jurassic.Park.1993.2160p.UHD.BluRay.DTS-X.7.1.HEVC-DON\n👤 110 💾 28.4 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-truehd-atmos',
    name: 'Torrentio\n4k',
    title: 'Top.Gun.Maverick.2022.2160p.UHD.BluRay.TrueHD.7.1.Atmos.x265\n👤 510 💾 24.1 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-secret-life',
    name: 'Torrentio\n1080p',
    title: 'The.Secret.Life.of.Walter.Mitty.2013.1080p.BluRay.x264-SPARKS\n👤 90 💾 9.8 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-scratch',
    name: 'Torrentio\n1080p',
    title: 'Scratch.2022.1080p.ATVP.WEB-DL.DDP5.1.H.264\n👤 35 💾 3.1 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-script-scroll',
    name: 'Torrentio\n1080p',
    title: 'Script.Scroll.2023.1080p.WEBRip.x264-YTS\n👤 70 💾 1.9 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-screenplay',
    name: 'Torrentio\n1080p',
    title: 'Screenplay.2021.1080p.WEB-DL.AAC2.0.H.264\n👤 22 💾 2.5 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-hcdat',
    name: '[RD+] Torrentio\n1080p',
    title: 'HCDAT.Project.2024.1080p.WEB-DL.x264-NTb\n👤 45 💾 3.4 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-hc-andersen',
    name: 'Torrentio\n1080p',
    title: 'H.C.Andersen.2024.1080p.BluRay.x264\n👤 18 💾 5.5 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-sprint-series',
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Sprint.S01E01.2024.1080p.NF.WEB-DL.DDP5.1.H.264-NTb\n👤 110 💾 1.8 GB',
    movieTitle: 'Sprint',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-thin-red-line',
    name: 'Torrentio\n1080p',
    title: 'The.Thin.Red.Line.1998.1080p.BluRay.DTS-HD.MA.5.1.x264\n👤 65 💾 15.2 GB',
    movieTitle: 'The Thin Red Line',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-walk-the-line',
    name: 'Torrentio\n1080p',
    title: 'Walk.the.Line.2005.1080p.BluRay.x264-CiNEFiLE\n👤 55 💾 10.9 GB',
    movieTitle: 'Walk the Line',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-line-of-duty',
    name: 'Torrentio\n1080p',
    title: 'Line.of.Duty.S06E01.1080p.HDTV.H.264-MTB\n👤 88 💾 2.1 GB',
    movieTitle: 'Line of Duty',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-gb-uk-tag',
    name: '[RD+] Torrentio\n1080p',
    title: 'Sherlock.S04E01.1080p.BluRay.x264.[GB]\n👤 95 💾 4.2 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-multi-subs-not-multi-audio',
    name: 'Torrentio\n1080p',
    title: 'Dune.2021.1080p.WEB-DL.DDP5.1.H.264.Multi-Subs\n👤 260 💾 4.8 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false, expectMultiAudio: false,
  },
  {
    id: 'good-french-subtitles-not-dub',
    name: 'Torrentio\n1080p',
    title: 'Past.Lives.2023.1080p.WEB-DL.x264.[French.Subtitles]\n👤 70 💾 2.6 GB',
    origLang: 'en',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-pl-subs-not-dub',
    name: 'Torrentio\n1080p',
    title: 'The.Substance.2024.1080p.WEB-DL.H.264.[PL.Subs]\n👤 140 💾 3.9 GB',
    origLang: 'en',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-the-extra-movie',
    name: 'Torrentio\n1080p',
    title: 'The.Extra.2006.1080p.WEB-DL.x264\n👤 14 💾 2.1 GB',
    filename: 'The Extra/The.Extra.2006.1080p.WEB-DL.x264.mkv',
    movieTitle: 'The Extra',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-featurette-movie',
    name: 'Torrentio\n1080p',
    title: 'Featurette.2023.1080p.WEBRip.x264\n👤 12 💾 1.8 GB',
    movieTitle: 'Featurette',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-the-interview-movie',
    name: 'Torrentio\n1080p',
    title: 'The.Interview.2014.1080p.BluRay.x264-SPARKS\n👤 150 💾 8.7 GB',
    movieTitle: 'The Interview',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-cam-2018-movie',
    name: '[RD+] Torrentio\n1080p',
    title: 'Cam.2018.1080p.NF.WEB-DL.DDP5.1.H.264-NTG\n👤 64 💾 3.3 GB',
    movieTitle: 'Cam',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'cam-on-cam-2018-movie',
    name: 'Torrentio\n1080p',
    title: 'Cam.2018.1080p.HDCAM.x264\n👤 20 💾 1.5 GB',
    movieTitle: 'Cam',
    expectCam: true, expectGate: 'cam', expectProper: false,
  },
  {
    id: 'good-bluray-dot',
    name: 'Torrentio\n1080p',
    title: 'Inception.2010.1080p.Blu.Ray.x264-SPARKS\n👤 190 💾 9.5 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'good-web-scene-uppercase',
    name: '[RD+] Torrentio\n1080p',
    title: 'Flow.2024.1080p.WEB.H.264-EDITH\n👤 280 💾 3.4 GB',
    expectCam: false, expectGate: null, expectProper: true, expectUnwantedAudio: false,
  },
  {
    id: 'madame-web-cam-not-proper',
    name: 'Torrentio\n1080p',
    title: 'Madame.Web.2024.1080p.x264-GRP\n👤 300 💾 2.0 GB',
    movieTitle: 'Madame Web',
    expectCam: false, expectGate: null, expectProper: false, expectUnwantedAudio: false,
  },
  {
    id: 'good-itunes',
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Killers.of.the.Flower.Moon.2023.1080p.iTunes.WEB-DL.DDP5.1.Atmos\n👤 180 💾 7.2 GB',
    expectCam: false, expectGate: null, expectProper: true,
  },
  {
    id: 'good-ituneshd-only',
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Coda.2021.1080p.iTunesHD.H.264.AAC\n👤 90 💾 4.0 GB',
    expectCam: false, expectGate: null, expectProper: true,
  },
  {
    id: 'good-amzn-only',
    name: 'Torrentio\n1080p',
    title: 'Road.House.2024.1080p.AMZN.DDP5.1.Atmos.H.264\n👤 320 💾 5.6 GB',
    expectCam: false, expectGate: null, expectProper: true,
  },
  {
    id: 'good-nf-only',
    name: 'Torrentio\n4k',
    title: 'Rebel.Ridge.2024.2160p.NF.DDP5.1.Atmos.HEVC\n👤 400 💾 11.2 GB',
    expectCam: false, expectGate: null, expectProper: true, expectQuality: 2160,
  },
  {
    id: 'good-dsnp-only',
    name: 'Torrentio\n1080p',
    title: 'Inside.Out.2.2024.1080p.DSNP.DDP5.1.H.264\n👤 275 💾 4.4 GB',
    expectCam: false, expectGate: null, expectProper: true,
  },
  {
    id: 'good-atvp-only',
    name: 'Torrentio\n4k',
    title: 'Wolfs.2024.2160p.ATVP.DV.HDR.DDP5.1.Atmos.HEVC\n👤 310 💾 15.6 GB',
    expectCam: false, expectGate: null, expectProper: true, expectQuality: 2160,
  },

  // ==================== 4. ANIME & DUAL-AUDIO & SOFT-MUXED RELEASES (6 cases) ====================
  {
    id: 'anime-subsplease',
    name: 'Torrentio\n1080p',
    title: '[SubsPlease] Dandadan - 01 (1080p) [A1B2C3D4].mkv\n👤 820 💾 1.4 GB ⚙️ NyaaSi\n🇯🇵',
    origLang: 'ja', anime: true,
    expectCam: false, expectGate: null, expectUnwantedAudio: false, expectQuality: 1080,
  },
  {
    id: 'anime-dual-audio',
    name: '[RD+] Torrentio\n1080p',
    title: '[Judas] Frieren - 01 (1080p) [HEVC x265 10bit][Dual-Audio][Eng-Subs].mkv\n👤 240 💾 620 MB ⚙️ NyaaSi\n🇯🇵 / 🇬🇧',
    origLang: 'ja', anime: true,
    expectCam: false, expectGate: null, expectUnwantedAudio: false,
  },
  {
    id: 'anime-softmux-neifeng',
    name: 'Torrentio\n1080p',
    title: '[LoliHouse] Dungeon Meshi - 01 [WebRip 1080p HEVC-10bit AAC][简繁日内封].mkv\n👤 45 💾 710 MB ⚙️ NyaaSi\n🇯🇵',
    origLang: 'ja', anime: true,
    expectCam: false, expectGate: null, expectUnwantedAudio: false,
  },
  {
    id: 'anime-raw-ohys',
    name: 'Torrentio\n1080p',
    title: '[Ohys-Raws] One Piece - 1100 (TX 1920x1080 x264 AAC).mp4\n👤 190 💾 520 MB ⚙️ NyaaSi\n🇯🇵',
    origLang: 'ja', anime: true,
    expectCam: false, expectGate: null, expectUnwantedAudio: false, expectQuality: 1080,
  },
  {
    id: 'good-720p-webrip',
    name: 'Torrentio\n720p',
    title: 'Anora.2024.720p.WEBRip.x264.AAC-[YTS.MX]\n👤 410 💾 1.05 GB',
    expectCam: false, expectGate: null, expectProper: true, expectQuality: 720,
  },
  {
    id: 'good-480p-dvdrip',
    name: 'Torrentio\n480p',
    title: 'Classic.Film.1995.480p.DVDRip.x264\n👤 25 💾 700 MB',
    expectCam: false, expectGate: null, expectProper: true, expectQuality: 480,
  },
];

test('corpus size is 80+ realistic streams', () => {
  assert.ok(CORPUS.length >= 80, `Expected >= 80 corpus cases, got ${CORPUS.length}`);
});

test('corpus classification: isCamRip / qualityGateReason / hasProperSource / parseStream', () => {
  for (let i = 0; i < CORPUS.length; i++) {
    const c = CORPUS[i];
    const raw = mkRaw(c, i);
    const parsed = parseStream(raw, 'Torrentio', c.origLang ?? 'en', !!c.anime);
    const combined = `${c.name}\n${c.title}\n${c.filename || ''}`;

    if (c.expectCam !== undefined) {
      assert.equal(
        isCamRip(combined, c.movieTitle),
        c.expectCam,
        `[${c.id}] isCamRip mismatch on: ${c.title}`,
      );
      if (c.expectCam) {
        // When no title collision exists, parseStream should also mark CAM
        if (!c.movieTitle) {
          assert.equal(parsed.qualityLabel, 'CAM', `[${c.id}] parseStream qualityLabel should be CAM`);
        }
      } else if (!c.movieTitle) {
        assert.notEqual(parsed.qualityLabel, 'CAM', `[${c.id}] good copy marked CAM in parseStream`);
      }
    }

    if (c.expectGate !== undefined) {
      const gate = qualityGateReason(parsed, c.movieTitle || '');
      assert.equal(gate, c.expectGate, `[${c.id}] qualityGateReason mismatch`);
    }

    if (c.expectProper !== undefined) {
      assert.equal(hasProperSource(combined), c.expectProper, `[${c.id}] hasProperSource mismatch`);
    }

    if (c.expectUnwantedAudio !== undefined) {
      assert.equal(hasUnwantedAudio(parsed), c.expectUnwantedAudio, `[${c.id}] hasUnwantedAudio mismatch (${parsed.audio}:${parsed.audioLangs.join(',')})`);
    }

    if (c.expectMultiAudio !== undefined) {
      assert.equal(parsed.audio === 'multi', c.expectMultiAudio, `[${c.id}] multi audio mismatch (${parsed.audio})`);
    }

    if (c.expectQuality !== undefined) {
      assert.equal(parsed.quality, c.expectQuality, `[${c.id}] quality mismatch`);
    }
  }
});

test('cinema window: digital releases (WEB-DL, WEBRip, BluRay, AMZN, NF, DSNP, ATVP, iTunes) are never penalized or blocked', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const releaseDate = '2026-12-10'; // 6 days ago -> inside cinema window
  assert.equal(inCinemaWindow(releaseDate, now), true);

  const untagged = parseStream({
    name: 'Torrentio\n1080p',
    title: 'Premiere.Film.2026.1080p.x264-GRP\n👤 900 💾 2.1 GB',
    url: 'https://x/untagged.mp4',
  }, 'Torrentio', 'en', false);

  const digitalTags = [
    'Premiere.Film.2026.1080p.WEB-DL.x264',
    'Premiere.Film.2026.1080p.WEBRip.x264',
    'Premiere.Film.2026.1080p.BluRay.x264',
    'Premiere.Film.2026.1080p.Blu.Ray.x264',
    'Premiere.Film.2026.1080p.AMZN.x264',
    'Premiere.Film.2026.1080p.NF.x264',
    'Premiere.Film.2026.1080p.DSNP.x264',
    'Premiere.Film.2026.1080p.ATVP.x264',
    'Premiere.Film.2026.1080p.iTunes.x264',
    'Premiere.Film.2026.1080p.iTunesHD.x264',
    'Premiere.Film.2026.1080p.WEB.H.264-FLUX',
  ];

  for (const t of digitalTags) {
    const digital = parseStream({
      name: 'Torrentio\n1080p',
      title: `${t}\n👤 20 💾 2.1 GB`,
      url: `https://x/${encodeURIComponent(t)}.mp4`,
    }, 'Torrentio', 'en', false);

    // Must beat the 900-seeder untagged copy during the cinema window
    const ranked = rankStreams([untagged, digital], { releaseDate, now });
    assert.equal(ranked[0].url, digital.url, `Digital release should beat untagged copy in cinema window: ${t}`);

    // Score difference must reflect no -3000 penalty on digital
    const scoreOld = streamScore(digital, { releaseDate: '2020-01-01', now });
    const scoreNew = streamScore(digital, { releaseDate, now });
    assert.equal(scoreNew, scoreOld, `Digital release must not receive cinema-window penalty: ${t}`);

    // Streaming premiere must never be blocked by quality gate even alongside CAMs
    const cam = parseStream({
      name: 'Torrentio\nCAM',
      title: 'Premiere.Film.2026.1080p.HDCAM.x264\n👤 500 💾 1.5 GB',
      url: 'https://x/cam.mp4',
    }, 'Torrentio', 'en', false);
    const gate = qualityGateDecision(rankStreams([cam, digital], { releaseDate, now }), 'Premiere Film');
    assert.equal(gate.blocked, false, `Streaming premiere should not be blocked: ${t}`);
    assert.equal(gate.selected?.url, digital.url);
  }
});

test('mergeStreams preserves proper-source tags when addon stripped them and catches Extras/ safely', () => {
  const H = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const stripped = parseStream({
    name: '[RD+] Personal Cinema\n1080p',
    title: 'Flow.2024.1080p\n💾 3.4 GB',
    url: 'https://addon.example/rd/flow',
    infoHash: H,
    fileIdx: 0,
    behaviorHints: { filename: 'Flow.2024.1080p.mkv' },
  }, 'Personal Cinema', 'en', false);

  const torrentio = parseTorrentioStreams([{
    name: 'Torrentio\n1080p',
    title: 'Flow.2024.1080p.WEB-DL.H.264-EDITH\n👤 280 💾 3.4 GB ⚙️ 1337x',
    infoHash: H,
    fileIdx: 0,
    behaviorHints: { filename: 'Flow.2024.1080p.WEB-DL.H.264-EDITH.mkv' },
  }])[0];

  const merged = mergeStreams([stripped], [torrentio]);
  assert.equal(merged.length, 1);
  assert.equal(hasProperSource(`${merged[0].name}\n${merged[0].title}\n${merged[0].filename || ''}`), true);
});

test('failover does not give up on movie titles containing Extra-words or 4K->1080p H.264 smooth switch or duplicate-hash addon fallback', () => {
  const interviewA = parseStream({
    name: 'Addon A\n1080p',
    title: 'The.Interview.2014.1080p.BluRay.x264-A\n👤 50',
    url: 'https://a.example/1.mp4',
    infoHash: '1111111111111111111111111111111111111111',
  }, 'A', 'en', false);
  const interviewB = parseStream({
    name: 'Addon B\n1080p',
    title: 'The.Interview.2014.1080p.WEB-DL.x264-B\n👤 40',
    url: 'https://b.example/2.mp4',
    infoHash: '2222222222222222222222222222222222222222',
  }, 'B', 'en', false);

  // With title passed, failover must NOT disqualify 'The Interview' as an extra
  assert.equal(
    nextBetter(interviewA, [interviewA, interviewB], [interviewA.url!], [], { title: 'The Interview' })?.url,
    interviewB.url,
  );
  assert.equal(
    nextSource(interviewA, [interviewA, interviewB], [], { title: 'The Interview' })?.url,
    interviewB.url,
  );

  // 4K HEVC stutter -> nextSmoothSource must allow 1080p H.264
  const hevc4k = parseStream({
    name: '[RD⚡] Torrentio\n4K',
    title: 'Dune.2024.2160p.WEB-DL.HEVC.10bit\n👤 200',
    url: 'https://rd/4k.mkv',
  }, 'T', 'en', false);
  const h2641080 = parseStream({
    name: '[RD⚡] Torrentio\n1080p',
    title: 'Dune.2024.1080p.WEB-DL.x264\n👤 150',
    url: 'https://rd/1080.mkv',
  }, 'T', 'en', false);
  assert.equal(nextSmoothSource(hevc4k, [hevc4k, h2641080], [], [])?.url, h2641080.url);

  // Duplicate infoHash across two addons when NO other hash exists and it wasn't marked bad (e.g. slow/404/placeholder)
  const hashOnly = '3333333333333333333333333333333333333333';
  const addon1 = parseStream({ name: 'Addon1\n1080p', title: 'Rare.2024.1080p.WEB-DL.x264', url: 'https://a1/file.mp4', infoHash: hashOnly }, 'A1', 'en', false);
  const addon2 = parseStream({ name: 'Addon2\n1080p', title: 'Rare.2024.1080p.WEB-DL.x264', url: 'https://a2/file.mp4', infoHash: hashOnly }, 'A2', 'en', false);
  assert.equal(nextBetter(addon1, [addon1, addon2], [addon1.url!], [])?.url, addon2.url);

  // Still skipped if marked bad (wrong copy)
  assert.equal(nextBetter(addon1, [addon1, addon2], [addon1.url!], [streamKey(addon1)]), null);

  // Known uncached RD stream is skipped when a viable stream remains
  const uncachedRd = parseStream({
    name: '[RD ✗] Torrentio\n1080p',
    title: '[RD ✗] Movie.2024.1080p.WEB-DL.x264',
    url: 'rd://resolve?hash=4444444444444444444444444444444444444444&uncached=1',
  }, 'T', 'en', false);
  const lazyRd = parseStream({
    name: '[RD] Torrentio\n1080p',
    title: '[RD] Movie.2024.1080p.WEB-DL.x264',
    url: 'rd://resolve?hash=5555555555555555555555555555555555555555',
  }, 'T', 'en', false);
  assert.equal(nextBetter(addon1, [addon1, uncachedRd, lazyRd], [addon1.url!], [])?.url, lazyRd.url);

  // chooseBestProbedCandidate: if #0 is a debrid placeholder and #1 is unprobed, pick #1 instead of #0
  const placeholderCand = parseStream({ name: 'A\n1080p', title: 'Movie.2024.1080p.WEB-DL', url: 'https://rd/ph.mp4' }, 'A', 'en', false);
  const untriedCand = parseStream({ name: 'B\n1080p', title: 'Movie.2024.1080p.WEB-DL', url: 'https://rd/ok.mp4' }, 'B', 'en', false);
  const chosen = chooseBestProbedCandidate([
    { stream: placeholderCand, probe: { placeholder: true, duration: 30 } },
    { stream: untriedCand, probe: null },
  ], { expectedRuntimeSec: 6000 });
  assert.equal(chosen?.stream.url, untriedCand.url);
  assert.equal(pickProbeCandidates([placeholderCand, untriedCand]).length, 2);

  // Widescreen 480p cinema crop (854x358) is NOT rejected by judgeProbe, while narrow 360p (640x360) IS rejected
  assert.equal(judgeProbe({ audio: [{ lang: 'eng' }], video: { width: 854, height: 358 }, duration: 5400 }, { originalLang: 'en' }), null);
  assert.equal(judgeProbe({ audio: [{ lang: 'eng' }], video: { width: 640, height: 360 }, duration: 5400 }, { originalLang: 'en' }), 'resolution');

  // Season pack files in the same infoHash have distinct streamKeys when fileIdx > 0
  const packEp1 = { infoHash: hashOnly, fileIdx: 0, title: 'Ep1', url: 'https://x/1' };
  const packEp2 = { infoHash: hashOnly, fileIdx: 1, title: 'Ep2', url: 'https://x/2' };
  assert.notEqual(streamKey(packEp1), streamKey(packEp2));

  // Expired badStreams entries (> 7 days old) do not permanently block a title's streams
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>([
    ['ac-bad-streams-reset', '1'],
    ['ac-bad-streams', JSON.stringify({ ttOld: { keys: [streamKey(addon1)], at: Date.now() - 8 * 86_400_000 } })],
  ]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });
  try {
    assert.deepEqual(badStreams('ttOld'), []);
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
    else delete (globalThis as any).localStorage;
  }
});
