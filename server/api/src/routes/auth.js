import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { pool, tx } from '../db.js';
import { createUser, publicUser } from '../accounts.js';

const credentials = {
  type: 'object',
  required: ['email', 'password'],
  additionalProperties: false,
  properties: {
    email: { type: 'string', format: 'email', maxLength: 254 },
    password: { type: 'string', minLength: 8, maxLength: 200 },
    displayName: { type: 'string', minLength: 1, maxLength: 64 },
  },
};
const rateLimit = { max: 10, timeWindow: '1 minute' };

export default async function authRoutes(app) {
  app.get('/auth/config', async () => ({ appName: config.appName, allowSignup: config.allowSignup }));

  app.post('/auth/register', { schema: { body: credentials }, config: { rateLimit } }, async (req, reply) => {
    if (!config.allowSignup) return reply.code(403).send({ error: 'Sign-up is disabled. Ask your administrator.' });
    const { email, password, displayName } = req.body;
    try {
      const user = await tx((c) => createUser(c, { email, password, displayName: displayName || email.split('@')[0] }));
      return { token: app.jwt.sign({ sub: user.id }, { expiresIn: config.jwtExpiresIn }), user: publicUser(user) };
    } catch (err) {
      if (err.code === '23505') return reply.code(409).send({ error: 'This email is already registered.' });
      throw err;
    }
  });

  app.post('/auth/login', { schema: { body: credentials }, config: { rateLimit } }, async (req, reply) => {
    const { email, password } = req.body;
    const { rows: [user] } = await pool.query('SELECT * FROM users WHERE email = lower($1)', [email]);
    const ok = user && (await bcrypt.compare(password, user.password_hash));
    if (!ok) return reply.code(401).send({ error: 'Wrong email or password.' });
    if (user.disabled) return reply.code(403).send({ error: 'This account is disabled.' });
    return { token: app.jwt.sign({ sub: user.id }, { expiresIn: config.jwtExpiresIn }), user: publicUser(user) };
  });
}
