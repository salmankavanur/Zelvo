// Checks a carrier (ISP) SIP username/password without registering.
//
// Some carriers (KeralaVision's Nexge SIPProxy) ignore REGISTER from third-party
// clients but authenticate INVITEs normally. So we send an INVITE to a
// non-existent number ("0"), answer the digest challenge, and look at what the
// carrier does with the authenticated request:
//   - accepts the credentials -> "100 Trying" or a routing failure (404/484/503...)
//   - rejects them            -> another 401/407, or 403
// The attempt is cancelled immediately, so nothing rings and nothing is billed.
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const rand = (n = 8) => crypto.randomBytes(n).toString('hex');

function parse(buf) {
  const text = buf.toString('utf8');
  const [head] = text.split('\r\n\r\n');
  const lines = head.split('\r\n');
  const m = /^SIP\/2\.0 (\d{3}) ?(.*)$/.exec(lines[0] || '');
  if (!m) return null;
  const headers = {};
  for (const l of lines.slice(1)) {
    const i = l.indexOf(':');
    if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  }
  return { code: Number(m[1]), phrase: m[2], headers };
}

function digestParams(h) {
  const out = {};
  for (const [, k, v1, v2] of h.replace(/^Digest\s+/i, '').matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) out[k.toLowerCase()] = v1 ?? v2;
  return out;
}

/**
 * @returns {Promise<{ ok: boolean, reason: string }>} ok=true only when the
 *   carrier accepted the credentials. Network problems resolve to ok=false.
 */
export async function verifyCarrierLogin({ host, port = 5060, username, password, timeoutMs = 8000, trace = null }) {
  let ip;
  try { ip = (await dns.lookup(host, { family: 4 })).address; } catch { return { ok: false, reason: 'carrier host not found' }; }

  const sock = dgram.createSocket('udp4');
  await new Promise((res) => sock.bind(0, res));
  const localPort = sock.address().port;
  const callId = `${rand()}@zelvo-verify`;
  const fromTag = rand(4);
  const uri = `sip:0@${host}`;
  const sdp = ['v=0', `o=- 0 0 IN IP4 0.0.0.0`, 's=-', 'c=IN IP4 0.0.0.0', 't=0 0', 'm=audio 9 RTP/AVP 8', 'a=rtpmap:8 PCMA/8000', 'a=inactive', ''].join('\r\n');

  const send = (msg) => new Promise((res) => sock.send(Buffer.from(msg), port, ip, () => res()));
  const request = (method, cseq, branch, extra = [], body = '') => [
    `${method} ${uri} SIP/2.0`,
    `Via: SIP/2.0/UDP 0.0.0.0:${localPort};branch=z9hG4bK${branch};rport`,
    'Max-Forwards: 70',
    `From: <sip:${username}@${host}>;tag=${fromTag}`,
    `To: <${uri}>`,
    `Call-ID: ${callId}`,
    `CSeq: ${cseq} ${method}`,
    `Contact: <sip:${username}@0.0.0.0:${localPort}>`,
    'User-Agent: Zelvo',
    ...extra,
    ...(body ? ['Content-Type: application/sdp'] : []),
    `Content-Length: ${Buffer.byteLength(body)}`,
    '', body,
  ].join('\r\n');
  const ack = (toHeader, branch) => send([
    `ACK ${uri} SIP/2.0`, `Via: SIP/2.0/UDP 0.0.0.0:${localPort};branch=z9hG4bK${branch};rport`, 'Max-Forwards: 70',
    `From: <sip:${username}@${host}>;tag=${fromTag}`, `To: ${toHeader}`, `Call-ID: ${callId}`, 'CSeq: 2 ACK', 'Content-Length: 0', '', '',
  ].join('\r\n').replace('CSeq: 2 ACK', `CSeq: ${branch.endsWith('a') ? 1 : 2} ACK`));

  const responses = [];
  let wake = null;
  sock.on('message', (buf) => { const r = parse(buf); if (r && (r.headers["call-id"] || "") === callId) { trace?.(`${r.code} ${r.phrase} (${r.headers.cseq})`); responses.push(r); wake?.(); } });
  const next = (ms) => new Promise((res) => {
    if (responses.length) return res(responses.shift());
    const t = setTimeout(() => { wake = null; res(null); }, ms);
    wake = () => { clearTimeout(t); wake = null; res(responses.shift()); };
  });
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(0, deadline - Date.now());

  try {
    // 1) unauthenticated INVITE -> expect a challenge
    const b1 = `${rand(5)}a`;
    await send(request('INVITE', 1, b1, [], sdp));
    let r;
    do { r = await next(left()); } while (r && r.code < 200);
    if (!r) return { ok: false, reason: 'carrier did not answer' };
    if (r.code !== 401 && r.code !== 407) { await ack(r.headers.to, b1); return { ok: false, reason: `unexpected ${r.code} ${r.phrase}` }; }
    await ack(r.headers.to, b1);

    // 2) authenticated INVITE
    const ch = digestParams(r.headers[r.code === 407 ? 'proxy-authenticate' : 'www-authenticate'] || '');
    const ha1 = md5(`${username}:${ch.realm}:${password}`);
    const ha2 = md5(`INVITE:${uri}`);
    let auth = `Digest username="${username}", realm="${ch.realm}", nonce="${ch.nonce}", uri="${uri}", algorithm=MD5`;
    if (ch.qop && /\bauth\b/.test(ch.qop)) {
      const cnonce = rand(8);
      auth += `, qop=auth, nc=00000001, cnonce="${cnonce}", response="${md5(`${ha1}:${ch.nonce}:00000001:${cnonce}:auth:${ha2}`)}"`;
    } else {
      auth += `, response="${md5(`${ha1}:${ch.nonce}:${ha2}`)}"`;
    }
    if (ch.opaque !== undefined) auth += `, opaque="${ch.opaque}"`;
    const b2 = `${rand(5)}b`;
    await send(request('INVITE', 2, b2, [`${r.code === 407 ? 'Proxy-Authorization' : 'Authorization'}: ${auth}`], sdp));

    for (;;) {
      r = await next(left());
      if (!r) return { ok: false, reason: 'carrier did not answer the authenticated request' };
      if (r.code === 100 || (r.code > 100 && r.code < 200)) {
        // Accepted: stop the attempt before anything rings.
        await send(request('CANCEL', 2, b2).replace(/Content-Type: application\/sdp\r\n/, ''));
        // drain the final response so the carrier stops retransmitting
        const end = await next(Math.min(3000, left()));
        if (end && end.code >= 200) await ack(end.headers.to, b2);
        return { ok: true, reason: 'credentials accepted' };
      }
      await ack(r.headers.to, b2);
      if (r.code === 401 || r.code === 407 || r.code === 403) return { ok: false, reason: 'wrong username or password' };
      // Any other final answer came after authentication, so the credentials were accepted.
      return { ok: true, reason: `credentials accepted (${r.code})` };
    }
  } finally {
    sock.close();
  }
}
