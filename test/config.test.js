'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const entry = path.join(__dirname, '..', 'src', 'server.js');

function run(env) {
  return spawnSync(process.execPath, [entry], {
    env: Object.assign({}, process.env, { NODE_ENV: 'test', PORT: '0' }, env),
    encoding: 'utf8',
    timeout: 15000
  });
}

test('configuration : un secret de session trop court bloque le demarrage', () => {
  const result = run({ SESSION_SECRET: 'trop-court' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SESSION_SECRET/);
});

test('configuration : le secret d\'exemple est refuse', () => {
  const result = run({ SESSION_SECRET: 'remplacer_par_une_valeur_aleatoire_de_96_caracteres_hexadecimaux' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SESSION_SECRET/);
});

test('configuration : un port invalide bloque le demarrage', () => {
  const result = run({ SESSION_SECRET: 'a'.repeat(64), PORT: '99999' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PORT/);
});

test('configuration : un environnement inconnu bloque le demarrage', () => {
  const result = run({ SESSION_SECRET: 'a'.repeat(64), NODE_ENV: 'staging' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NODE_ENV/);
});

test('configuration : une duree de session hors bornes bloque le demarrage', () => {
  const result = run({ SESSION_SECRET: 'a'.repeat(64), SESSION_MAX_AGE_HOURS: '0' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SESSION_MAX_AGE_HOURS/);
});

test('configuration : TLS_CERT_PATH sans TLS_KEY_PATH bloque le demarrage', () => {
  const result = run({ SESSION_SECRET: 'a'.repeat(64), TLS_CERT_PATH: __filename });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TLS_CERT_PATH et TLS_KEY_PATH/);
});

test('configuration : des fichiers TLS inexistants bloquent le demarrage', () => {
  const result = run({
    SESSION_SECRET: 'a'.repeat(64),
    TLS_CERT_PATH: path.join(__dirname, 'absent.pem'),
    TLS_KEY_PATH: path.join(__dirname, 'absent.key')
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /doivent exister/);
});

test('configuration : TRUST_PROXY hors 0 ou 1 bloque le demarrage', () => {
  const result = run({ SESSION_SECRET: 'a'.repeat(64), TRUST_PROXY: '2' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TRUST_PROXY/);
});
