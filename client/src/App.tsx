import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, getSession, setSession, setUnauthorizedHandler, type Contact, type Provisioning } from './api';
import { BRAND } from './brand';
import { CallScreen } from './components/CallScreen';
import { Admin } from './components/Admin';
import { Dialpad } from './components/Dialpad';
import { Icon } from './components/Icon';
import { Contacts, History } from './components/Lists';
import { Login } from './components/Login';
import { Settings } from './components/Settings';
import { engine } from './sip/engine';
import { unlockAudio } from './sip/tones';

type Tab = 'dial' | 'history' | 'contacts' | 'settings' | 'admin';

export default function App() {
  const [authed, setAuthed] = useState(() => !!getSession());
  const [prov, setProv] = useState<Provisioning | null>(null);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<Tab>('dial');
  const [number, setNumber] = useState('');
  const [toast, setToast] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [historyKey, setHistoryKey] = useState(0);
  const [retry, setRetry] = useState(0);
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const callCount = useRef(0);

  const logout = useCallback(async () => {
    await engine.stop();
    setSession(null);
    setProv(null);
    setAuthed(false);
    setTab('dial');
  }, []);
  useEffect(() => setUnauthorizedHandler(() => void logout()), [logout]);

  const loadContacts = useCallback(() => {
    api<Contact[]>('/me/contacts').then(setContacts).catch(() => undefined);
  }, []);

  // Provision + register after sign-in.
  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    setLoadError('');
    api<Provisioning>('/me/provisioning')
      .then((p) => {
        if (cancelled) return;
        setProv(p);
        void engine.start(p);
        loadContacts();
      })
      .catch((e: Error) => !cancelled && setLoadError(e.message));
    return () => { cancelled = true; };
  }, [authed, loadContacts, retry]);

  // Refresh TURN credentials (24h TTL) every 12h while idle.
  useEffect(() => {
    if (!prov) return;
    const t = setInterval(() => {
      if (engine.getSnapshot().calls.length) return;
      api<Provisioning>('/me/provisioning').then((p) => { setProv(p); void engine.start(p); }).catch(() => undefined);
    }, 12 * 3600 * 1000);
    return () => clearInterval(t);
  }, [prov]);

  // System notification for incoming calls while the app is hidden.
  useEffect(() => {
    engine.onIncoming = (c) => {
      if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
      try {
        const n = new Notification(`Incoming ${BRAND.name} call`, { body: c.name || c.number, tag: 'call', requireInteraction: true });
        n.onclick = () => { window.focus(); n.close(); };
      } catch { /* mobile browsers need the service worker path */ }
    };
  }, []);

  // Refresh history when a call finishes.
  useEffect(() => {
    if (snap.calls.length < callCount.current) setHistoryKey((k) => k + 1);
    callCount.current = snap.calls.length;
  }, [snap.calls.length]);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3500); };

  const call = async (target: string, video = false) => {
    unlockAudio();
    try {
      await engine.call(target, video);
      setNumber('');
    } catch (e) {
      flash((e as Error).message);
    }
  };

  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  if (!prov) {
    return (
      <main className="login">
        <h1>{BRAND.name}</h1>
        {loadError ? (
          <>
            <p className="error">{loadError}</p>
            <div className="btn-row">
              <button className="btn" onClick={() => setRetry((r) => r + 1)}>Retry</button>
              <button className="btn danger" onClick={() => void logout()}>Sign out</button>
            </div>
          </>
        ) : <p className="muted">Connecting…</p>}
      </main>
    );
  }

  const tabs: { id: Tab; icon: string; label: string }[] = [
    { id: 'dial', icon: 'dialpad', label: 'Keypad' },
    { id: 'history', icon: 'clock', label: 'Recents' },
    { id: 'contacts', icon: 'users', label: 'Contacts' },
    { id: 'settings', icon: 'settings', label: 'Settings' },
    ...(prov.user.role === 'admin' ? [{ id: 'admin' as Tab, icon: 'shield', label: 'Admin' }] : []),
  ];

  return (
    <div className="app" onPointerDown={unlockAudio}>
      <header className="topbar">
        <span className="title">{tabs.find((t) => t.id === tab)?.label === 'Keypad' ? BRAND.name : tabs.find((t) => t.id === tab)?.label}</span>
        <span className="status" title={snap.regError || ''}>
          <span className={`dot ${snap.reg}`} />
          <span className="mono">{prov.user.extension}</span>
        </span>
      </header>

      {snap.reg === 'error' && snap.regError && <div className="banner">{snap.regError}</div>}

      <main className="content">
        {tab === 'dial' && <Dialpad value={number} onChange={setNumber} onCall={(v) => void call(number, v)} disabled={snap.reg !== 'registered'} />}
        {tab === 'history' && <History onCall={(n) => void call(n)} refreshKey={historyKey} contacts={contacts} />}
        {tab === 'contacts' && <Contacts contacts={contacts} reload={loadContacts} onCall={(n) => void call(n)} />}
        {tab === 'settings' && <Settings prov={prov} snap={snap} onLogout={() => void logout()} onCall={(n) => void call(n)} onProvChange={setProv} />}
        {tab === 'admin' && <Admin />}
      </main>

      <nav className="tabbar" aria-label="Main">
        {tabs.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
            <Icon name={t.icon} size={22} />
            <span>{t.label}</span>
          </button>
        ))}
      </nav>

      {snap.calls.length > 0 && <CallScreen calls={snap.calls} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
