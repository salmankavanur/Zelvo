// Account + SIP provisioning logic. Each app user = one PJSIP endpoint/auth/aor
// in the Asterisk realtime tables, keyed by the user's extension number.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';

export const USER_CONTEXT = 'zelvo-users';

const randomSecret = (bytes = 18) => crypto.randomBytes(bytes).toString('base64url');
const cleanName = (s) => String(s).replace(/["<>\r\n\\]/g, '').trim().slice(0, 64);

export const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  displayName: u.display_name,
  extension: u.extension,
  role: u.role,
  disabled: u.disabled,
  createdAt: u.created_at,
});

/** Create the user and their SIP account in one transaction. */
export async function createUser(client, { email, password, displayName, role = 'user' }) {
  const name = cleanName(displayName);
  const hash = await bcrypt.hash(password, 12);
  const { rows: [{ ext }] } = await client.query(`SELECT nextval('extension_seq')::text AS ext`);
  const { rows: [user] } = await client.query(
    `INSERT INTO users (email, password_hash, display_name, extension, role)
     VALUES (lower($1), $2, $3, $4, $5) RETURNING *`,
    [email, hash, name, ext, role],
  );
  await client.query(
    `INSERT INTO ps_auths (id, auth_type, username, password) VALUES ($1, 'userpass', $1, $2)`,
    [ext, randomSecret()],
  );
  await client.query(
    `INSERT INTO ps_aors (id, max_contacts, remove_existing, qualify_frequency, default_expiration, maximum_expiration)
     VALUES ($1, 5, 'yes', 0, 300, 3600)`,
    [ext],
  );
  await syncEndpoint(client, user);
  return user;
}

/** Create/refresh (enabled) or remove (disabled) the PJSIP endpoint row. */
export async function syncEndpoint(client, user) {
  if (user.disabled) {
    await client.query('DELETE FROM ps_endpoints WHERE id = $1', [user.extension]);
    return;
  }
  const callerid = `"${cleanName(user.display_name)}" <${user.extension}>`;
  await client.query(
    `INSERT INTO ps_endpoints (id, aors, auth, context, disallow, allow, direct_media, callerid,
        webrtc, dtls_auto_generate_cert, rtp_symmetric, force_rport, rewrite_contact,
        max_audio_streams, max_video_streams, allow_transfer, dtmf_mode)
     VALUES ($1, $1, $1, $2, 'all', 'g722,ulaw,alaw,vp8,h264', 'no', $3,
        'yes', 'yes', 'yes', 'yes', 'yes', 1, 1, 'yes', 'rfc4733')
     ON CONFLICT (id) DO UPDATE SET callerid = EXCLUDED.callerid, context = EXCLUDED.context`,
    [user.extension, USER_CONTEXT, callerid],
  );
}

export async function rotateSipPassword(client, extension) {
  await client.query('UPDATE ps_auths SET password = $2 WHERE id = $1', [extension, randomSecret()]);
}

export async function deleteUser(client, user) {
  for (const t of ['ps_endpoints', 'ps_auths', 'ps_aors']) {
    await client.query(`DELETE FROM ${t} WHERE id = $1`, [user.extension]);
  }
  await client.query('DELETE FROM dids WHERE extension = $1', [user.extension]);
  await client.query('DELETE FROM users WHERE id = $1', [user.id]);
}

/** Time-limited TURN credentials (coturn "use-auth-secret" / TURN REST API). */
export function iceServers(extension, ttlSeconds = 24 * 3600) {
  const username = `${Math.floor(Date.now() / 1000) + ttlSeconds}:${extension}`;
  const credential = crypto.createHmac('sha1', config.turnSecret).update(username).digest('base64');
  const host = config.turnHost;
  return [
    { urls: [`stun:${host}:3478`] },
    { urls: [`turn:${host}:3478?transport=udp`, `turn:${host}:3478?transport=tcp`], username, credential },
  ];
}

export async function provisioning(client, user) {
  const { rows: [auth] } = await client.query('SELECT password FROM ps_auths WHERE id = $1', [user.extension]);
  return {
    appName: config.appName,
    user: publicUser(user),
    sip: {
      username: user.extension,
      password: auth?.password,
      domain: config.domain,
      wsServer: config.sipWsUrl || `wss://${config.domain}/ws`,
      displayName: user.display_name,
    },
    iceServers: iceServers(user.extension),
    push: { vapidPublicKey: config.push.vapidPublicKey || null },
  };
}
