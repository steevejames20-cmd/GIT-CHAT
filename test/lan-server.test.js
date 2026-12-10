'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, ApiClient, registerUser, uniquePseudo, connectSocket, waitForEvent, emitAck } = require('./helpers');
const { loadOrCreateIdentity } = require('../lan/identity');
const { fetchFingerprint } = require('../lan/tlsProbe');

let server;
let identity;
let port;

before(async () => {
  identity = loadOrCreateIdentity(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-git-tls-')), {
    ipAddresses: ['127.0.0.1']
  });
  server = await startServer({
    TLS_CERT_PATH: identity.certPath,
    TLS_KEY_PATH: identity.keyPath,
    TRUST_PROXY: '0'
  });
  port = Number(new URL(server.baseUrl).port);
});

after(async () => {
  if (server) {
    await server.stop();
  }
});

test('HTTPS : le serveur presente le certificat attendu', async () => {
  assert.equal(await fetchFingerprint('127.0.0.1', port), identity.fingerprint);
});

test('HTTPS : cookie de session Secure avec prefixe __Host- et sans HSTS', async () => {
  const client = new ApiClient(server.baseUrl);
  const response = await client.post('/api/auth/register', { pseudo: uniquePseudo('lan'), password: 'motdepasse-solide-1' });
  assert.equal(response.status, 201);
  const cookie = response.headers['set-cookie'][0];
  assert.match(cookie, /^__Host-sid=[a-f0-9]{64};/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal(response.headers['strict-transport-security'], undefined);
  assert.equal((await client.get('/api/auth/me')).status, 200);
});

test('HTTPS : echange de messages en temps reel via wss', async () => {
  const alice = await registerUser(server.baseUrl, uniquePseudo('alice'));
  const bob = await registerUser(server.baseUrl, uniquePseudo('bob'));
  const created = await alice.post('/api/groups', { name: 'Salon local' });
  assert.equal((await bob.post('/api/groups/join', { code: created.body.group.inviteCode })).status, 201);
  const socketAlice = await connectSocket(server.baseUrl, alice);
  const socketBob = await connectSocket(server.baseUrl, bob);
  try {
    const received = waitForEvent(socketBob, 'message:new');
    const ack = await emitAck(socketAlice, 'message:send', { groupId: created.body.group.id, content: 'bonjour en local' });
    assert.equal(ack.ok, true);
    assert.equal((await received).content, 'bonjour en local');
  } finally {
    socketAlice.close();
    socketBob.close();
  }
});

test('HTTPS : une origine etrangere est refusee', async () => {
  const client = new ApiClient(server.baseUrl);
  const response = await client.post(
    '/api/auth/login',
    { pseudo: 'x', password: 'y' },
    { origin: 'https://evil.example' }
  );
  assert.equal(response.status, 403);
});
