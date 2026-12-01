// Zelvo softphone engine: SIP over WebSocket + WebRTC media, built on SIP.js (MIT).
// UI-agnostic: React subscribes through subscribe()/getSnapshot().
import {
  Invitation,
  Inviter,
  Registerer,
  RegistererState,
  Session,
  SessionState,
  UserAgent,
  Web,
} from 'sip.js';
import type { Provisioning } from '../api';
import { BRAND } from '../brand';
import { playTone, stopTone } from './tones';

export type RegState = 'idle' | 'connecting' | 'registered' | 'unregistered' | 'error';
export type CallState = 'incoming' | 'dialing' | 'ringing' | 'early' | 'active' | 'ended';

export interface CallView {
  id: string;
  direction: 'in' | 'out';
  number: string;
  name?: string;
  state: CallState;
  muted: boolean;
  held: boolean;
  video: boolean;
  cameraOff: boolean;
  startedAt: number;
  answeredAt?: number;
  endReason?: string;
}

export interface EngineSnapshot {
  reg: RegState;
  regError?: string;
  calls: CallView[];
}

export interface DevicePrefs {
  inputId?: string;
  outputId?: string;
  cameraId?: string;
}

interface Entry {
  session: Session;
  view: CallView;
  audio: HTMLAudioElement;
}

const PREFS_KEY = `${BRAND.storagePrefix}.devices`;

function loadPrefs(): DevicePrefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as DevicePrefs;
  } catch {
    return {};
  }
}

export class PhoneEngine {
  private ua?: UserAgent;
  private registerer?: Registerer;
  private prov?: Provisioning;
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private snapshot: EngineSnapshot = { reg: 'idle', calls: [] };
  private stopping = false;
  private reconnectTimer?: number;
  private reconnectAttempts = 0;
  private prefs: DevicePrefs = loadPrefs();
  /** Called for incoming calls (e.g. to show a system notification). */
  onIncoming?: (call: CallView) => void;

