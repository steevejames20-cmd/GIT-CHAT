'use strict';

const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { spawnSync } = require('child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { generateSelfSigned, fingerprintFromPem, formatFingerprint } = require('../lan/certificate');
const { loadOrCreateIdentity } = require('../lan/identity');
const { createTrustStore } = require('../lan/trust');
const { fetchFingerprint } = require('../lan/tlsProbe');
const discovery = require('../lan/discovery');
const network = require('../lan/network');

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'chat-git-lan-'));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(condition, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) {
      return;
    }
    await sleep(20);
  }
  throw new Error('Condition non remplie dans le delai.');
}

function freeUdpPort() {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.on('error', reject);
    socket.bind(0, () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

function startTlsServer(generated) {
  return new Promise((resolve) => {
    const server = https.createServer({ cert: generated.certPem, key: generated.keyPem }, (req, res) => {
      res.end('ok');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('certificat : champs, noms alternatifs, signature et usage serveur', () => {
  const generated = generateSelfSigned({ dnsNames: ['salle-b', 'nom invalide!'], ipAddresses: ['192.168.43.12', 'pas-une-ip'] });
  const certificate = new crypto.X509Certificate(generated.certPem);
  assert.equal(certificate.subject, 'CN=Chat GIT Local');
  assert.equal(certificate.ca, false);
  assert.ok(certificate.verify(certificate.publicKey));
  assert.ok(certificate.checkIP('192.168.43.12'));
  assert.ok(certificate.checkIP('127.0.0.1'));
  assert.ok(certificate.checkHost('localhost'));
  assert.ok(certificate.checkHost('salle-b'));
  assert.ok(!certificate.subjectAltName.includes('invalide'));
  assert.ok(!certificate.subjectAltName.includes('pas-une-ip'));
  assert.deepEqual(certificate.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  const days = (Date.parse(certificate.validTo) - Date.now()) / 86400000;
  assert.ok(days > 725 && days < 735);
  assert.equal(fingerprintFromPem(generated.certPem), generated.fingerprint);
  assert.match(generated.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(certificate.fingerprint256.replace(/:/g, '').toLowerCase(), generated.fingerprint);
});

test('certificat : deux certificats generes sont differents', () => {
  const first = generateSelfSigned();
  const second = generateSelfSigned();
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.notEqual(first.keyPem, second.keyPem);
});

test('certificat : lisible par OpenSSL', (context) => {
  const generated = generateSelfSigned({ ipAddresses: ['192.168.43.12'] });
  const result = spawnSync('openssl', ['x509', '-noout', '-text'], { input: generated.certPem, encoding: 'utf8' });
  if (result.error) {
    context.skip('openssl indisponible');
    return;
  }
  assert.equal(result.status, 0);
  assert.match(result.stdout, /ecdsa-with-SHA256/);
  assert.match(result.stdout, /IP Address:192\.168\.43\.12/);
  assert.match(result.stdout, /CA:FALSE/);
});

test('TLS : le certificat est accepte une fois epingle, refuse sinon', async () => {
  const generated = generateSelfSigned({ ipAddresses: ['127.0.0.1'] });
  const server = await startTlsServer(generated);
  const { port } = server.address();
  try {
    const trusted = await new Promise((resolve, reject) => {
      const socket = tls.connect({ host: '127.0.0.1', port, ca: generated.certPem }, () => {
        const authorized = socket.authorized;
        socket.end();
        resolve(authorized);
      });
      socket.on('error', reject);
    });
    assert.equal(trusted, true);

    const other = generateSelfSigned();
    await assert.rejects(
      new Promise((resolve, reject) => {
        const socket = tls.connect({ host: '127.0.0.1', port, ca: other.certPem }, () => resolve());
        socket.on('error', reject);
      })
    );

    assert.equal(await fetchFingerprint('127.0.0.1', port), generated.fingerprint);
  } finally {
    server.close();
  }
});

test('sonde TLS : echec propre sur un port ferme et sur un serveur non TLS', async () => {
  const closed = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  await assert.rejects(fetchFingerprint('127.0.0.1', closed, 1500));
  const plain = await new Promise((resolve) => {
    const server = net.createServer((socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  try {
    await assert.rejects(fetchFingerprint('127.0.0.1', plain.address().port, 1500));
  } finally {
    plain.close();
  }
});

test('empreinte : mise en forme lisible', () => {
  const formatted = formatFingerprint('a'.repeat(64));
  const lines = formatted.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA');
  assert.equal(lines[1].split(' ').length, 8);
});

test('identite : stable entre deux demarrages, renouvelee si necessaire', () => {
  const directory = path.join(temporaryDirectory(), 'identity');
  const first = loadOrCreateIdentity(directory, { dnsNames: ['salle-b'], ipAddresses: ['192.168.43.12'] });
  assert.equal(first.regenerated, true);
  assert.match(first.hostId, /^[a-f0-9]{32}$/);
  assert.match(first.sessionSecret, /^[a-f0-9]{96}$/);
  assert.ok(fs.existsSync(first.certPath) && fs.existsSync(first.keyPath));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(first.keyPath).mode & 0o077, 0);
  }

  const second = loadOrCreateIdentity(directory);
  assert.equal(second.regenerated, false);
  assert.equal(second.fingerprint, first.fingerprint);
  assert.equal(second.hostId, first.hostId);
  assert.equal(second.sessionSecret, first.sessionSecret);

  const nearExpiry = generateSelfSigned({ days: 10 });
  fs.writeFileSync(first.certPath, nearExpiry.certPem);
  fs.writeFileSync(first.keyPath, nearExpiry.keyPem);
  const renewed = loadOrCreateIdentity(directory);
  assert.equal(renewed.regenerated, true);
  assert.notEqual(renewed.fingerprint, nearExpiry.fingerprint);
  assert.equal(renewed.hostId, first.hostId);

  fs.writeFileSync(first.certPath, 'contenu corrompu');
  assert.equal(loadOrCreateIdentity(directory).regenerated, true);
});

test('confiance : enregistrement, relecture, suppression et cles invalides', () => {
  const file = path.join(temporaryDirectory(), 'trusted.json');
  const store = createTrustStore(file);
  const key = 'a'.repeat(32);
  const fingerprint = 'b'.repeat(64);
  assert.equal(store.get(key), null);
  store.set(key, { fingerprint, name: 'Salle B' });
  assert.equal(createTrustStore(file).get(key).fingerprint, fingerprint);
  assert.equal(store.get(key).name, 'Salle B');
  store.set('manual:192.168.43.20:3000', { fingerprint, name: '192.168.43.20' });
  assert.ok(store.get('manual:192.168.43.20:3000'));
  assert.throws(() => store.set('__proto__', { fingerprint, name: 'x' }));
  assert.throws(() => store.set(key, { fingerprint: 'court', name: 'x' }));
  assert.equal(store.get('__proto__'), null);
  assert.equal(store.get('constructor'), null);
  store.remove(key);
  assert.equal(store.get(key), null);
  fs.writeFileSync(file, '{ corrompu');
  assert.equal(store.get('manual:192.168.43.20:3000'), null);
});

test('detection : annonces valides et invalides', () => {
  const id = 'c'.repeat(32);
  const valid = discovery.buildAnnouncement({ id, name: '  Salle B  ', port: 3000 });
  assert.deepEqual(discovery.parseAnnouncement(valid, '192.168.43.5'), {
    id,
    name: 'Salle B',
    port: 3000,
    address: '192.168.43.5'
  });
  const make = (data) => Buffer.from(JSON.stringify(data));
  const base = { app: 'chat-git', v: 1, id, name: 'Salle', port: 3000 };
  const invalid = [
    make(Object.assign({}, base, { app: 'autre' })),
    make(Object.assign({}, base, { v: 2 })),
    make(Object.assign({}, base, { id: 'xyz' })),
    make(Object.assign({}, base, { name: '' })),
    make(Object.assign({}, base, { name: '\u0000\u0001' })),
    make(Object.assign({}, base, { name: 42 })),
    make(Object.assign({}, base, { port: 80 })),
    make(Object.assign({}, base, { port: 70000 })),
    make(Object.assign({}, base, { port: '3000' })),
    Buffer.from('pas du json'),
    Buffer.from('null'),
    Buffer.alloc(600, 'a'),
    Buffer.alloc(0)
  ];
  for (const packet of invalid) {
    assert.equal(discovery.parseAnnouncement(packet, '10.0.0.1'), null);
  }
  const cleaned = discovery.parseAnnouncement(make(Object.assign({}, base, { name: 'A\u0007B' })), '10.0.0.1');
  assert.equal(cleaned.name, 'AB');
});

test('detection : un hote annonce est vu puis disparait apres expiration', async () => {
  const discoveryPort = await freeUdpPort();
  const changes = [];
  const listener = discovery.createListener({
    discoveryPort,
    ttlMs: 400,
    pruneMs: 50,
    onChange: (hosts) => changes.push(hosts)
  });
  await sleep(100);
  const id = 'd'.repeat(32);
  const announcer = discovery.createAnnouncer({
    id,
    name: 'Salle B',
    port: 3000,
    discoveryPort,
    intervalMs: 100,
    targets: () => ['127.0.0.1']
  });
  try {
    await waitFor(() => listener.list().length === 1);
    assert.deepEqual(listener.list(), [{ id, name: 'Salle B', address: '127.0.0.1', port: 3000 }]);
    assert.ok(changes.length >= 1);
    announcer.stop();
    await waitFor(() => listener.list().length === 0, 3000);
    assert.deepEqual(changes[changes.length - 1], []);
  } finally {
    announcer.stop();
    listener.stop();
  }
});

test('detection : les paquets etrangers sont ignores', async () => {
  const discoveryPort = await freeUdpPort();
  const listener = discovery.createListener({ discoveryPort, ttlMs: 2000, pruneMs: 100 });
  await sleep(100);
  const sender = dgram.createSocket('udp4');
  try {
    for (const payload of ['bonjour', '{"app":"autre"}', JSON.stringify({ app: 'chat-git', v: 1, id: 'zz', name: 'x', port: 3000 })]) {
      sender.send(Buffer.from(payload), discoveryPort, '127.0.0.1');
    }
    await sleep(300);
    assert.deepEqual(listener.list(), []);
  } finally {
    sender.close();
    listener.stop();
  }
});

test('reseau : adresses privees, diffusion et filtrage des interfaces', () => {
  for (const address of ['192.168.1.1', '10.0.0.1', '172.16.5.5', '172.31.255.1']) {
    assert.equal(network.isPrivateIPv4(address), true, address);
  }
  for (const address of ['172.32.0.1', '8.8.8.8', '192.169.0.1', 'abc']) {
    assert.equal(network.isPrivateIPv4(address), false, address);
  }
  assert.equal(network.broadcastAddress('192.168.43.12', '255.255.255.0'), '192.168.43.255');
  assert.equal(network.broadcastAddress('10.1.2.3', '255.255.0.0'), '10.1.255.255');
  const interfaces = {
    boucle: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
    lienLocal: [{ family: 'IPv4', address: '169.254.10.10', netmask: '255.255.0.0', internal: false }],
    ipv6: [{ family: 'IPv6', address: 'fe80::1', netmask: 'ffff::', internal: false }],
    publique: [{ family: 'IPv4', address: '8.8.4.4', netmask: '255.255.255.0', internal: false }],
    wifi: [{ family: 4, address: '192.168.43.12', netmask: '255.255.255.0', internal: false }]
  };
  const result = network.listLanAddresses(interfaces);
  assert.deepEqual(result.map((entry) => entry.address), ['192.168.43.12', '8.8.4.4']);
});
