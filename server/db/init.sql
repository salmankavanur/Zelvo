-- Zelvo database schema
-- App tables + the Asterisk realtime tables (PJSIP sorcery, DIDs, CDR).

-- ===================== App =====================
CREATE SEQUENCE extension_seq START 10000;  -- 5-digit user numbers

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  extension     TEXT UNIQUE NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  disabled      BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE contacts (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  number     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX contacts_user_idx ON contacts(user_id);

CREATE TABLE push_tokens (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform   TEXT NOT NULL CHECK (platform IN ('fcm', 'apns', 'webpush')),
  token      TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX push_tokens_user_idx ON push_tokens(user_id);

-- Public phone numbers (from your ISP trunk) routed to app users.
CREATE TABLE dids (
  did         TEXT PRIMARY KEY,           -- exactly as the ISP sends it in the Request-URI
  extension   TEXT NOT NULL,              -- target user extension
  description TEXT
);

-- ===================== Asterisk PJSIP realtime =====================
-- Columns are option names; NULL columns are ignored by Asterisk.
CREATE TABLE ps_endpoints (
  id                       TEXT PRIMARY KEY,
  transport                TEXT,
  aors                     TEXT,
  auth                     TEXT,
  context                  TEXT,
  disallow                 TEXT,
  allow                    TEXT,
  direct_media             TEXT,
  callerid                 TEXT,
  webrtc                   TEXT,
  dtls_auto_generate_cert  TEXT,
  rtp_symmetric            TEXT,
  force_rport              TEXT,
  rewrite_contact          TEXT,
  max_audio_streams        INTEGER,
  max_video_streams        INTEGER,
  allow_transfer           TEXT,
  dtmf_mode                TEXT,
  -- Per-user carrier trunks (carrier-<ext>); also added by api/src/migrate.js
  outbound_auth            TEXT,
  from_user                TEXT,
  from_domain              TEXT,
  send_pai                 TEXT
);

CREATE TABLE ps_auths (
  id        TEXT PRIMARY KEY,
  auth_type TEXT,
  username  TEXT,
  password  TEXT,
  realm     TEXT
);

CREATE TABLE ps_aors (
  id                TEXT PRIMARY KEY,
  max_contacts      INTEGER,
  remove_existing   TEXT,
  qualify_frequency INTEGER,
  default_expiration INTEGER,
  maximum_expiration INTEGER,
  contact           TEXT  -- static contact, used by carrier-<ext> trunks
);

-- ===================== CDR (cdr_pgsql) =====================
CREATE TABLE cdr (
  calldate    TIMESTAMPTZ NOT NULL DEFAULT now(),
  clid        TEXT NOT NULL DEFAULT '',
  src         TEXT NOT NULL DEFAULT '',
  dst         TEXT NOT NULL DEFAULT '',
  dcontext    TEXT NOT NULL DEFAULT '',
  channel     TEXT NOT NULL DEFAULT '',
  dstchannel  TEXT NOT NULL DEFAULT '',
  lastapp     TEXT NOT NULL DEFAULT '',
  lastdata    TEXT NOT NULL DEFAULT '',
  duration    INTEGER NOT NULL DEFAULT 0,
  billsec     INTEGER NOT NULL DEFAULT 0,
  disposition TEXT NOT NULL DEFAULT '',
  amaflags    INTEGER NOT NULL DEFAULT 0,
  accountcode TEXT NOT NULL DEFAULT '',
  uniqueid    TEXT NOT NULL DEFAULT '',
  userfield   TEXT NOT NULL DEFAULT '',
  peeraccount TEXT NOT NULL DEFAULT '',
  linkedid    TEXT NOT NULL DEFAULT '',
  sequence    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX cdr_src_idx ON cdr(src);
CREATE INDEX cdr_dst_idx ON cdr(dst);
CREATE INDEX cdr_calldate_idx ON cdr(calldate);
