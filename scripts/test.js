'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const directory = path.join(__dirname, '..', 'test');
const filter = process.argv[2] || '';

const files = fs
  .readdirSync(directory)
  .filter((name) => name.endsWith('.test.js') && name.includes(filter))
  .sort()
  .map((name) => path.join(directory, name));

if (files.length === 0) {
  console.error('Aucun fichier de test trouve.');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test'].concat(files), { stdio: 'inherit' });
process.exit(result.status === null ? 1 : result.status);
