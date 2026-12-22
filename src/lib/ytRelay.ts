// YouTube refuses to play inside a page that has no web address (the Samsung app runs from the TV's storage),
// so there the trailer sits in a small page on our site (public/yt.html) that passes messages both ways.
import { isTizenApp, siteFile } from './tizen.ts';



export function relayTrailerUrl(videoId: string, params: URLSearchParams): string {
  params.delete('origin'); // the relay page adds its own
  return `${siteFile('yt.html')}?v=${encodeURIComponent(videoId)}&${params.toString()}`;
}

export function isTrailerOrigin(origin: string): boolean {
  if (/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(origin)) return true;
  return isTizenApp() && origin === new URL(siteFile('yt.html')).origin;
}

/** The parts of YouTube's own player object that TrailerModal uses, driven through the relay page. */
export class RelayPlayer {
  private frame: HTMLIFrameElement;
  private ping = 0;
  private state = -1;
  private cur = 0;
  private dur = 0;
  private ready = false;
  private events: any;
  constructor(element: HTMLElement, options: Record<string, unknown>) {
    this.events = options.events || {};
    const p = new URLSearchParams({ enablejsapi: '1' });
    for (const [k, v] of Object.entries((options.playerVars || {}) as Record<string, string | number>)) p.set(k, String(v));
    this.frame = document.createElement('iframe');
    this.frame.src = relayTrailerUrl(String(options.videoId), p);
    this.frame.allow = 'autoplay; encrypted-media; fullscreen';
    this.frame.style.cssText = 'width:100%;height:100%;border:0';
    window.addEventListener('message', this.onMsg);
    element.replaceWith(this.frame);
    let tries = 0;
    this.ping = window.setInterval(() => {
      this.post({ event: 'listening', id: 1, channel: 'widget' });
      if (this.ready || ++tries > 40) window.clearInterval(this.ping);
    }, 400);
  }
  private post(m: unknown) { this.frame.contentWindow?.postMessage(JSON.stringify(m), '*'); }
  private cmd(func: string, args: unknown[] = []) { this.post({ event: 'command', func, args }); }
  private setState(s: number) {
    if (s === this.state) return;
    this.state = s;
    this.events.onStateChange?.({ data: s });
  }
  private onMsg = (e: MessageEvent) => {
    if (e.source !== this.frame.contentWindow || typeof e.data !== 'string') return;
    let d: any;
    try { d = JSON.parse(e.data); } catch { return; }
    if (!d) return;
    if (!this.ready && (d.event === 'onReady' || d.event === 'initialDelivery')) { this.ready = true; this.events.onReady?.({}); }
    if (d.event === 'onStateChange' && typeof d.info === 'number') this.setState(d.info);
    if (d.event === 'onError') this.events.onError?.({ data: Number(d.info) });
    if ((d.event === 'infoDelivery' || d.event === 'initialDelivery') && d.info) {
      if (typeof d.info.currentTime === 'number') this.cur = d.info.currentTime;
      if (typeof d.info.duration === 'number') this.dur = d.info.duration;
      if (typeof d.info.playerState === 'number') this.setState(d.info.playerState);
    }
  };
  destroy() {
    window.clearInterval(this.ping);
    window.removeEventListener('message', this.onMsg);
    this.frame.remove();
  }
  getIframe() { return this.frame; }
  playVideo() { this.cmd('playVideo'); }
  pauseVideo() { this.cmd('pauseVideo'); }
  seekTo(s: number, ahead = true) { this.cur = s; this.cmd('seekTo', [s, ahead]); }
  getCurrentTime() { return this.cur; }
  getDuration() { return this.dur; }
  getPlayerState() { return this.state; }
}
