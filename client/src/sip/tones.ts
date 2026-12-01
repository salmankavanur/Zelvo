// Ringtone / ringback / DTMF feedback generated with WebAudio (no audio assets needed).
type ToneKind = 'ring' | 'ringback' | 'waiting';

const PATTERNS: Record<ToneKind, { freqs: number[]; on: number; off: number; volume: number }> = {
  ring: { freqs: [523.25, 659.25], on: 1200, off: 1800, volume: 0.15 },
  ringback: { freqs: [440, 480], on: 2000, off: 4000, volume: 0.07 },
  waiting: { freqs: [440], on: 300, off: 5000, volume: 0.07 },
};

const DTMF: Record<string, [number, number]> = {
  '1': [697, 1209], '2': [697, 1336], '3': [697, 1477],
  '4': [770, 1209], '5': [770, 1336], '6': [770, 1477],
  '7': [852, 1209], '8': [852, 1336], '9': [852, 1477],
  '*': [941, 1209], '0': [941, 1336], '#': [941, 1477],
};

let ctx: AudioContext | null = null;
let stopCurrent: (() => void) | null = null;
let current: ToneKind | null = null;

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Call from a user gesture so later tones are allowed to play. */
export function unlockAudio() {
  audio();
}

export function playTone(kind: ToneKind) {
  if (current === kind) return;
  stopTone();
  const ac = audio();
  if (!ac) return;
  const p = PATTERNS[kind];
  const gain = ac.createGain();
  gain.gain.value = 0;
  gain.connect(ac.destination);
  const oscs = p.freqs.map((f) => {
    const o = ac.createOscillator();
    o.frequency.value = f;
    o.connect(gain);
    o.start();
    return o;
  });
  const burst = () => {
    const t = ac.currentTime;
    gain.gain.setValueAtTime(p.volume, t);
    gain.gain.setValueAtTime(0, t + p.on / 1000);
  };
  burst();
  const timer = window.setInterval(burst, p.on + p.off);
  current = kind;
  stopCurrent = () => {
    clearInterval(timer);
    oscs.forEach((o) => { try { o.stop(); } catch { /* already stopped */ } });
    gain.disconnect();
  };
}

export function stopTone() {
  stopCurrent?.();
  stopCurrent = null;
  current = null;
}

export function playDtmfFeedback(key: string) {
  const pair = DTMF[key];
  const ac = audio();
  if (!pair || !ac) return;
  const gain = ac.createGain();
  gain.gain.value = 0.06;
  gain.connect(ac.destination);
  const t = ac.currentTime;
  for (const f of pair) {
    const o = ac.createOscillator();
    o.frequency.value = f;
    o.connect(gain);
    o.start(t);
    o.stop(t + 0.12);
  }
  setTimeout(() => gain.disconnect(), 200);
}
