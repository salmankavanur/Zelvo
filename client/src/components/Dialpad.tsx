import { useRef } from 'react';
import { Icon } from './Icon';
import { playDtmfFeedback } from '../sip/tones';

export const KEYS: [string, string][] = [
  ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
  ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
  ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
  ['*', ''], ['0', '+'], ['#', ''],
];

/** 12-key pad. Long-press 0 types "+". */
export function Keypad({ onKey }: { onKey: (k: string) => void }) {
  const timer = useRef<number>();
  const longPressed = useRef(false);

  const down = (k: string) => {
    longPressed.current = false;
    if (k === '0') {
      timer.current = window.setTimeout(() => {
        longPressed.current = true;
        onKey('+');
      }, 550);
    }
  };
  const up = (k: string) => {
    clearTimeout(timer.current);
    if (!longPressed.current) {
      playDtmfFeedback(k);
      onKey(k);
    }
  };

  return (
    <div className="keypad">
      {KEYS.map(([k, sub]) => (
        <button
          key={k}
          className="key"
          onPointerDown={() => down(k)}
          onPointerUp={() => up(k)}
          onPointerLeave={() => clearTimeout(timer.current)}
          onContextMenu={(e) => e.preventDefault()}
          aria-label={k}
        >
          <span className="key-main">{k}</span>
          <span className="key-sub">{sub}</span>
        </button>
      ))}
    </div>
  );
}

export function Dialpad({
  value,
  onChange,
  onCall,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  onCall: (video: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className="dialpad">
      <input
        className="dial-input"
        value={value}
        inputMode="tel"
        placeholder="Enter a number"
        aria-label="Number to call"
        onChange={(e) => onChange(e.target.value.replace(/[^0-9+*#@.a-zA-Z_-]/g, ''))}
        onKeyDown={(e) => { if (e.key === 'Enter' && value) onCall(false); }}
      />
      <Keypad onKey={(k) => onChange(value + k)} />
      <div className="dial-actions">
        <button className="round ghost" onClick={() => onCall(true)} disabled={disabled || !value} aria-label="Video call">
          <Icon name="video" />
        </button>
        <button className="round call" onClick={() => onCall(false)} disabled={disabled || !value} aria-label="Call">
          <Icon name="phone" size={28} />
        </button>
        <button
          className="round ghost"
          onClick={() => onChange(value.slice(0, -1))}
          onDoubleClick={() => onChange('')}
          disabled={!value}
          aria-label="Delete"
        >
          <Icon name="back" />
        </button>
      </div>
    </div>
  );
}
