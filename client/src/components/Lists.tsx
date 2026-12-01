import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type CallRecord, type Contact } from '../api';
import { fmtDuration } from './CallScreen';
import { Icon } from './Icon';

function when(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export function History({ onCall, refreshKey, contacts }: { onCall: (n: string) => void; refreshKey: number; contacts: Contact[] }) {
  const [rows, setRows] = useState<CallRecord[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'missed'>('all');
  const names = useMemo(() => new Map(contacts.map((c) => [c.number, c.name])), [contacts]);

  useEffect(() => {
    api<CallRecord[]>('/me/calls').then(setRows).catch((e: Error) => setError(e.message));
  }, [refreshKey]);

  const shown = (rows ?? []).filter((r) => filter === 'all' || r.status === 'missed');

  return (
    <section className="list-page">
      <div className="segmented" role="tablist">
        <button role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'sel' : ''} onClick={() => setFilter('all')}>All</button>
        <button role="tab" aria-selected={filter === 'missed'} className={filter === 'missed' ? 'sel' : ''} onClick={() => setFilter('missed')}>Missed</button>
      </div>
      {error && <p className="error">{error}</p>}
      {rows === null && !error && <p className="muted center">Loading…</p>}
      {rows !== null && shown.length === 0 && <p className="muted center">No calls yet.</p>}
      <ul className="rows">
        {shown.map((r) => (
          <li key={r.id} className="row">
            <span className={`dir ${r.status}`} title={r.status}><Icon name={r.direction === 'in' ? 'in' : 'out'} size={18} /></span>
            <div className="row-main">
              <div className={`row-title ${r.status === 'missed' ? 'missed' : ''}`}>{names.get(r.number) || r.name || r.number}</div>
              <div className="row-sub">{r.status === 'answered' ? fmtDuration(r.seconds) : r.status === 'missed' ? 'Missed' : 'No answer'} · {when(r.at)}</div>
            </div>
            <button className="icon-btn" onClick={() => onCall(r.number)} aria-label={`Call ${r.number}`}><Icon name="phone" size={20} /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Contacts({ contacts, reload, onCall }: { contacts: Contact[]; reload: () => void; onCall: (n: string) => void }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  const [error, setError] = useState('');
  const [directory, setDirectory] = useState<{ name: string; number: string }[]>([]);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setDirectory([]); return; }
    const t = setTimeout(() => {
      api<{ name: string; number: string }[]>(`/directory?q=${encodeURIComponent(q.trim())}`).then(setDirectory).catch(() => setDirectory([]));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const save = useCallback(async (n: string, num: string) => {
    setError('');
    try {
      await api('/me/contacts', { body: { name: n, number: num.replace(/[\s()-]/g, '') } });
      setAdding(false); setName(''); setNumber('');
      reload();
    } catch (e) { setError((e as Error).message); }
  }, [reload]);

  const remove = async (id: number) => {
    await api(`/me/contacts/${id}`, { method: 'DELETE' }).catch(() => undefined);
    setConfirmId(null);
    reload();
  };

  const needle = q.trim().toLowerCase();
  const shown = contacts.filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.number.includes(needle));
  const known = new Set(contacts.map((c) => c.number));

  return (
    <section className="list-page">
      <div className="search">
        <Icon name="search" size={18} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search contacts & directory" aria-label="Search" />
        <button className="icon-btn" onClick={() => setAdding(!adding)} aria-label="Add contact"><Icon name={adding ? 'x' : 'plus'} size={20} /></button>
      </div>

      {adding && (
        <form className="card form" onSubmit={(e) => { e.preventDefault(); void save(name, number); }}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" required maxLength={80} />
          <input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Number (extension or +countrycode…)" inputMode="tel" required />
          {error && <p className="error">{error}</p>}
          <button className="btn primary">Save contact</button>
        </form>
      )}

      {shown.length === 0 && !adding && directory.length === 0 && <p className="muted center">{q ? 'No matches.' : 'No contacts yet. Tap + to add one.'}</p>}
      <ul className="rows">
        {shown.map((c) => (
          <li key={c.id} className="row">
            <div className="avatar sm">{c.name.slice(0, 2).toUpperCase()}</div>
            <div className="row-main">
              <div className="row-title">{c.name}</div>
              <div className="row-sub">{c.number}</div>
            </div>
            {confirmId === c.id ? (
              <button className="pill danger" onClick={() => void remove(c.id)}>Delete?</button>
            ) : (
              <button className="icon-btn subtle" onClick={() => setConfirmId(c.id)} aria-label={`Delete ${c.name}`}><Icon name="x" size={18} /></button>
            )}
            <button className="icon-btn" onClick={() => onCall(c.number)} aria-label={`Call ${c.name}`}><Icon name="phone" size={20} /></button>
          </li>
        ))}
      </ul>

      {directory.length > 0 && (
        <>
          <h3 className="section-title">Directory</h3>
          <ul className="rows">
            {directory.map((d) => (
              <li key={d.number} className="row">
                <div className="avatar sm">{d.name.slice(0, 2).toUpperCase()}</div>
                <div className="row-main">
                  <div className="row-title">{d.name}</div>
                  <div className="row-sub">{d.number}</div>
                </div>
                {!known.has(d.number) && <button className="pill" onClick={() => void save(d.name, d.number)}>Save</button>}
                <button className="icon-btn" onClick={() => onCall(d.number)} aria-label={`Call ${d.name}`}><Icon name="phone" size={20} /></button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
