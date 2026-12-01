# Zelvo — self-hosted VoIP calling platform

Zelvo is an independent, clean-room alternative to Linphone for ISP / VoIP calling:
one softphone codebase for **Web (PWA), Android, iOS and Windows**, plus a **self-hosted server stack**
(SIP registrar, WebRTC gateway, PSTN trunk, TURN relay, push, accounts, admin).

> "Zelvo" is a working name. Rename everything with `node scripts/rename-brand.mjs YourName`.

## Why not fork Linphone?

`linphone-sdk` and its apps are **GPLv3** (or a paid Belledonne commercial license). A rebranded fork
would force you to publish your entire app under GPLv3. Zelvo instead re-implements the same
architecture on permissively licensed parts, so the client can stay proprietary:

| Layer | Linphone | Zelvo | License |
|---|---|---|---|
| SIP stack | belle-sip | [SIP.js](https://sipjs.com) | MIT |
| Media / codecs / ICE / SRTP | mediastreamer2, oRTP, bzrtp | Browser/OS **WebRTC** (Opus/G.722, ICE, DTLS-SRTP) | BSD |
| Core call logic | liblinphone | `client/src/sip/engine.ts` | yours |
| Apps | linphone-android / iphone / desktop (Qt) | React UI wrapped by Capacitor (mobile) & Electron (Windows) | MIT/yours |
| SIP proxy / push gateway | Flexisip | Asterisk (PJSIP over WSS) + Zelvo API push service | GPLv2 server-side* |
| Account manager | FlexiAPI | Zelvo API (Fastify + PostgreSQL) | yours |
| NAT relay | coturn | coturn | BSD |

\* Asterisk runs only on your own server and is never shipped to users, so its GPL terms don't
reach your apps. You can replace it with Kamailio + rtpengine later without touching the clients.

## Architecture

```
 Android / iOS (Capacitor)  ─┐
 Windows (Electron)          ├─ HTTPS /api ──► Caddy (auto TLS) ──► Zelvo API ──► PostgreSQL
 Browser PWA                ─┘─ WSS  /ws  ──►       │             └──► Asterisk ◄─ realtime ─┘
            ▲  SRTP media (ICE)                      │                  │   ▲
            └───────── coturn (TURN/STUN) ◄──────────┘                  │   │ SIP/RTP (UDP 5060)
                                                       FCM / APNs / WebPush ◄─ "wake up" push
                                                                         ▼
                                                              Your ISP / carrier SIP trunk ─► PSTN
```

- **Accounts → SIP**: when a user is created, the API writes their PJSIP endpoint/auth/AOR straight
  into the Asterisk realtime tables. Each user gets a 5-digit number (10000, 10001, …).
- **Provisioning**: after login the app calls `GET /api/me/provisioning`. It returns the SIP credentials,
  the WSS URL, short-lived TURN credentials and the push keys. Users never type SIP settings.
- **Incoming call to a sleeping phone**: if the callee has no live registration, the dialplan asks the
  API to send a push. It then waits up to 20 s for the app to register and rings it.
- **PSTN**: `+…` numbers and numbers of 7+ digits go out through the ISP trunk. Inbound DIDs are routed
  to users from the admin panel, and outbound calls present the user's own DID when they have one.

## Features (v1)

- Audio and video calls (WebRTC, DTLS-SRTP encrypted media), echo test (`*43`)
- Mute, hold/resume, DTMF keypad (RFC 4733 with SIP INFO fallback), blind transfer, call waiting with swap
- Auto-reconnect with backoff, network-change and wake handling; registration status indicator
- Call history (from server CDRs) with a missed-calls filter, contacts, server-wide directory search
- Device selection (microphone, speaker, camera), generated ringtone/ringback/DTMF tones
- Push wake-up: FCM (Android), APNs (iOS), Web Push (PWA); Windows app keeps running in the tray
- Accounts: sign-in, optional self sign-up, profile and password change
- Admin panel: create, disable and promote users; DID→user routing; 24 h usage stats

## Repository layout

```
server/            Docker stack (deploy on a Linux VPS)
  docker-compose.yml   db · api · asterisk · coturn · caddy
  .env.example         all configuration
  asterisk/            Dockerfile + PJSIP/dialplan templates
  api/                 Node.js REST API (accounts, provisioning, push, admin)
  db/init.sql          schema (app + Asterisk realtime + CDR)
  caddy/Caddyfile      TLS, /api, /ws, static web app
client/            Shared softphone (React + TypeScript + SIP.js), PWA + Capacitor
desktop/           Electron wrapper for Windows
scripts/           rename-brand.mjs
docs/MOBILE.md     Android / iOS build & push setup
```

## Deploy the server

Requirements: an Ubuntu/Debian VPS with a public IPv4, Docker + Compose plugin, and a DNS A record
(e.g. `voip.example.com`) pointing at it.

```bash
git clone <your repo> zelvo && cd zelvo/server
cp .env.example .env
for k in POSTGRES_PASSWORD JWT_SECRET TURN_SECRET INTERNAL_API_KEY; do
  sed -i "s/^$k=.*/$k=$(openssl rand -hex 32)/" .env
done
nano .env            # set DOMAIN, PUBLIC_IP (+ LOCAL_IP on AWS/GCP), trunk details

sh build-web.sh      # builds the PWA into client/dist
docker compose up -d --build
docker compose exec api node scripts/create-admin.js you@example.com 'StrongPassword!' 'Your Name'
```

Open `https://voip.example.com` and sign in. The Admin tab appears for admins.

**Firewall: open these ports**

| Port | Proto | Purpose |
|---|---|---|
| 80, 443 | TCP | HTTPS, WSS signalling, Let's Encrypt |
| 3478 | UDP+TCP | STUN/TURN |
| 49160–49999 | UDP | TURN relay |
| 10000–20000 | UDP | Asterisk RTP |
| 5060 | UDP | ISP trunk only — restrict to your ISP's IPs |

**ISP trunk**: fill in `TRUNK_HOST/USER/PASS`. Set `TRUNK_REGISTER=no` for IP-authenticated trunks.
Then add your DIDs in Admin → Phone numbers. If your carrier needs a specific number format
(no `+`, a `00` prefix, a tech prefix…), adjust the `[outbound]` context in
`server/asterisk/conf/extensions.conf`.

**Push (optional but needed for mobile background calls)**: see `docs/MOBILE.md`. For Web Push,
run `npx web-push generate-vapid-keys` and put the keys in `.env`.

Useful commands:

```bash
docker compose logs -f asterisk api
docker compose exec asterisk asterisk -rx "pjsip show contacts"     # who is registered
docker compose exec asterisk asterisk -rx "pjsip show registrations" # trunk status
docker compose exec asterisk asterisk -rvvv                          # live console
```

## Run the clients

```bash
cd client && npm install
npm run dev                  # http://localhost:5173 — enter your server's domain on the login screen
npm run build                # production web build -> client/dist

# Windows desktop app
cd desktop && npm install
npm start                    # dev run
npm run dist                 # NSIS installer in desktop/dist/
```

Android and iOS: see [docs/MOBILE.md](docs/MOBILE.md).

## API summary

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/auth/config` | app name, whether sign-up is open |
| POST | `/api/auth/register` · `/api/auth/login` | returns a JWT |
| GET | `/api/me/provisioning` | SIP creds, WSS URL, TURN creds, push key |
| POST | `/api/me/sip-password/rotate` | new SIP secret |
| GET | `/api/me/calls` | call history (90 days) |
| GET/POST/PUT/DELETE | `/api/me/contacts[/:id]` | contacts |
| GET | `/api/directory?q=` | search users on this server |
| POST/DELETE | `/api/me/push-tokens` | register a device for call pushes |
| PATCH | `/api/me` · POST `/api/me/password` | profile, password |
| GET/POST/PATCH/DELETE | `/api/admin/users[/:id]` | user management |
| GET/PUT/DELETE | `/api/admin/dids[/:did]` | inbound number routing |
| GET | `/api/admin/stats` | usage |

## Security notes

- Media is always encrypted (DTLS-SRTP), and signalling runs over TLS (WSS).
- Postgres, the API and Asterisk's WebSocket listen on localhost only. `/internal/*` is not proxied
  and also requires `INTERNAL_API_KEY`.
- TURN credentials are HMAC-based and expire after 24 h. coturn refuses to relay into private networks.
- SIP passwords are random per user, users never see them, and they rotate when an admin disables
  the user or resets their password.
- Login and sign-up are rate-limited. Consider fail2ban on Asterisk logs if you expose UDP 5060.

## Roadmap (next phases)

1. **Native call UI**: CallKit + PushKit (iOS) and ConnectionService (Android), so calls ring on the
   lock screen like a regular phone call. This needs a small native Capacitor plugin.
2. Instant messaging (SIP MESSAGE through Asterisk), presence
3. Voicemail with email delivery, conference rooms (ConfBridge), call recording
4. Attended transfer, call parking, ring groups / IVR for business lines
5. Billing and rate tables per destination for ISP resale, prepaid balance
6. Opus between WebRTC and the trunk (install `codec_opus`), or a Kamailio + rtpengine edge for scale
7. End-to-end encrypted calls between app users (insertable streams)
