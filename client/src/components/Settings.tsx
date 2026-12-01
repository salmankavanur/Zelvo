import { useEffect, useState } from 'react';
import { api, getSession, type CarrierAccount, type Provisioning } from '../api';
import { BRAND } from '../brand';
import { enablePush, pushSupported } from '../push';
import { engine, type EngineSnapshot } from '../sip/engine';

function useDevices() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = () => navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => undefined);
  useEffect(() => {
    void refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh);
  }, []);
  return { devices, refresh };
}

const REG_LABEL: Record<EngineSnapshot['reg'], string> = {
  idle: 'Offline', connecting: 'Connecting…', registered: 'Online — ready for calls', unregistered: 'Not registered', error: 'Error',
};

export function Settings({ prov, snap, onLogout, onCall, onProvChange }: {
  prov: Provisioning;
  snap: EngineSnapshot;
  onLogout: () => void;
  onCall: (n: string) => void;
  onProvChange: (p: Provisioning) => void;
}) {
  const { devices, refresh } = useDevices();
  const [prefs, setPrefs] = useState(engine.getPrefs());
  const [msg, setMsg] = useState('');
  const [name, setName] = useState(prov.user.displayName);
  const [pw, setPw] = useState({ current: '', next: '' });
  const [line, setLine] = useState({ username: prov.carrier?.username ?? '', password: '' });
  const carrier = prov.carrier;
  const labelled = devices.some((d) => d.label);
  const canPickOutput = 'setSinkId' in HTMLMediaElement.prototype;

  const update = (p: Partial<typeof prefs>) => {
    engine.setPrefs(p);
    setPrefs(engine.getPrefs());
  };
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 4000); };
  const run = async (fn: () => Promise<string | void>) => {
    try { const r = await fn(); if (r) flash(r); } catch (e) { flash((e as Error).message); }
  };

  const select = (kind: MediaDeviceKind, key: 'inputId' | 'outputId' | 'cameraId', label: string) => {
    const list = devices.filter((d) => d.kind === kind);
    if (!list.length) return null;
    return (
      <label className="field">
        <span>{label}</span>
        <select value={prefs[key] ?? ''} onChange={(e) => update({ [key]: e.target.value || undefined })}>
          <option value="">System default</option>
          {list.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `${label} ${i + 1}`}</option>)}
        </select>
      </label>
    );
  };

  return (
    <section className="list-page settings">
      {msg && <div className="toast inline" role="status">{msg}</div>}

      <div className="card">
        <h3>Account</h3>
        <dl className="kv">
          <dt>Name</dt><dd>{prov.user.displayName}</dd>
          <dt>Your number</dt><dd className="mono">{prov.user.extension}</dd>
          <dt>Email</dt><dd>{prov.user.email}</dd>
          <dt>Server</dt><dd className="mono">{getSession()?.server.replace(/^https?:\/\//, '')}</dd>
          <dt>Status</dt><dd><span className={`dot ${snap.reg}`} /> {REG_LABEL[snap.reg]}{snap.regError ? ` — ${snap.regError}` : ''}</dd>
        </dl>
        <div className="btn-row">
          <button className="btn" onClick={() => onCall('*43')} disabled={snap.reg !== 'registered'}>Echo test</button>
          <button className="btn" onClick={() => void engine.start(prov)}>Reconnect</button>
        </div>
      </div>

      {carrier?.available && (
        <div className="card">
          <h3>Phone line</h3>
          <p className="muted small">
            Calls to outside numbers go through your own SIP account at <span className="mono">{carrier.host}</span>.
          </p>
          <p className="line-status">
            <span className={`dot ${carrier.configured ? 'registered' : 'error'}`} />
            {carrier.configured ? <>Linked as <b className="mono">{carrier.username}</b></> : 'Not linked — outside calls won’t work yet'}
          </p>
          <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => {
            await api<CarrierAccount>('/me/carrier', { method: 'PUT', body: { username: line.username.trim(), password: line.password } });
            setLine({ ...line, password: '' });
            onProvChange(await api<Provisioning>('/me/provisioning'));
            return 'Phone line saved';
          }); }}>
            <label className="field"><span>SIP username</span>
              <input value={line.username} onChange={(e) => setLine({ ...line, username: e.target.value })}
                autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="text" pattern="[A-Za-z0-9._~+\-]+" maxLength={64} required />
            </label>
            <label className="field"><span>SIP password</span>
              <input type="password" value={line.password} onChange={(e) => setLine({ ...line, password: e.target.value })}
                autoComplete="new-password" maxLength={128} required placeholder={carrier.configured ? 'Enter to change' : ''} />
            </label>
            <button className="btn primary">{carrier.configured ? 'Update phone line' : 'Link phone line'}</button>
          </form>
          {carrier.configured && (
            <button className="link danger-link" onClick={() => void run(async () => {
              await api<CarrierAccount>('/me/carrier', { method: 'DELETE' });
              setLine({ username: '', password: '' });
              onProvChange(await api<Provisioning>('/me/provisioning'));
              return 'Phone line removed';
            })}>Remove phone line</button>
          )}
        </div>
      )}

      <div className="card">
        <h3>Audio &amp; video</h3>
        {!labelled && (
          <button className="btn" onClick={() => void run(async () => {
            const s = await navigator.mediaDevices.getUserMedia({ audio: true });
            s.getTracks().forEach((t) => t.stop());
            await refresh();
          })}>Allow microphone access</button>
        )}
        {select('audioinput', 'inputId', 'Microphone')}
        {canPickOutput && select('audiooutput', 'outputId', 'Speaker')}
        {select('videoinput', 'cameraId', 'Camera')}
      </div>

      {pushSupported(prov) && (
        <div className="card">
          <h3>Notifications</h3>
          <p className="muted">Get woken up for incoming calls when {BRAND.name} is in the background.</p>
          <button className="btn" onClick={() => void run(() => enablePush(prov))}>Enable call notifications</button>
        </div>
      )}

      <div className="card">
        <h3>Profile</h3>
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          await api('/me', { method: 'PATCH', body: { displayName: name } });
          onProvChange(await api<Provisioning>('/me/provisioning'));
          return 'Name updated';
        }); }}>
          <label className="field"><span>Display name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required /></label>
          <button className="btn" disabled={name === prov.user.displayName}>Save name</button>
        </form>
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          await api('/me/password', { body: pw });
          setPw({ current: '', next: '' });
          return 'Password changed';
        }); }}>
          <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required /></label>
          <label className="field"><span>New password</span><input type="password" autoComplete="new-password" minLength={8} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required /></label>
          <button className="btn">Change password</button>
        </form>
      </div>

      <button className="btn danger wide" onClick={onLogout}>Sign out</button>
      <p className="muted center small">{BRAND.name} {BRAND.version}</p>
    </section>
  );
}
