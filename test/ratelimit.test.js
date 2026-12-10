'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, ApiClient, registerUser, uniquePseudo, PASSWORD } = require('./helpers');

let server;
const users = [];

before(async () => {
  server = await startServer();
});

after(async () => {
  if (server) {
    await server.stop();
  }
});

test('inscription : 20 comptes par heure et par adresse IP au maximum', async () => {
  for (let index = 0; index < 20; index += 1) {
    users.push(await registerUser(server.baseUrl, uniquePseudo('rl')));
  }
  const client = new ApiClient(server.baseUrl);
  const blocked = await client.post('/api/auth/register', { pseudo: uniquePseudo('rl'), password: PASSWORD });
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /Trop/);
});

test('connexion : blocage apres 10 echecs, meme avec le bon mot de passe', async () => {
  const client = new ApiClient(server.baseUrl);
  const target = users[0].pseudo;
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const response = await client.post('/api/auth/login', { pseudo: target, password: 'mauvais-mot-de-passe' });
    assert.equal(response.status, 401, 'tentative ' + attempt);
  }
  const blocked = await client.post('/api/auth/login', { pseudo: target, password: 'mauvais-mot-de-passe' });
  assert.equal(blocked.status, 429);
  const correct = await client.post('/api/auth/login', { pseudo: target, password: PASSWORD });
  assert.equal(correct.status, 429);
});

test('groupes : 10 creations par heure et par utilisateur au maximum', async () => {
  const user = users[1];
  for (let index = 0; index < 10; index += 1) {
    const response = await user.post('/api/groups', { name: 'Groupe numero ' + index });
    assert.equal(response.status, 201, 'creation ' + index);
  }
  const blocked = await user.post('/api/groups', { name: 'Groupe de trop' });
  assert.equal(blocked.status, 429);
});

test('invitation : blocage apres 10 codes faux, par utilisateur', async () => {
  const user = users[2];
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const response = await user.post('/api/groups/join', { code: 'ABCDEFGHJK' });
    assert.equal(response.status, 404, 'tentative ' + attempt);
  }
  const blocked = await user.post('/api/groups/join', { code: 'ABCDEFGHJK' });
  assert.equal(blocked.status, 429);
  const other = await users[3].post('/api/groups/join', { code: 'ABCDEFGHJK' });
  assert.equal(other.status, 404);
});

test('historique : 60 requetes par minute et par utilisateur au maximum', async () => {
  const user = users[4];
  const created = await user.post('/api/groups', { name: 'Groupe historique' });
  assert.equal(created.status, 201);
  const url = '/api/groups/' + created.body.group.id + '/messages';
  for (let index = 0; index < 60; index += 1) {
    const response = await user.get(url);
    assert.equal(response.status, 200, 'requete ' + index);
  }
  const blocked = await user.get(url);
  assert.equal(blocked.status, 429);
});
