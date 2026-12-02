import { readFileSync } from 'node:fs';

function required(name) {
  const v = process.env[name];
  if (!v || v === 'change-me') throw new Error(`Environment variable ${name} is required`);
  return v;
}
const opt = (name, def = '') => process.env[name] || def;

function readJsonFile(path) {
  if (!path) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const config = {
  appName: opt('APP_NAME', 'Zelvo'),
  port: Number(opt('PORT', '3000')),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: opt('JWT_EXPIRES_IN', '30d'),
  domain: required('DOMAIN'),
  turnSecret: required('TURN_SECRET'),
  turnHost: opt('TURN_HOST', process.env.DOMAIN),
  // Override only for local testing (e.g. ws://localhost:8080/ws); default wss://DOMAIN/ws
  sipWsUrl: opt('SIP_WS_URL'),
  internalKey: required('INTERNAL_API_KEY'),
  allowSignup: opt('ALLOW_SIGNUP') === 'true',
  // Carrier whose per-user SIP accounts Zelvo dials out through (e.g. the ISP).
  // Empty = users cannot link a carrier account.
  carrier: {
    host: opt('CARRIER_HOST'),
    port: Number(opt('CARRIER_PORT', '5060')),
  },
  // Apps may sign in with the carrier login itself (POST /api/auth/carrier);
  // the first sign-in creates the Zelvo account.
  carrierLogin: opt('CARRIER_LOGIN', 'true') !== 'false',
  push: {
    vapidPublicKey: opt('VAPID_PUBLIC_KEY'),
    vapidPrivateKey: opt('VAPID_PRIVATE_KEY'),
    fcmServiceAccount: readJsonFile(opt('FCM_SERVICE_ACCOUNT_FILE')),
    apns: {
      keyFile: opt('APNS_KEY_FILE'),
      keyId: opt('APNS_KEY_ID'),
      teamId: opt('APNS_TEAM_ID'),
      bundleId: opt('APNS_BUNDLE_ID'),
      production: opt('APNS_PRODUCTION') === 'true',
    },
  },
};
