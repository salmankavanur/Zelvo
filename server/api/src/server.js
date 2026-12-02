import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { config } from './config.js';
import { pool } from './db.js';
import authRoutes from './routes/auth.js';
import carrierAuthRoutes from './routes/carrierAuth.js';
import meRoutes from './routes/me.js';
import adminRoutes from './routes/admin.js';
import internalRoutes from './routes/internal.js';
import { migrate } from './migrate.js';

const app = Fastify({ logger: true, trustProxy: true, bodyLimit: 64 * 1024 });

// Auth is bearer-token (no cookies), so reflecting any origin is safe and lets the
// Capacitor (https://localhost), Electron (file://) and web clients all connect.
await app.register(cors, { origin: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] });
await app.register(jwt, { secret: config.jwtSecret });
await app.register(rateLimit, { global: false });

app.decorate('authenticate', async (req, reply) => {
  try {
    const { sub } = await req.jwtVerify();
    const { rows: [user] } = await pool.query('SELECT * FROM users WHERE id = $1', [sub]);
    if (!user || user.disabled) return reply.code(401).send({ error: 'Session expired' });
    req.user = user;
  } catch {
    return reply.code(401).send({ error: 'Session expired' });
  }
});

app.get('/api/health', async () => {
  await pool.query('SELECT 1');
  return { ok: true };
});

await app.register(async (api) => {
  await api.register(authRoutes);
  await api.register(carrierAuthRoutes);
  await api.register(meRoutes);
  await api.register(adminRoutes);
}, { prefix: '/api' });
await app.register(internalRoutes);

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await migrate(app.log);
await app.listen({ host: '0.0.0.0', port: config.port });
