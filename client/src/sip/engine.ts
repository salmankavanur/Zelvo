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

export type OutputKind = 'bluetooth' | 'headset' | 'speaker' | 'earpiece' | 'default' | 'other';

export interface AudioOutput {
  /** '' = the browser's default output */
  id: string;
  label: string;
  kind: OutputKind;
  groupId: string;
}

export interface AudioRouting {
  outputs: AudioOutput[];
  /** id of the output calls are playing on */
  current: string;
  /** false when the browser doesn't let pages choose an output (e.g. iOS Safari) */
  canSelect: boolean;
}

export interface EngineSnapshot {
  reg: RegState;
  regError?: string;
  calls: CallView[];
  audio: AudioRouting;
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

const BLUETOOTH = /bluetooth|airpods|\bbuds?\b|hands-?free|\bbt\b|a2dp|\bsco\b/i;
const HEADSET = /headset|headphone|earphone|earbud|wired|usb audio|jabra|plantronics|\bpoly\b/i;
const EARPIECE = /earpiece|receiver|handset/i;
const SPEAKER = /speaker/i;

function classify(label: string): OutputKind {
  if (BLUETOOTH.test(label)) return 'bluetooth';
  if (HEADSET.test(label)) return 'headset';
  if (EARPIECE.test(label)) return 'earpiece';
  if (SPEAKER.test(label)) return 'speaker';
  return 'other';
}

/** Audio outputs as the user should see them: one "Default" entry, no duplicates. */
function toOutputs(devices: MediaDeviceInfo[]): AudioOutput[] {
  const out: AudioOutput[] = [{ id: '', label: 'Default', kind: 'default', groupId: '' }];
  for (const d of devices) {
    if (d.kind !== 'audiooutput' || !d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue;
    out.push({ id: d.deviceId, label: d.label || `Output ${out.length}`, kind: classify(d.label), groupId: d.groupId });
  }
  return out;
}

const isPersonal = (o?: AudioOutput) => o?.kind === 'bluetooth' || o?.kind === 'headset';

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
  private snapshot: EngineSnapshot = { reg: 'idle', calls: [], audio: { outputs: [], current: '', canSelect: false } };
  private devices: MediaDeviceInfo[] = [];
  private outputs: AudioOutput[] = toOutputs([]);
  /** output used for calls; chosen automatically unless the user picks one */
  private outputId = '';
  private manualOutput = false;
  private readonly canSelectOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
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
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void this.refreshDevices(true));
  }

  // ---------- store ----------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  getSnapshot = () => this.snapshot;

  private emit(patch: Partial<EngineSnapshot> = {}) {
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      calls: [...this.entries.values()].map((e) => ({ ...e.view })),
      audio: { outputs: this.outputs, current: this.outputId, canSelect: this.canSelectOutput },
    };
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
    if (!this.hasLiveCall()) this.manualOutput = false; // new call: route automatically again
    this.entries.set(id, { session, view, audio });
    this.applySink(audio);
    void this.autoRoute();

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
    this.applySink(e.audio);
    e.audio.play().catch(() => { /* autoplay blocked until next gesture */ });
    // The microphone is granted by now, so device names are known: route again.
    void this.autoRoute();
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
    if (this.hasLiveCall() && 'outputId' in p) void this.setOutput(p.outputId ?? '');
  }

  // ---------- audio routing ----------
  // Like a phone: a Bluetooth or wired headset is used as soon as it's there,
  // otherwise the output the user chose; the microphone follows the headset.

  private hasLiveCall() {
    return [...this.entries.values()].some((e) => e.view.state !== 'ended');
  }

  private autoOutput(): string {
    const pick = (k: OutputKind) => this.outputs.find((o) => o.kind === k)?.id;
    const saved = this.prefs.outputId && this.outputs.some((o) => o.id === this.prefs.outputId) ? this.prefs.outputId : undefined;
    return pick('bluetooth') ?? pick('headset') ?? saved ?? pick('earpiece') ?? '';
  }

  private async refreshDevices(changed = false) {
    let list: MediaDeviceInfo[];
    try { list = await navigator.mediaDevices.enumerateDevices(); } catch { return; }
    const before = new Set(this.outputs.map((o) => o.id));
    const knewNames = this.devices.some((d) => d.label);
    this.devices = list;
    this.outputs = toOutputs(list);
    if (this.hasLiveCall()) {
      const plugged = changed && knewNames ? this.outputs.find((o) => !before.has(o.id) && isPersonal(o)) : undefined;
      if (plugged) {
        this.manualOutput = false; // a headset was just connected: switch to it, like a phone
        await this.setOutput(plugged.id, false);
      } else if (!this.outputs.some((o) => o.id === this.outputId)) {
        this.manualOutput = false; // the device in use went away
        await this.setOutput(this.autoOutput(), false);
      } else {
        await this.followMic();
      }
    }
    this.emit();
  }

  private async autoRoute() {
    await this.refreshDevices();
    if (this.hasLiveCall() && !this.manualOutput) await this.setOutput(this.autoOutput(), false);
  }

  /** Play calls on this output ('' = default). The microphone follows headsets. */
  async setOutput(id: string, manual = true) {
    if (!this.outputs.some((o) => o.id === id)) id = '';
    if (manual) this.manualOutput = true;
    this.outputId = id;
    for (const e of this.entries.values()) this.applySink(e.audio);
    await this.followMic();
    this.emit();
  }

  private applySink(el: HTMLAudioElement) {
    if (!this.canSelectOutput) return;
    const media = el as HTMLAudioElement & { setSinkId: (id: string) => Promise<void>; sinkId?: string };
    if (media.sinkId !== this.outputId) media.setSinkId(this.outputId).catch(() => undefined);
  }

  /** Switch the call microphone to the headset's own mic, or back to the normal one. */
  private async followMic() {
    const inputs = this.devices.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'communications');
    if (!inputs.some((d) => d.label)) return; // no microphone permission yet
    const out = this.outputs.find((o) => o.id === this.outputId);
    const headsetMic = isPersonal(out) ? inputs.find((d) => d.groupId && d.groupId === out?.groupId) : undefined;
    const preferred = this.prefs.inputId && inputs.some((d) => d.deviceId === this.prefs.inputId) ? this.prefs.inputId : undefined;
    const want = headsetMic?.deviceId ?? preferred;
    const headsetGroups = new Set(this.outputs.filter(isPersonal).map((o) => o.groupId).filter(Boolean));

    const needsSwitch = (t: MediaStreamTrack) => {
      const cur = t.getSettings().deviceId;
      const info = inputs.find((d) => d.deviceId === cur);
      if (t.readyState === 'ended' || (cur && cur !== 'default' && !info)) return true; // unplugged
      if (want) return cur !== want;
      return !!info && headsetGroups.has(info.groupId); // leaving a headset: back to the normal mic
    };
    const stale = [...this.entries.values()]
      .filter((e) => e.view.state !== 'ended')
      .flatMap((e) => {
        const sdh = this.sdh(e.view.id);
        return (sdh?.peerConnection?.getSenders() ?? []).map((sender) => ({ sender, sdh }));
      })
      .filter(({ sender }) => sender.track?.kind === 'audio' && needsSwitch(sender.track));
    if (!stale.length) return;

    let fresh: MediaStreamTrack | undefined;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...(want ? { deviceId: { exact: want } } : {}), echoCancellation: true, noiseSuppression: true },
      });
      fresh = stream.getAudioTracks()[0];
    } catch {
      return; // keep the current mic
    }
    if (!fresh) return;
    for (const [i, { sender, sdh }] of stale.entries()) {
      const old = sender.track!;
      const next = i === 0 ? fresh : fresh.clone();
      next.enabled = old.enabled; // keeps mute and hold
      await sender.replaceTrack(next).catch(() => undefined);
      const local = sdh?.localMediaStream;
      if (local) { local.removeTrack(old); local.addTrack(next); }
      old.stop();
    }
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
