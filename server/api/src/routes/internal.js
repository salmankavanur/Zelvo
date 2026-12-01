// Routes called by Asterisk on localhost only. Caddy does not proxy /internal/*.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { pushIncomingCall } from '../push.js';

const keyBuf = Buffer.from(config.internalKey);
const validKey = (k) => {
  const b = Buffer.from(String(k || ''));
  return b.length === keyBuf.length && crypto.timingSafeEqual(b, keyBuf);
};

export default async function internalRoutes(app) {
  app.addHook('onRequest', async (req, reply) => {
    if (!validKey(req.headers['x-internal-key'])) return reply.code(401).send({ error: 'unauthorized' });
  });

  app.get('/internal/push', async (req, reply) => {
    const to = String(req.query.to || '');
    const from = String(req.query.from || '').replace(/[^0-9+]/g, '').slice(0, 32);
    if (!/^[0-9]{4,6}$/.test(to)) return reply.code(400).send({ error: 'bad target' });
    return pushIncomingCall(to, from, req.log);
  });
}
