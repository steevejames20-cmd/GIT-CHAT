'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { sanitizeLabel, localNameFor, createMdnsPublisher } = require('../lan/mdns');
const { loadOrCreateIdentity } = require('../lan/identity');

test('nom local : nettoyage du nom d\'ordinateur', () => {
  assert.equal(localNameFor('SALLE-B_PC 12'), 'salle-b-pc-12.local');
  assert.equal(localNameFor('Ordinateur de Léa'), 'ordinateur-de-l-a.local');
  assert.equal(localNameFor('---'), 'chat-git.local');
  assert.equal(localNameFor(''), 'chat-git.local');
  assert.equal(sanitizeLabel('a'.repeat(80)).length, 40);
  assert.ok(!sanitizeLabel('x'.repeat(39) + '-yyyy').endsWith('-'));
});

test('publication mDNS : parametres, arret unique et echec silencieux', () => {
  const calls = { published: null, unpublished: 0, destroyed: 0 };
  const factory = () => ({
    publish(options) {
      calls.published = options;
    },
    unpublishAll(done) {
      calls.unpublished += 1;
      done();
    },
    destroy() {
      calls.destroyed += 1;
    }
  });
  const publisher = createMdnsPublisher({ hostname: 'Salle-B', port: 3000, factory });
  assert.equal(publisher.active, true);
  assert.equal(publisher.name, 'salle-b.local');
  assert.equal(calls.published.host, 'salle-b.local');
  assert.equal(calls.published.type, 'https');
  assert.equal(calls.published.port, 3000);
  publisher.stop();
  publisher.stop();
  assert.equal(calls.unpublished, 1);
  assert.equal(calls.destroyed, 1);

  const failing = createMdnsPublisher({
    hostname: 'x',
    port: 3000,
    factory: () => {
      throw new Error('indisponible');
    }
  });
  assert.equal(failing.active, false);
  assert.equal(failing.error, 'indisponible');
  assert.doesNotThrow(() => failing.stop());
});

test('certificat : renouvele si un nom DNS manque, conserve si les IP changent', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-git-id-'));
  try {
    const first = loadOrCreateIdentity(directory, { dnsNames: ['salle-b'], ipAddresses: ['192.168.1.10'] });
    assert.equal(first.regenerated, true);
    const sameNames = loadOrCreateIdentity(directory, { dnsNames: ['salle-b'], ipAddresses: ['10.0.0.7'] });
    assert.equal(sameNames.regenerated, false);
    assert.equal(sameNames.fingerprint, first.fingerprint);
    const withLocal = loadOrCreateIdentity(directory, { dnsNames: ['salle-b', 'salle-b.local'] });
    assert.equal(withLocal.regenerated, true);
    assert.notEqual(withLocal.fingerprint, first.fingerprint);
    const stable = loadOrCreateIdentity(directory, { dnsNames: ['salle-b', 'salle-b.local'] });
    assert.equal(stable.regenerated, false);
    const invalid = loadOrCreateIdentity(directory, { dnsNames: ['salle-b', 'salle-b.local', 'nom invalide!'] });
    assert.equal(invalid.regenerated, false);
    assert.equal(crypto.randomBytes(1).length, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
