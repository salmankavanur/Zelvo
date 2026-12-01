// Idempotent schema upgrades for databases created by an older db/init.sql.
// New installs already have these from init.sql; every statement is safe to
// re-run, so this runs on each API start.
//
// Asterisk caches realtime table columns when it first reads a table, so
// after an upgrade that adds columns, restart Asterisk once.
import { pool } from './db.js';

const STEPS = [
  // Per-user carrier trunks (see accounts.js: setCarrierAccount)
  `ALTER TABLE ps_endpoints ADD COLUMN IF NOT EXISTS outbound_auth TEXT`,
  `ALTER TABLE ps_endpoints ADD COLUMN IF NOT EXISTS from_user TEXT`,
  `ALTER TABLE ps_endpoints ADD COLUMN IF NOT EXISTS from_domain TEXT`,
  `ALTER TABLE ps_endpoints ADD COLUMN IF NOT EXISTS send_pai TEXT`,
  `ALTER TABLE ps_aors ADD COLUMN IF NOT EXISTS contact TEXT`,
];

export async function migrate(log = console) {
  for (const sql of STEPS) await pool.query(sql);
  log.info?.(`schema up to date (${STEPS.length} checks)`);
}
