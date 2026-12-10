'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { ApiClient, startServer, registerUser, uniquePseudo, PASSWORD } = require('./helpers');

let server;
let victim;

before(async () => {
  server = await startServer();
  victim = await registerUser(server.baseUrl, uniquePseudo('cible'));
});

after(async () => {
  if (server) {
    await server.stop();
  }
});

test('verrouillage du compte apres des echecs repetes, meme avec le bon mot de passe', async () => {
  const attacker = new ApiClient(server.baseUrl);
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const response = await attacker.post('/api/auth/login', { pseudo: victim.pseudo, password: 'mauvais-' + attempt });
    assert.equal(response.status, 401, 'tentative ' + attempt);
  }
  const locked = await attacker.post('/api/auth/login', { pseudo: victim.pseudo, password: PASSWORD });
  assert.equal(locked.status, 429);
  assert.match(locked.body.error, /verrouille/);
  assert.equal(attacker.cookies.size, 0);
});

test('une session deja ouverte reste valide pendant le verrouillage', async () => {
  const me = await victim.get('/api/auth/me');
  assert.equal(me.status, 200);
});
