// Usage (on the server):
//   docker compose exec api node scripts/create-admin.js admin@example.com 'StrongPass123' 'Admin'
import { tx, pool } from '../src/db.js';
import { createUser } from '../src/accounts.js';

const [email, password, displayName = 'Administrator'] = process.argv.slice(2);
if (!email || !password || password.length < 8) {
  console.error('Usage: node scripts/create-admin.js <email> <password (8+ chars)> [display name]');
  process.exit(1);
}
try {
  const user = await tx((c) => createUser(c, { email, password, displayName, role: 'admin' }));
  console.log(`Admin created: ${user.email}  extension ${user.extension}`);
} catch (err) {
  console.error(err.code === '23505' ? 'That email already exists.' : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
