// Watch together: friends connect directly (WebRTC data channels; PeerJS's free public broker only
// introduces them). Each device plays from its own source; what they share is the title, play/pause
// and the position, so everyone sees the same moment.
import Peer, { type DataConnection } from 'peerjs';
import { useSyncExternalStore } from 'react';

export type PartyMsg =
  | { k: 'hello'; name: string }
  | { k: 'title'; type: string; id: string; videoId: string; name: string }
  | { k: 'state'; playing: boolean; time: number; videoId: string; by: string }
  | { k: 'react'; e: string; by: string }
  | { k: 'people'; names: string[] };

type Status = 'idle' | 'connecting' | 'open' | 'error';
interface PartyState { status: Status; role: 'host' | 'guest' | null; code: string; people: string[]; error?: string }

let peer: Peer | null = null;
let conns: DataConnection[] = [];
const names = new Map<DataConnection, string>();
let myName = '';
let st: PartyState = { status: 'idle', role: null, code: '', people: [] };
const subs = new Set<() => void>();
const handlers = new Set<(m: PartyMsg, from: string) => void>();
let lastTitle: Extract<PartyMsg, { k: 'title' }> | null = null;

function set(p: Partial<PartyState>) { st = { ...st, ...p }; subs.forEach((f) => f()); }
export const getParty = () => st;
export function useParty() { return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => st); }
export function onPartyMessage(fn: (m: PartyMsg, from: string) => void) { handlers.add(fn); return () => { handlers.delete(fn); }; }

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const peerId = (code: string) => 'marquee-party-' + code.toUpperCase();

function peopleNow() { return [myName, ...conns.map((c) => names.get(c) || '…')]; }

function deliver(m: PartyMsg, from: string) {
  if (m.k === 'title') lastTitle = m;
  if (m.k === 'people') set({ people: m.names });
  handlers.forEach((h) => h(m, from));
}

function setup(conn: DataConnection) {
  conn.on('open', () => {
    conns.push(conn);
    conn.send({ k: 'hello', name: myName } satisfies PartyMsg);
    if (st.role === 'host' && lastTitle) conn.send(lastTitle);
    set({ status: 'open' });
  });
  conn.on('data', (raw) => {
    const m = raw as PartyMsg;
    if (!m || typeof m !== 'object') return;
    if (m.k === 'hello') {
      names.set(conn, m.name);
      if (st.role === 'host') broadcast({ k: 'people', names: peopleNow() });
      set({ people: peopleNow() });
      return;
    }
    // the host passes every message on to the other guests
    if (st.role === 'host') for (const c of conns) if (c !== conn && c.open) c.send(m);
    deliver(m, names.get(conn) || '');
  });
  conn.on('close', () => {
    conns = conns.filter((c) => c !== conn);
    names.delete(conn);
    if (st.role === 'host') broadcast({ k: 'people', names: peopleNow() });
    set({ people: peopleNow(), status: st.role === 'guest' ? 'error' : st.status, error: st.role === 'guest' ? 'closed' : undefined });
  });
}

export function broadcast(m: PartyMsg) {
  if (m.k === 'title') lastTitle = m;
  for (const c of conns) if (c.open) c.send(m);
}

export function createParty(name: string): Promise<string> {
  leaveParty();
  myName = name;
  const code = newCode();
  set({ status: 'connecting', role: 'host', code, people: [name], error: undefined });
  return new Promise((resolve, reject) => {
    peer = new Peer(peerId(code));
    peer.on('open', () => { set({ status: 'open' }); resolve(code); });
    peer.on('connection', setup);
    peer.on('error', (e: any) => { set({ status: 'error', error: e?.type || 'error' }); reject(e); });
  });
}

export function joinParty(code: string, name: string): Promise<void> {
  leaveParty();
  myName = name;
  set({ status: 'connecting', role: 'guest', code: code.toUpperCase(), people: [name], error: undefined });
  return new Promise((resolve, reject) => {
    peer = new Peer();
    peer.on('open', () => {
      const conn = peer!.connect(peerId(code), { reliable: true });
      setup(conn);
      conn.on('open', () => resolve());
      setTimeout(() => { if (st.status === 'connecting') { set({ status: 'error', error: 'not-found' }); reject(new Error('not found')); } }, 12000);
    });
    peer.on('error', (e: any) => { set({ status: 'error', error: e?.type || 'error' }); reject(e); });
  });
}

export function leaveParty() {
  for (const c of conns) try { c.close(); } catch { /* ignore */ }
  conns = [];
  names.clear();
  try { peer?.destroy(); } catch { /* ignore */ }
  peer = null;
  lastTitle = null;
  set({ status: 'idle', role: null, code: '', people: [], error: undefined });
}

export const inParty = () => st.status === 'open';
export const partyName = () => myName;
