import bcrypt from 'bcryptjs';
import { pool, tx } from '../db.js';
import {
  createUser, deleteUser, getCarrierAccount, publicUser, removeCarrierAccount, rotateSipPassword, setCarrierAccount, syncEndpoint,
} from '../accounts.js';
import { carrierBody } from './me.js';

export default async function adminRoutes(app) {
  app.addHook('preHandler', app.authenticate);
  app.addHook('preHandler', async (req, reply) => {
    if (req.user.role !== 'admin') return reply.code(403).send({ error: 'Admin only' });
  });

  // ----- Users -----
  app.get('/admin/users', async () => {
    const { rows } = await pool.query('SELECT * FROM users ORDER BY id');
    return rows.map(publicUser);
  });

  app.post('/admin/users', {
    schema: {
      body: {
        type: 'object', required: ['email', 'password', 'displayName'], additionalProperties: false,
        properties: {
          email: { type: 'string', format: 'email' },
          password: { type: 'string', minLength: 8, maxLength: 200 },
          displayName: { type: 'string', minLength: 1, maxLength: 64 },
          role: { enum: ['user', 'admin'] },
        },
      },
    },
  }, async (req, reply) => {
    try {
      return publicUser(await tx((c) => createUser(c, req.body)));
    } catch (err) {
      if (err.code === '23505') return reply.code(409).send({ error: 'Email already exists' });
      throw err;
    }
  });

  app.patch('/admin/users/:id', {
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        properties: {
          displayName: { type: 'string', minLength: 1, maxLength: 64 },
          role: { enum: ['user', 'admin'] },
          disabled: { type: 'boolean' },
          password: { type: 'string', minLength: 8, maxLength: 200 },
        },
      },
    },
  }, async (req, reply) => {
    const id = Number(req.params.id);
    const b = req.body;
    const user = await tx(async (c) => {
      const { rows: [u] } = await c.query(
        `UPDATE users SET
           display_name = COALESCE($2, display_name),
           role = COALESCE($3, role),
           disabled = COALESCE($4, disabled),
           password_hash = COALESCE($5, password_hash)
         WHERE id = $1 RETURNING *`,
        [id, b.displayName ?? null, b.role ?? null, b.disabled ?? null, b.password ? await bcrypt.hash(b.password, 12) : null],
      );
      if (!u) return null;
      await syncEndpoint(c, u);
      // Disabling or resetting a password also invalidates the SIP credentials.
      if (b.disabled || b.password) await rotateSipPassword(c, u.extension);
      return u;
    });
    return user ? publicUser(user) : reply.code(404).send({ error: 'Not found' });
  });

  app.delete('/admin/users/:id', async (req, reply) => {
    const id = Number(req.params.id);
    if (id === req.user.id) return reply.code(400).send({ error: "You can't delete yourself" });
    const done = await tx(async (c) => {
      const { rows: [u] } = await c.query('SELECT * FROM users WHERE id = $1', [id]);
      if (!u) return false;
      await deleteUser(c, u);
      return true;
    });
    return done ? { ok: true } : reply.code(404).send({ error: 'Not found' });
  });

  // ----- A user's carrier (ISP) SIP account, e.g. set up by support staff -----
  const userById = async (c, id) => (await c.query('SELECT * FROM users WHERE id = $1', [Number(id)])).rows[0];

  app.get('/admin/users/:id/carrier', async (req, reply) => {
    const u = await userById(pool, req.params.id);
    return u ? getCarrierAccount(pool, u) : reply.code(404).send({ error: 'Not found' });
  });

  app.put('/admin/users/:id/carrier', { schema: { body: carrierBody } }, async (req, reply) => {
    const result = await tx(async (c) => {
      const u = await userById(c, req.params.id);
      return u ? setCarrierAccount(c, u, req.body) : null;
    });
    return result ?? reply.code(404).send({ error: 'Not found' });
  });

  app.delete('/admin/users/:id/carrier', async (req, reply) => {
    const result = await tx(async (c) => {
      const u = await userById(c, req.params.id);
      if (!u) return null;
      await removeCarrierAccount(c, u);
      return getCarrierAccount(c, u);
    });
    return result ?? reply.code(404).send({ error: 'Not found' });
  });

  // ----- DIDs (public numbers from the ISP trunk) -----
  app.get('/admin/dids', async () => (await pool.query('SELECT * FROM dids ORDER BY did')).rows);

  app.put('/admin/dids/:did', {
    schema: {
      params: { type: 'object', properties: { did: { type: 'string', pattern: '^\\+?[0-9]{3,20}$' } } },
      body: {
        type: 'object', required: ['extension'], additionalProperties: false,
        properties: { extension: { type: 'string', pattern: '^[0-9]{4,6}$' }, description: { type: 'string', maxLength: 120 } },
      },
    },
  }, async (req) => {
    const { rows: [row] } = await pool.query(
      `INSERT INTO dids (did, extension, description) VALUES ($1, $2, $3)
       ON CONFLICT (did) DO UPDATE SET extension = EXCLUDED.extension, description = EXCLUDED.description RETURNING *`,
      [req.params.did, req.body.extension, req.body.description ?? null],
    );
    return row;
  });

  app.delete('/admin/dids/:did', async (req) => {
    await pool.query('DELETE FROM dids WHERE did = $1', [req.params.did]);
    return { ok: true };
  });

  // ----- Stats -----
  app.get('/admin/stats', async () => {
    const { rows: [s] } = await pool.query(`
      SELECT (SELECT count(*) FROM users)::int AS users,
             (SELECT count(*) FROM users WHERE disabled)::int AS disabled,
             (SELECT count(*) FROM dids)::int AS dids,
             (SELECT count(DISTINCT linkedid) FROM cdr WHERE calldate > now() - interval '24 hours')::int AS calls24h,
             (SELECT coalesce(sum(billsec), 0) FROM cdr WHERE calldate > now() - interval '24 hours')::int AS seconds24h`);
    return s;
  });
}
