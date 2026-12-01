import { useEffect, useState } from 'react';
import { api, normalizeServer, setSession, type User } from '../api';
import { BRAND } from '../brand';
import { isWebHosted } from '../platform';

const SERVER_KEY = `${BRAND.storagePrefix}.lastServer`;

export function Login({ onDone }: { onDone: () => void }) {
  const [server, setServer] = useState(() => {
    if (isWebHosted) return location.origin;
    try { return localStorage.getItem(SERVER_KEY) || ''; } catch { return ''; }
  });
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [allowSignup, setAllowSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!server) return;
    const t = setTimeout(() => {
      api<{ allowSignup: boolean }>('/auth/config', { server: normalizeServer(server), auth: false })
        .then((c) => setAllowSignup(c.allowSignup))
        .catch(() => setAllowSignup(false));
    }, 400);
    return () => clearTimeout(t);
  }, [server]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const base = normalizeServer(server);
    try {
      const body = mode === 'register' ? { email, password, displayName: name } : { email, password };
      const res = await api<{ token: string; user: User }>(`/auth/${mode}`, { server: base, body, auth: false });
      try { localStorage.setItem(SERVER_KEY, base); } catch { /* ignore */ }
      setSession({ server: base, token: res.token });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <div className="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 48 48" width="64" height="64"><rect width="48" height="48" rx="14" fill="var(--accent)" /><path d="M14 15h20L14 33h20" stroke="#fff" strokeWidth="4.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </div>
      <h1>{BRAND.name}</h1>
      <p className="muted">{BRAND.tagline}</p>

      <form className="card form" onSubmit={submit}>
        {!isWebHosted && (
          <label className="field">
            <span>Server</span>
            <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="voip.yourcompany.com" autoCapitalize="none" autoCorrect="off" required />
          </label>
        )}
        {mode === 'register' && (
          <label className="field"><span>Your name</span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={64} /></label>
        )}
        <label className="field"><span>Email</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoCapitalize="none" required /></label>
        <label className="field">
          <span>Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={8} required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
        {allowSignup && (
          <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}
          </button>
        )}
      </form>
    </main>
  );
}
