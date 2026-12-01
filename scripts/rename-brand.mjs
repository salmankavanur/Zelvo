#!/usr/bin/env node
// Rename the product everywhere: node scripts/rename-brand.mjs "NewName"
// Replaces Zelvo / zelvo / ZELVO (display name, storage keys, app IDs, DB names, contexts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const next = process.argv[2];
if (!next || !/^[A-Za-z][A-Za-z0-9]{1,30}$/.test(next)) {
  console.error('Usage: node scripts/rename-brand.mjs NewName   (letters/digits, starts with a letter)');
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'dist', 'web', '.git', 'android', 'ios', 'secrets']);
const EXT = /\.(ts|tsx|js|cjs|mjs|json|webmanifest|html|css|md|conf|sql|yml|yaml|sh|example|svg|txt)$|Caddyfile|Dockerfile/;
const map = [
  ['Zelvo', next],
  ['zelvo', next.toLowerCase()],
  ['ZELVO', next.toUpperCase()],
];

let changed = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (EXT.test(entry.name) && !entry.name.endsWith('package-lock.json')) {
      const before = fs.readFileSync(p, 'utf8');
      let after = before;
      for (const [a, b] of map) after = after.split(a).join(b);
      if (after !== before) { fs.writeFileSync(p, after); changed++; console.log('updated', path.relative(root, p)); }
    }
  }
}
walk(root);
console.log(`\nRenamed to ${next} in ${changed} files. Re-run npm install so lockfiles pick up new package names.`);
console.log('If the server is already deployed, the DB/user names changed too: update .env or keep the old values there.');
