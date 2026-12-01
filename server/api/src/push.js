// Incoming-call push to wake mobile/web apps: FCM (Android), APNs (iOS), Web Push.
import http2 from 'node:http2';
import { readFileSync } from 'node:fs';
import webpush from 'web-push';
import { SignJWT, importPKCS8 } from 'jose';
import { config } from './config.js';
import { pool } from './db.js';

const { push } = config;
if (push.vapidPublicKey && push.vapidPrivateKey) {
  webpush.setVapidDetails(`https://${config.domain}`, push.vapidPublicKey, push.vapidPrivateKey);
}

// ---------- FCM HTTP v1 ----------
let fcmToken = { value: null, exp: 0 };
async function fcmAccessToken() {
  if (fcmToken.value && Date.now() < fcmToken.exp) return fcmToken.value;
  const sa = push.fcmServiceAccount;
  const key = await importPKCS8(sa.private_key, 'RS256');
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(sa.client_email)
    .setAudience('https://oauth2.googleapis.com/token')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!res.ok) throw new Error(`FCM auth failed: ${res.status}`);
  const json = await res.json();
  fcmToken = { value: json.access_token, exp: Date.now() + (json.expires_in - 120) * 1000 };
  return fcmToken.value;
}

async function sendFcm(token, msg) {
  const sa = push.fcmServiceAccount;
  if (!sa) return 'skipped';
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await fcmAccessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        data: { type: 'call', from: msg.from },
        notification: { title: msg.title, body: msg.body },
        android: { priority: 'high', ttl: '30s', notification: { channel_id: 'calls', tag: 'call' } },
      },
    }),
  });
  if (res.status === 404 || res.status === 400) return 'invalid';
  return res.ok ? 'ok' : 'error';
}

// ---------- APNs (token auth over HTTP/2) ----------
let apnsJwt = { value: null, exp: 0 };
async function apnsToken() {
  if (apnsJwt.value && Date.now() < apnsJwt.exp) return apnsJwt.value;
  const key = await importPKCS8(readFileSync(push.apns.keyFile, 'utf8'), 'ES256');
  const value = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: push.apns.keyId })
    .setIssuer(push.apns.teamId)
    .setIssuedAt()
    .sign(key);
  apnsJwt = { value, exp: Date.now() + 40 * 60 * 1000 };
  return value;
}

async function sendApns(token, msg) {
  if (!push.apns.keyFile) return 'skipped';
  const host = push.apns.production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
  const auth = await apnsToken();
  return new Promise((resolve) => {
    const session = http2.connect(host);
    session.on('error', () => resolve('error'));
    const req = session.request({
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      authorization: `bearer ${auth}`,
      'apns-topic': push.apns.bundleId,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + 30),
    });
    let status = 0;
    req.on('response', (h) => { status = h[':status']; });
    req.on('end', () => {
      session.close();
      resolve(status === 200 ? 'ok' : status === 410 || status === 400 ? 'invalid' : 'error');
    });
    req.on('error', () => { session.close(); resolve('error'); });
    req.resume();
    req.end(JSON.stringify({
      aps: { alert: { title: msg.title, body: msg.body }, sound: 'default', 'interruption-level': 'time-sensitive' },
      type: 'call',
      from: msg.from,
    }));
  });
}

// ---------- Web Push ----------
async function sendWebPush(token, msg) {
  if (!push.vapidPrivateKey) return 'skipped';
  try {
    await webpush.sendNotification(JSON.parse(token), JSON.stringify({ type: 'call', ...msg }), {
      TTL: 30,
      urgency: 'high',
    });
    return 'ok';
  } catch (err) {
    return err.statusCode === 404 || err.statusCode === 410 ? 'invalid' : 'error';
  }
}

const senders = { fcm: sendFcm, apns: sendApns, webpush: sendWebPush };

/** Push "incoming call" to every device of the target extension. */
export async function pushIncomingCall(extension, from, log) {
  const { rows } = await pool.query(
    `SELECT p.id, p.platform, p.token FROM push_tokens p JOIN users u ON u.id = p.user_id
     WHERE u.extension = $1 AND NOT u.disabled`,
    [extension],
  );
  const msg = {
    title: `Incoming ${config.appName} call`,
    body: from ? `From ${from}` : 'Tap to answer',
    from: from || '',
  };
  const results = await Promise.all(rows.map(async (row) => {
    let result;
    try {
      result = await senders[row.platform](row.token, msg);
    } catch (err) {
      log?.warn({ err }, 'push failed');
      result = 'error';
    }
    if (result === 'invalid') await pool.query('DELETE FROM push_tokens WHERE id = $1', [row.id]);
    return result;
  }));
  return { devices: rows.length, delivered: results.filter((r) => r === 'ok').length };
}