  constructor() {
    window.addEventListener('online', () => this.reconnectNow());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.reconnectNow();
    });
  }

  // ---------- store ----------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  getSnapshot = () => this.snapshot;

  private emit(patch: Partial<EngineSnapshot> = {}) {
    this.snapshot = { ...this.snapshot, ...patch, calls: [...this.entries.values()].map((e) => ({ ...e.view })) };
    this.updateTones();
    this.listeners.forEach((fn) => fn());
  }

  // ---------- lifecycle ----------
  async start(prov: Provisioning) {
    await this.stop();
    this.stopping = false;
    this.prov = prov;
    const uri = UserAgent.makeURI(`sip:${prov.sip.username}@${prov.sip.domain}`);
    if (!uri) throw new Error('Invalid SIP account');

    this.ua = new UserAgent({
      uri,
      displayName: prov.sip.displayName,
      authorizationUsername: prov.sip.username,
      authorizationPassword: prov.sip.password,
      transportOptions: { server: prov.sip.wsServer, connectionTimeout: 10, keepAliveInterval: 25 },
      sessionDescriptionHandlerFactoryOptions: {
        peerConnectionConfiguration: { iceServers: prov.iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' },
        iceGatheringTimeout: 3000,
      },
      userAgentString: `${BRAND.name}/${BRAND.version}`,
      logLevel: 'error',
      delegate: {
        onInvite: (inv) => this.handleInvite(inv),
        onConnect: () => {
          this.reconnectAttempts = 0;
          void this.register();
        },
        onDisconnect: (err) => {
          if (this.stopping) return;
          this.emit({ reg: 'connecting', regError: err?.message });
          this.scheduleReconnect();
        },
      },
    });
    this.registerer = new Registerer(this.ua, { expires: 300, refreshFrequency: 80 });
    this.registerer.stateChange.addListener((s) => {
      if (s === RegistererState.Registered) this.emit({ reg: 'registered', regError: undefined });
      else if (s === RegistererState.Unregistered && !this.stopping) this.emit({ reg: 'unregistered' });
    });

    this.emit({ reg: 'connecting', regError: undefined });
    try {
      await this.ua.start();
    } catch (err) {
      this.emit({ reg: 'error', regError: `Cannot reach server: ${(err as Error).message}` });
      this.scheduleReconnect();
    }
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    for (const id of [...this.entries.keys()]) this.hangup(id);
    try { await this.registerer?.unregister(); } catch { /* offline */ }
    try { await this.ua?.stop(); } catch { /* offline */ }
    this.ua = undefined;
    this.registerer = undefined;
    stopTone();
    this.emit({ reg: 'idle', regError: undefined });
  }

  private async register() {
    if (!this.registerer) return;
    try {
      await this.registerer.register({
        requestDelegate: {
          onReject: (res) => {
            const code = res.message.statusCode;
            this.emit({
              reg: 'error',
              regError: code === 401 || code === 403 ? 'SIP credentials rejected' : `Registration failed (${code} ${res.message.reasonPhrase})`,
            });
          },
        },
      });
    } catch (err) {
      this.emit({ reg: 'error', regError: (err as Error).message });
    }
  }

  private scheduleReconnect() {
    if (this.stopping || !this.ua) return;
    clearTimeout(this.reconnectTimer);
    const delay = Math.min(30, 2 ** this.reconnectAttempts) * 1000;
    this.reconnectAttempts++;
    this.reconnectTimer = window.setTimeout(() => {
      this.ua?.reconnect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  private reconnectNow() {
    if (this.stopping || !this.ua || this.ua.isConnected()) return;
    this.reconnectAttempts = 0;
    clearTimeout(this.reconnectTimer);
    this.ua.reconnect().catch(() => this.scheduleReconnect());
  }

  // ---------- calls ----------
  private constraints(video: boolean): MediaStreamConstraints {
    const { inputId, cameraId } = this.prefs;
    return {
      audio: inputId ? { deviceId: { exact: inputId }, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true },
      video: video ? (cameraId ? { deviceId: { exact: cameraId } } : { facingMode: 'user' }) : false,
    };
  }

  private targetUri(target: string) {
    const t = target.trim();
    if (t.startsWith('sip:')) return UserAgent.makeURI(t);
    if (t.includes('@')) return UserAgent.makeURI(`sip:${t}`);
    const digits = t.replace(/[\s().-]/g, '');
    return UserAgent.makeURI(`sip:${encodeURIComponent(digits).replace(/%2B/g, '+')}@${this.prov?.sip.domain}`);
  }

  async call(target: string, video = false): Promise<string> {
    if (!this.ua || this.snapshot.reg !== 'registered') throw new Error('Not connected to the server');
    const uri = this.targetUri(target);
    if (!uri) throw new Error('Invalid number');
    const inviter = new Inviter(this.ua, uri, {
      earlyMedia: true,
      sessionDescriptionHandlerOptions: { constraints: this.constraints(video) },
    });
    const id = inviter.id;
    this.track(id, inviter, {
      id, direction: 'out', number: target.trim(), state: 'dialing',
      muted: false, held: false, video, cameraOff: false, startedAt: Date.now(),
    });
    await inviter.invite({
      requestDelegate: {
        onProgress: (res) => {
          const e = this.entries.get(id);
          if (!e) return;
          const code = res.message.statusCode;
          if (code === 183 && res.message.body) {
            e.view.state = 'early';
            this.attachMedia(id);
          } else if (code === 180 && e.view.state !== 'early') {
            e.view.state = 'ringing';
          }
          this.emit();
        },
        onReject: (res) => {
          const e = this.entries.get(id);
          if (e) e.view.endReason = res.message.statusCode === 486 ? 'Busy' : res.message.reasonPhrase || 'Call failed';
        },
      },
    }).catch((err: Error) => {
      const e = this.entries.get(id);
      if (e) { e.view.endReason = err.message; this.finish(id); }
    });
    return id;
  }

  private handleInvite(inv: Invitation) {
    const id = inv.id;
    const body = inv.request.body || '';
    const view: CallView = {
      id,
      direction: 'in',
      number: inv.remoteIdentity.uri.user || 'Unknown',
      name: inv.remoteIdentity.displayName || undefined,
      state: 'incoming',
      muted: false,
      held: false,
      video: /m=video [1-9]/.test(body),
      cameraOff: false,
      startedAt: Date.now(),
    };
    this.track(id, inv, view);
    this.onIncoming?.(view);
  }

  private track(id: string, session: Session, view: CallView) {
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    document.body.appendChild(audio);
    this.applySink(audio);
    this.entries.set(id, { session, view, audio });

    session.stateChange.addListener((state) => {
      const e = this.entries.get(id);
      if (!e) return;
      if (state === SessionState.Established) {
        e.view.state = 'active';
        e.view.answeredAt = Date.now();
        this.attachMedia(id);
        this.emit();
      } else if (state === SessionState.Terminated) {
        this.finish(id);
      }
    });
    this.emit();
  }

  private finish(id: string) {
    const e = this.entries.get(id);
    if (!e || e.view.state === 'ended') return;
    if (!e.view.endReason) {
      e.view.endReason = e.view.answeredAt ? 'Call ended' : e.view.direction === 'in' ? 'Missed call' : 'Cancelled';
    }
    e.view.state = 'ended';
    e.audio.srcObject = null;
    e.audio.remove();
    this.emit();
    setTimeout(() => {
      this.entries.delete(id);
      this.emit();
    }, 1800);
  }

  private sdh(id: string): Web.SessionDescriptionHandler | undefined {
    return this.entries.get(id)?.session.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
  }

  private attachMedia(id: string) {
    const e = this.entries.get(id);
    const sdh = this.sdh(id);
    if (!e || !sdh) return;
    e.audio.srcObject = sdh.remoteMediaStream;
    e.audio.play().catch(() => { /* autoplay blocked until next gesture */ });
  }

  getStreams(id: string): { local?: MediaStream; remote?: MediaStream } {
    const sdh = this.sdh(id);
    return { local: sdh?.localMediaStream, remote: sdh?.remoteMediaStream };
  }

  async answer(id: string, withVideo?: boolean) {
    const e = this.entries.get(id);
    if (!e || !(e.session instanceof Invitation) || e.view.state !== 'incoming') return;
    // Put any other active call on hold first.
    for (const other of this.entries.values()) {
      if (other.view.id !== id && other.view.state === 'active' && !other.view.held) await this.toggleHold(other.view.id);
    }
    const video = withVideo ?? e.view.video;
    e.view.video = video;
    await e.session.accept({ sessionDescriptionHandlerOptions: { constraints: this.constraints(video) } });
  }

  hangup(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    const s = e.session;
    try {
      if (s.state === SessionState.Initial || s.state === SessionState.Establishing) {
        if (s instanceof Inviter) void s.cancel();
        else if (s instanceof Invitation) {
          e.view.endReason = 'Declined';
          void s.reject({ statusCode: 486 });
        }
      } else if (s.state === SessionState.Established) {
        void s.bye();
      }
    } catch {
      this.finish(id);
    }
  }

  toggleMute(id: string) {
    const e = this.entries.get(id);
    const pc = this.sdh(id)?.peerConnection;
    if (!e || !pc) return;
    e.view.muted = !e.view.muted;
    pc.getSenders().forEach((s) => { if (s.track?.kind === 'audio') s.track.enabled = !e.view.muted; });
    this.emit();
  }

  toggleCamera(id: string) {
    const e = this.entries.get(id);
    const pc = this.sdh(id)?.peerConnection;
    if (!e || !pc) return;
    e.view.cameraOff = !e.view.cameraOff;
    pc.getSenders().forEach((s) => { if (s.track?.kind === 'video') s.track.enabled = !e.view.cameraOff; });
    this.emit();
  }

  async toggleHold(id: string) {
    const e = this.entries.get(id);
    if (!e || e.session.state !== SessionState.Established) return;
    const hold = !e.view.held;
    const opts = (e.session.sessionDescriptionHandlerOptionsReInvite || {}) as Web.SessionDescriptionHandlerOptions;
    opts.hold = hold;
    e.session.sessionDescriptionHandlerOptionsReInvite = opts;
    await e.session.invite({
      requestDelegate: {
        onAccept: () => {
          e.view.held = hold;
          const sdh = this.sdh(id);
          sdh?.enableReceiverTracks(!hold);
          sdh?.enableSenderTracks(!hold);
          if (!hold && e.view.muted) {
            sdh?.peerConnection?.getSenders().forEach((s) => { if (s.track?.kind === 'audio') s.track.enabled = false; });
          }
          this.emit();
        },
      },
    });
  }

  sendDtmf(id: string, tone: string) {
    const e = this.entries.get(id);
    const sdh = this.sdh(id);
    if (!e || !sdh || !/^[0-9A-D#*]$/.test(tone)) return;
    if (!sdh.sendDtmf(tone)) {
      void e.session.info({
        requestOptions: {
          body: { contentDisposition: 'render', contentType: 'application/dtmf-relay', content: `Signal=${tone}\r\nDuration=100` },
        },
      });
    }
  }

  /** Blind transfer (SIP REFER) to another number. */
  async transfer(id: string, target: string) {
    const e = this.entries.get(id);
    const uri = this.targetUri(target);
    if (!e || !uri || e.session.state !== SessionState.Established) return;
    await e.session.refer(uri, {
      requestDelegate: {
        onAccept: () => { e.view.endReason = `Transferred to ${target}`; void e.session.bye().catch(() => undefined); },
      },
    });
  }

  // ---------- devices ----------
  getPrefs() {
    return { ...this.prefs };
  }

  setPrefs(p: DevicePrefs) {
    this.prefs = { ...this.prefs, ...p };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs)); } catch { /* private mode */ }
    for (const e of this.entries.values()) this.applySink(e.audio);
  }

  private applySink(el: HTMLAudioElement) {
    const sink = this.prefs.outputId;
    const media = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (sink && media.setSinkId) media.setSinkId(sink).catch(() => undefined);
  }

  // ---------- tones ----------
  private updateTones() {
    const calls = [...this.entries.values()].map((e) => e.view);
    const incoming = calls.some((c) => c.state === 'incoming');
    const busy = calls.some((c) => c.state === 'active');
    if (incoming) playTone(busy ? 'waiting' : 'ring');
    else if (calls.some((c) => c.state === 'ringing')) playTone('ringback');
    else stopTone();
  }
}

export const engine = new PhoneEngine();
