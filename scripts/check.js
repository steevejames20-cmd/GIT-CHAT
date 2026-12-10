'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function collect(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return collect(full);
    }
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

const root = path.join(__dirname, '..');
const files = ['src', 'public', 'test', 'scripts', 'lan', 'electron'].flatMap((name) => {
  const dir = path.join(root, name);
  return fs.existsSync(dir) ? collect(dir) : [];
});

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) {
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
console.log(files.length + ' fichiers verifies.');
