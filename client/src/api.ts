import { BRAND } from './brand';

export interface User {
  id: number;
  email: string;
  displayName: string;
  extension: string;
  role: 'user' | 'admin';
  disabled: boolean;
  createdAt: string;
}

export interface Provisioning {
  appName: string;
  user: User;
  sip: { username: string; password: string; domain: string; wsServer: string; displayName: string };
  iceServers: RTCIceServer[];
  push: { vapidPublicKey: string | null };
  /** The user's own carrier (ISP) SIP account used for outside calls. */
  carrier?: CarrierAccount;
}

export interface CarrierAccount {
  available: boolean;
  configured: boolean;
  username: string | null;
  host: string | null;
}

export interface CallRecord {
  id: string;
  at: string;
  direction: 'in' | 'out';
  number: string;
  name: string | null;
  status: 'answered' | 'missed' | 'not-answered';
  seconds: number;
}

export interface Contact {
  id: number;
  name: string;
  number: string;
}

export interface Did {
  did: string;
  extension: string;
  description: string | null;
}

interface StoredSession {
  server: string;
  token: string;
}

const KEY = `${BRAND.storagePrefix}.session`;

function read(): StoredSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

let session: StoredSession | null = read();
let onUnauthorized: (() => void) | null = null;

export const getSession = () => session;
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

export function setSession(s: StoredSession | null) {
  session = s;
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: session lives in memory only */
  }
}

export function normalizeServer(input: string) {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s.replace(/\/+$/, '');
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown; server?: string; auth?: boolean } = {},
): Promise<T> {
  const server = opts.server ?? session?.server;
  if (!server) throw new ApiError(0, 'No server configured');
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.auth !== false && session?.token) headers.authorization = `Bearer ${session.token}`;
  let res: Response;
  try {
    res = await fetch(`${server}/api${path}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, `Cannot reach ${server}`);
  }
  let data: { error?: string; message?: string } | null = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (res.status === 401 && opts.auth !== false) onUnauthorized?.();
  if (!res.ok) throw new ApiError(res.status, data?.error || data?.message || `Request failed (${res.status})`);
  return data as T;
}
