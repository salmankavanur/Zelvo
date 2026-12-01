import bcrypt from 'bcryptjs';
import { pool, tx } from '../db.js';
import {
  getCarrierAccount, provisioning, publicUser, removeCarrierAccount, rotateSipPassword, setCarrierAccount, syncEndpoint,
} from '../accounts.js';

const number = { type: 'string', pattern: '^[+0-9*#]{2,32}$' };

/** Body for linking a carrier (ISP) SIP account; shared with admin routes. */
export const carrierBody = {
  type: 'object', required: ['username', 'password'], additionalProperties: false,
  properties: {
    // SIP user part: no spaces, quotes, angle brackets or @
    username: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9._~+-]+$' },
    password: { type: 'string', minLength: 1, maxLength: 128 },
  },
};

export default async function meRoutes(app) {
  app.addHook('preHandler', app.authenticate);

  app.get('/me', async (req) => publicUser(req.user));

  app.patch('/me', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { displayName: { type: 'string', minLength: 1, maxLength: 64 } } } },
  }, async (req) => {
    if (!req.body.displayName) return publicUser(req.user);
    const user = await tx(async (c) => {
      const { rows: [u] } = await c.query('UPDATE users SET display_name = $2 WHERE id = $1 RETURNING *', [req.user.id, req.body.displayName]);
      await syncEndpoint(c, u);
      return u;
    });
    return publicUser(user);
  });

  app.post('/me/password', {
    schema: {
      body: {
        type: 'object', required: ['current', 'next'], additionalProperties: false,
        properties: { current: { type: 'string', maxLength: 200 }, next: { type: 'string', minLength: 8, maxLength: 200 } },
      },
    },
  }, async (req, reply) => {
    if (!(await bcrypt.compare(req.body.current, req.user.password_hash))) {
      return reply.code(400).send({ error: 'Current password is wrong.' });
    }
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user.id, await bcrypt.hash(req.body.next, 12)]);
    return { ok: true };
  });

  // Everything the app needs to register: SIP credentials, WSS URL, ICE/TURN servers, push keys.
  app.get('/me/provisioning', async (req) => provisioning(pool, req.user));

  // The user's own carrier (ISP) SIP account, used for their outside calls.
  app.get('/me/carrier', async (req) => getCarrierAccount(pool, req.user));
  app.put('/me/carrier', { schema: { body: carrierBody } }, async (req) => tx((c) => setCarrierAccount(c, req.user, req.body)));
  app.delete('/me/carrier', async (req) => {
    await tx((c) => removeCarrierAccount(c, req.user));
    return getCarrierAccount(pool, req.user);
  });

  app.post('/me/sip-password/rotate', async (req) => {
    await rotateSipPassword(pool, req.user.extension);
    return provisioning(pool, req.user);
  });

  // Call history from Asterisk CDRs (one row per call, best leg).
  app.get('/me/calls', async (req) => {
    const ext = req.user.extension;
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT DISTINCT ON (linkedid) calldate, src, dst, clid, disposition, duration, billsec, linkedid
         FROM cdr WHERE (src = $1 OR dst = $1) AND calldate > now() - interval '90 days'
         ORDER BY linkedid, billsec DESC, calldate
       ) t ORDER BY calldate DESC LIMIT 200`,
      [ext],
    );
    return rows.map((r) => ({
      id: r.linkedid,
      at: r.calldate,
      direction: r.src === ext ? 'out' : 'in',
      number: r.src === ext ? r.dst : r.src,
      name: r.src === ext ? null : (r.clid.match(/^"?([^"<]*)"?\s*</)?.[1]?.trim() || null),
      status: r.disposition === 'ANSWERED' ? 'answered' : r.src === ext ? 'not-answered' : 'missed',
      seconds: r.billsec,
    }));
  });

  // ----- Contacts -----
  app.get('/me/contacts', async (req) => {
    const { rows } = await pool.query('SELECT id, name, number FROM contacts WHERE user_id = $1 ORDER BY lower(name)', [req.user.id]);
    return rows;
  });

  const contactBody = {
    type: 'object', required: ['name', 'number'], additionalProperties: false,
    properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, number },
  };

  app.post('/me/contacts', { schema: { body: contactBody } }, async (req) => {
    const { rows: [row] } = await pool.query(
      'INSERT INTO contacts (user_id, name, number) VALUES ($1, $2, $3) RETURNING id, name, number',
      [req.user.id, req.body.name, req.body.number],
    );
    return row;
  });

  app.put('/me/contacts/:id', { schema: { body: contactBody } }, async (req, reply) => {
    const { rows: [row] } = await pool.query(
      'UPDATE contacts SET name = $3, number = $4 WHERE id = $1 AND user_id = $2 RETURNING id, name, number',
      [Number(req.params.id), req.user.id, req.body.name, req.body.number],
    );
    return row ?? reply.code(404).send({ error: 'Not found' });
  });

  app.delete('/me/contacts/:id', async (req) => {
    await pool.query('DELETE FROM contacts WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
    return { ok: true };
  });

  // Directory of other users on this server (name / extension search).
  app.get('/directory', async (req) => {
    const q = String(req.query.q || '').trim().slice(0, 50);
    if (q.length < 2) return [];
    const { rows } = await pool.query(
      `SELECT display_name AS name, extension AS number FROM users
       WHERE NOT disabled AND (display_name ILIKE $1 OR extension LIKE $2) ORDER BY display_name LIMIT 20`,
      [`%${q.replace(/[%_\\]/g, '\\$&')}%`, `${q.replace(/\D/g, '')}%`],
    );
    return rows;
  });

  // ----- Push tokens -----
  app.post('/me/push-tokens', {
    schema: {
      body: {
        type: 'object', required: ['platform', 'token'], additionalProperties: false,
        properties: { platform: { enum: ['fcm', 'apns', 'webpush'] }, token: { type: 'string', minLength: 8, maxLength: 4096 } },
      },
    },
  }, async (req) => {
    await pool.query(
      `INSERT INTO push_tokens (user_id, platform, token) VALUES ($1, $2, $3)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform`,
      [req.user.id, req.body.platform, req.body.token],
    );
    return { ok: true };
  });

  app.delete('/me/push-tokens', {
    schema: { body: { type: 'object', required: ['token'], properties: { token: { type: 'string' } } } },
  }, async (req) => {
    await pool.query('DELETE FROM push_tokens WHERE user_id = $1 AND token = $2', [req.user.id, req.body.token]);
    return { ok: true };
  });
}
