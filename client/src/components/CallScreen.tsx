import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { engine, type AudioOutput, type CallView, type OutputKind } from '../sip/engine';
import { unlockAudio } from '../sip/tones';
import { Keypad } from './Dialpad';
import { Icon } from './Icon';
import { BRAND } from '../brand';

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export const fmtDuration = (raw: number) => {
  // The ticking clock can lag the answer time by up to a second; never show negatives.
  const secs = Math.max(0, Math.floor(raw));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return `${h ? `${h}:` : ''}${h ? String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
};

function statusText(c: CallView, now: number) {
  switch (c.state) {
    case 'incoming': return c.video ? 'Incoming video call' : 'Incoming call';
    case 'dialing': return 'Calling…';
    case 'ringing': return 'Ringing…';
    case 'early': return 'Connecting…';
    case 'active': return c.held ? 'On hold' : fmtDuration(Math.floor((now - (c.answeredAt ?? now)) / 1000));
    case 'ended': return c.endReason ?? 'Call ended';
  }
}

function Avatar({ c }: { c: CallView }) {
  const label = (c.name || c.number).replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?';
  return <div className="avatar">{label}</div>;
}

function VideoPane({ call }: { call: CallView }) {
  const remote = useRef<HTMLVideoElement>(null);
  const local = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const { local: l, remote: r } = engine.getStreams(call.id);
    if (remote.current && r && remote.current.srcObject !== r) remote.current.srcObject = r;
    if (local.current && l && local.current.srcObject !== l) local.current.srcObject = l;
  }, [call.id, call.state]);
  return (
    <div className="video-pane">
      <video ref={remote} autoPlay playsInline muted className="video-remote" />
      <video ref={local} autoPlay playsInline muted className={`video-local ${call.cameraOff ? 'off' : ''}`} />
    </div>
  );
}

function Ctrl({ icon, label, on, onClick, disabled }: { icon: string; label: string; on?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button className={`ctrl ${on ? 'on' : ''}`} onClick={onClick} disabled={disabled} aria-pressed={on}>
      <span className="ctrl-icon"><Icon name={icon} /></span>
      <span className="ctrl-label">{label}</span>
    </button>
  );
}

const ROUTE_ICON: Record<OutputKind, string> = {
  bluetooth: 'bluetooth', headset: 'headphones', speaker: 'speaker', earpiece: 'phone', default: 'speaker', other: 'speaker',
};
const ROUTE_NAME: Record<OutputKind, string> = {
  bluetooth: 'Bluetooth', headset: 'Headset', speaker: 'Speaker', earpiece: 'Phone', default: 'Audio', other: 'Audio',
};
const isPersonal = (o: AudioOutput) => o.kind === 'bluetooth' || o.kind === 'headset';

/** What the call screen offers for audio output on this device/browser. */
function useAudioRoutes() {
  const audio = useSyncExternalStore(engine.subscribe, () => engine.getSnapshot().audio);
  const phoneLike = audio.outputs.some((o) => o.kind === 'earpiece');
  // On a phone the earpiece is the default, so a separate "Default" entry only confuses.
  const options = phoneLike ? audio.outputs.filter((o) => o.kind !== 'default') : audio.outputs;
  const current = options.find((o) => o.id === audio.current) ?? options[0];
  const speaker = options.find((o) => o.kind === 'speaker');
  const earpiece = options.find((o) => o.kind === 'earpiece');
  // Plain phone (no headset): the button simply toggles speaker <-> earpiece.
  const toggle = audio.canSelect && speaker && earpiece && !options.some(isPersonal) ? { speaker, earpiece } : undefined;
  const choosable = audio.canSelect && options.length > 1;
  return { options, current, toggle, choosable };
}

function RoutePanel({ onDone }: { onDone: () => void }) {
  const { options, current, choosable } = useAudioRoutes();
  if (!choosable) {
    return (
      <div className="panel">
        <p className="panel-note">
          This browser doesn't let web pages switch between speaker and earpiece. Use your phone's own audio
          controls, or the {BRAND.name} app, which can switch it.
        </p>
      </div>
    );
  }
  return (
    <div className="panel route-list" role="listbox" aria-label="Audio output">
      {options.map((o) => (
        <button
          key={o.id || 'default'}
          role="option"
          aria-selected={o.id === current?.id}
          className={`route ${o.id === current?.id ? 'on' : ''}`}
          onClick={() => { void engine.setOutput(o.id); onDone(); }}
        >
          <Icon name={ROUTE_ICON[o.kind]} />
          <span className="grow">{o.kind === 'default' ? 'Default' : o.label}</span>
          {o.id === current?.id && <Icon name="check" size={18} />}
        </button>
      ))}
    </div>
  );
}

function AudioCtrl({ open, onOpen, disabled }: { open: boolean; onOpen: () => void; disabled?: boolean }) {
  const { current, toggle, choosable } = useAudioRoutes();
  if (toggle) {
    const on = current?.id === toggle.speaker.id;
    return <Ctrl icon="speaker" label="Speaker" on={on} disabled={disabled} onClick={() => void engine.setOutput(on ? toggle.earpiece.id : toggle.speaker.id)} />;
  }
  if (choosable && current) {
    return <Ctrl icon={ROUTE_ICON[current.kind]} label={ROUTE_NAME[current.kind]} on={open} disabled={disabled} onClick={onOpen} />;
  }
  return <Ctrl icon="speaker" label="Speaker" on={open} disabled={disabled} onClick={onOpen} />;
}

function IncomingCard({ c, compact }: { c: CallView; compact?: boolean }) {
  const answer = (video?: boolean) => { unlockAudio(); void engine.answer(c.id, video); };
  return (
    <div className={compact ? 'waiting-card' : 'incoming'}>
      {!compact && <Avatar c={c} />}
      <div className="call-who">
        <div className="call-name">{c.name || c.number}</div>
        {c.name && <div className="call-number">{c.number}</div>}
        <div className="call-status">{compact ? 'Call waiting' : statusText(c, Date.now())}</div>
      </div>
      <div className="incoming-actions">
        <button className="round hang" onClick={() => engine.hangup(c.id)} aria-label="Decline"><Icon name="hangup" size={26} /></button>
        {c.video && (
          <button className="round call" onClick={() => answer(true)} aria-label="Answer with video"><Icon name="video" size={26} /></button>
        )}
        <button className="round call pulse" onClick={() => answer(false)} aria-label="Answer"><Icon name="phone" size={26} /></button>
      </div>
    </div>
  );
}

export function CallScreen({ calls }: { calls: CallView[] }) {
  const incoming = calls.filter((c) => c.state === 'incoming');
  const others = calls.filter((c) => c.state !== 'incoming');
  const primary =
    others.find((c) => c.state !== 'ended' && !c.held) ?? others.find((c) => c.state !== 'ended') ?? others[0];
  const now = useNow(!!primary);
  const [panel, setPanel] = useState<'none' | 'keypad' | 'transfer' | 'audio'>('none');
  const [digits, setDigits] = useState('');
  const [transferTo, setTransferTo] = useState('');

  useEffect(() => { setPanel('none'); setDigits(''); }, [primary?.id]);

  if (!primary) {
    return <div className="call-screen"><IncomingCard c={incoming[0]} /></div>;
  }

  const live = primary.state === 'active';
  const held = others.filter((c) => c.id !== primary.id && c.state !== 'ended');

  return (
    <div className="call-screen">
      {incoming.map((c) => <IncomingCard key={c.id} c={c} compact />)}

      {primary.video && live ? <VideoPane call={primary} /> : <Avatar c={primary} />}

      <div className="call-who">
        <div className="call-name">{primary.name || primary.number}</div>
        {primary.name && <div className="call-number">{primary.number}</div>}
        <div className="call-status" aria-live="polite">{statusText(primary, now)}</div>
      </div>

      {held.map((c) => (
        <div key={c.id} className="held-row">
          <span>On hold: {c.name || c.number}</span>
          <button className="pill" onClick={async () => { await engine.toggleHold(primary.id); await engine.toggleHold(c.id); }}>Swap</button>
        </div>
      ))}

      {panel === 'keypad' && (
        <div className="panel">
          <div className="dtmf-digits">{digits || ' '}</div>
          <Keypad onKey={(k) => { if (k === '+') return; setDigits((d) => d + k); engine.sendDtmf(primary.id, k); }} />
        </div>
      )}
      {panel === 'audio' && <RoutePanel onDone={() => setPanel('none')} />}
      {panel === 'transfer' && (
        <form className="panel transfer" onSubmit={(e) => { e.preventDefault(); if (transferTo) void engine.transfer(primary.id, transferTo); }}>
          <input value={transferTo} onChange={(e) => setTransferTo(e.target.value)} inputMode="tel" placeholder="Transfer to number" autoFocus />
          <button className="btn primary" disabled={!transferTo}>Transfer</button>
        </form>
      )}

      <div className="controls">
        <AudioCtrl open={panel === 'audio'} disabled={primary.state === 'ended'} onOpen={() => setPanel(panel === 'audio' ? 'none' : 'audio')} />
        <Ctrl icon={primary.muted ? 'micOff' : 'mic'} label={primary.muted ? 'Unmute' : 'Mute'} on={primary.muted} disabled={!live} onClick={() => engine.toggleMute(primary.id)} />
        <Ctrl icon="grid" label="Keypad" on={panel === 'keypad'} disabled={!live} onClick={() => setPanel(panel === 'keypad' ? 'none' : 'keypad')} />
        <Ctrl icon={primary.held ? 'play' : 'pause'} label={primary.held ? 'Resume' : 'Hold'} on={primary.held} disabled={!live} onClick={() => void engine.toggleHold(primary.id)} />
        <Ctrl icon="transfer" label="Transfer" on={panel === 'transfer'} disabled={!live} onClick={() => setPanel(panel === 'transfer' ? 'none' : 'transfer')} />
        {primary.video && (
          <Ctrl icon={primary.cameraOff ? 'videoOff' : 'video'} label="Camera" on={primary.cameraOff} disabled={!live} onClick={() => engine.toggleCamera(primary.id)} />
        )}
      </div>

      <button className="round hang big" onClick={() => engine.hangup(primary.id)} disabled={primary.state === 'ended'} aria-label="Hang up">
        <Icon name="hangup" size={30} />
      </button>
    </div>
  );
}
