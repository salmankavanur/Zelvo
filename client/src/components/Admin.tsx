import { useCallback, useEffect, useState } from 'react';
import { api, type Did, type User } from '../api';

interface Stats { users: number; disabled: number; dids: number; calls24h: number; seconds24h: number }

export function Admin() {
  const [users, setUsers] = useState<User[]>([]);
  const [dids, setDids] = useState<Did[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  const [nu, setNu] = useState({ email: '', password: '', displayName: '', role: 'user' as 'user' | 'admin' });
  const [nd, setNd] = useState({ did: '', extension: '', description: '' });

  const load = useCallback(async () => {
    try {
      const [u, d, s] = await Promise.all([api<User[]>('/admin/users'), api<Did[]>('/admin/dids'), api<Stats>('/admin/stats')]);
      setUsers(u); setDids(d); setStats(s);
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <section className="list-page">
      {error && <p className="error">{error}</p>}
      {stats && (
        <div className="stats">
          <div><b>{stats.users}</b><span>users</span></div>
          <div><b>{stats.calls24h}</b><span>calls / 24h</span></div>
          <div><b>{Math.round(stats.seconds24h / 60)}</b><span>minutes / 24h</span></div>
          <div><b>{stats.dids}</b><span>numbers</span></div>
        </div>
      )}

      <div className="card">
        <h3>Users</h3>
        <form className="form grid2" onSubmit={(e) => { e.preventDefault(); void act(async () => {
          await api('/admin/users', { body: nu });
          setNu({ email: '', password: '', displayName: '', role: 'user' });
        }); }}>
          <input placeholder="Name" value={nu.displayName} onChange={(e) => setNu({ ...nu, displayName: e.target.value })} required />
          <input placeholder="Email" type="email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} required />
          <input placeholder="Password (8+)" type="password" minLength={8} value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} required />
          <select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value as 'user' | 'admin' })}>
            <option value="user">User</option><option value="admin">Admin</option>
          </select>
          <button className="btn primary span2">Create user</button>
        </form>
        <ul className="rows">
          {users.map((u) => (
            <li key={u.id} className={`row ${u.disabled ? 'dim' : ''}`}>
              <div className="row-main">
                <div className="row-title">{u.displayName} {u.role === 'admin' && <span className="tag">admin</span>}</div>
                <div className="row-sub"><span className="mono">{u.extension}</span> · {u.email}</div>
              </div>
              <button className="pill" onClick={() => void act(() => api(`/admin/users/${u.id}`, { method: 'PATCH', body: { disabled: !u.disabled } }))}>
                {u.disabled ? 'Enable' : 'Disable'}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="card">
        <h3>Phone numbers (DIDs)</h3>
        <p className="muted small">Route inbound numbers from your ISP trunk to a user.</p>
        <form className="form grid2" onSubmit={(e) => { e.preventDefault(); void act(async () => {
          await api(`/admin/dids/${encodeURIComponent(nd.did)}`, { method: 'PUT', body: { extension: nd.extension, description: nd.description || undefined } });
          setNd({ did: '', extension: '', description: '' });
        }); }}>
          <input placeholder="Number e.g. +97150…" value={nd.did} onChange={(e) => setNd({ ...nd, did: e.target.value.trim() })} pattern="\+?[0-9]{3,20}" required />
          <select value={nd.extension} onChange={(e) => setNd({ ...nd, extension: e.target.value })} required>
            <option value="">Route to…</option>
            {users.map((u) => <option key={u.id} value={u.extension}>{u.displayName} ({u.extension})</option>)}
          </select>
          <input className="span2" placeholder="Description (optional)" value={nd.description} onChange={(e) => setNd({ ...nd, description: e.target.value })} />
          <button className="btn primary span2">Save number</button>
        </form>
        <ul className="rows">
          {dids.map((d) => (
            <li key={d.did} className="row">
              <div className="row-main">
                <div className="row-title mono">{d.did}</div>
                <div className="row-sub">→ {users.find((u) => u.extension === d.extension)?.displayName ?? d.extension}{d.description ? ` · ${d.description}` : ''}</div>
              </div>
              <button className="pill danger" onClick={() => void act(() => api(`/admin/dids/${encodeURIComponent(d.did)}`, { method: 'DELETE' }))}>Remove</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
