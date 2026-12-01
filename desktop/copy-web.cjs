// Copies the built web client (../client/dist) into ./web for packaging.
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'client', 'dist');
const dest = path.join(__dirname, 'web');
if (!fs.existsSync(src)) {
  console.error('client/dist not found — build the client first');
  process.exit(1);
}
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(src, dest, { recursive: true });
console.log(`Copied ${src} -> ${dest}`);
