// Sign in with the user's own carrier (ISP) SIP login, e.g. a KeralaVision
// username/password typed into the K-Call app.
//
// The carrier gives us no way to check a password up front (it doesn't answer
// REGISTER from third-party clients), so:
//   - first sign-in for a username creates a Zelvo account linked to that
//     carrier login; calls only work if the password is right, because the
//     carrier authenticates every outgoing call itself;
//   - after that, the username only signs in with the same password. If the
//     user changes it at the carrier, an admin updates it in Zelvo.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { pool, tx } from '../db.js';
import { carrierId, createUser, provisioning, publicUser, setCarrierAccount } from '../accounts.js';
import { carrierBody } from './me.js';

const body = {
  ...carrierBody,
  properties: {
    ...carrierBody.properties,
    // what the user typed as "host"/"domain"; checked against CARRIER_HOST
    host: { type: 'string', maxLength: 253 },
    displayName: { type: 'string', minLength: 1, maxLength: 64 },
  },
};

const sameSecret = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

// "sip.keralavisionisp.com", "keralavisionisp.com:5060", "sip:keralavisionisp.com" all match.
const bareHost = (h) => String(h).trim().toLowerCase().replace(/^sips?:/, '').replace(/:\d+$/, '').replace(/\.$/, '');
function hostMatches(typed) {
  if (!typed) return true;
  const a = bareHost(typed);
  const b = bareHost(config.carrier.host);
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

async function findByCarrierUsername(username) {
  const { rows: [row] } = await pool.query(
    `SELECT u.*, a.password AS carrier_password
       FROM ps_auths a JOIN users u ON a.id = 'carrier-' || u.extension
      WHERE lower(a.username) = lower($1)
      ORDER BY u.id LIMIT 1`,
    [username],
  );
  return row;
}

export default async function carrierAuthRoutes(app) {
  app.post('/auth/carrier', { schema: { body }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!config.carrier.host) return reply.code(404).send({ error: 'Phone-line sign-in is not enabled on this server.' });
    if (!config.carrierLogin) return reply.code(403).send({ error: 'Phone-line sign-in is disabled. Ask your administrator.' });
    const { password, host, displayName } = req.body;
    const username = req.body.username.trim();
    if (!hostMatches(host)) {
      return reply.code(400).send({ error: `This server only serves ${config.carrier.host} accounts.` });
    }

    const sign = async (user) => ({
      token: app.jwt.sign({ sub: user.id }, { expiresIn: config.jwtExpiresIn }),
      user: publicUser(user),
      provisioning: await provisioning(pool, user),
    });

    let user = await findByCarrierUsername(username);
    if (!user) {
      try {
        user = await tx(async (c) => {
          const u = await createUser(c, {
            // Placeholder address: these accounts sign in with the phone line, not email.
            email: `${username.toLowerCase()}@${bareHost(config.carrier.host)}`,
            password: crypto.randomBytes(24).toString('hex'),
            displayName: displayName || username,
          });
          await setCarrierAccount(c, u, { username, password });
          return u;
        });
        req.log.info({ user: user.id, ext: user.extension, carrier: carrierId(user.extension) }, 'account created from phone-line sign-in');
        return sign(user);
      } catch (err) {
        if (err.code !== '23505') throw err;
        user = await findByCarrierUsername(username); // created by a parallel request
        if (!user) return reply.code(409).send({ error: 'An account with this name already exists. Ask your administrator.' });
      }
    }

    if (!sameSecret(password, user.carrier_password)) {
      return reply.code(401).send({ error: 'Wrong username or password.' });
    }
    if (user.disabled) return reply.code(403).send({ error: 'This account is disabled.' });
    return sign(user);
  });
}
