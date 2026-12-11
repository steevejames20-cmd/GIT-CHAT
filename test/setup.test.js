'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const script = path.join(__dirname, '..', 'scripts', 'setup.js');

function run(directory) {
  return spawnSync(process.execPath, [script], {
    env: Object.assign({}, process.env, { CHAT_GIT_ROOT: directory }),
    encoding: 'utf8'
  });
}

function workspace(example) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-git-setup-'));
  if (example !== null) {
    fs.writeFileSync(path.join(directory, '.env.example'), example);
  }
  return directory;
}

function secretOf(directory) {
  const match = /^SESSION_SECRET=(.*)$/m.exec(fs.readFileSync(path.join(directory, '.env'), 'utf8'));
  return match ? match[1] : null;
}

test('setup : cree le fichier .env avec un secret aleatoire', () => {
  const directory = workspace('PORT=3000\nSESSION_SECRET=remplacer_par_une_valeur\n');
  try {
    assert.equal(run(directory).status, 0);
    assert.match(secretOf(directory), /^[0-9a-f]{96}$/);
    assert.match(fs.readFileSync(path.join(directory, '.env'), 'utf8'), /^PORT=3000$/m);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('setup : un secret valide existant n\'est jamais modifie', () => {
  const directory = workspace('SESSION_SECRET=remplacer_par_une_valeur\n');
  try {
    const existing = 'a'.repeat(96);
    fs.writeFileSync(path.join(directory, '.env'), 'PORT=3100\nSESSION_SECRET=' + existing + '\n');
    run(directory);
    assert.equal(secretOf(directory), existing);
    assert.match(fs.readFileSync(path.join(directory, '.env'), 'utf8'), /^PORT=3100$/m);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('setup : remplace le secret d\'exemple et ajoute un secret absent', () => {
  const directory = workspace(null);
  try {
    fs.writeFileSync(path.join(directory, '.env'), 'PORT=3200\nSESSION_SECRET=remplacer_par_autre_chose\n');
    run(directory);
    assert.match(secretOf(directory), /^[0-9a-f]{96}$/);
    fs.writeFileSync(path.join(directory, '.env'), 'PORT=3200\n');
    run(directory);
    assert.match(secretOf(directory), /^[0-9a-f]{96}$/);
    assert.match(fs.readFileSync(path.join(directory, '.env'), 'utf8'), /^PORT=3200$/m);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('setup : sans modele, un .env minimal valide est cree', () => {
  const directory = workspace(null);
  try {
    assert.equal(run(directory).status, 0);
    assert.match(secretOf(directory), /^[0-9a-f]{96}$/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
