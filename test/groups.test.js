'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, ApiClient, registerUser, uniquePseudo, PASSWORD } = require('./helpers');

let server;
let owner;
let member;
let outsider;
let group;

before(async () => {
  server = await startServer();
  owner = await registerUser(server.baseUrl, uniquePseudo('owner'));
  member = await registerUser(server.baseUrl, uniquePseudo('member'));
  outsider = await registerUser(server.baseUrl, uniquePseudo('outsider'));
});

after(async () => {
  if (server) {
    await server.stop();
  }
});

test('toutes les routes de groupes exigent une session', async () => {
  const anonymous = new ApiClient(server.baseUrl);
  const routes = [
    ['GET', '/api/groups'],
    ['POST', '/api/groups'],
    ['POST', '/api/groups/join'],
    ['GET', '/api/groups/1/messages'],
    ['POST', '/api/groups/1/leave']
  ];
  for (const [method, path] of routes) {
    const options = method === 'POST' ? { body: {} } : {};
    const response = await anonymous.send(method, path, options);
    assert.equal(response.status, 401, method + ' ' + path);
  }
});

test('creation : groupe cree avec un code d\'invitation aleatoire', async () => {
  const response = await owner.post('/api/groups', { name: 'Projet GIT' });
  assert.equal(response.status, 201);
  group = response.body.group;
  assert.match(group.inviteCode, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.equal(group.memberCount, 1);
  const list = await owner.get('/api/groups');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.groups.map((item) => item.name), ['Projet GIT']);
  const outsiderList = await outsider.get('/api/groups');
  assert.deepEqual(outsiderList.body.groups, []);
});

test('creation : noms invalides ou deja pris refuses', async () => {
  for (const name of ['<script>alert(1)</script>', 'ab', '   ', 'a'.repeat(31)]) {
    const response = await owner.post('/api/groups', { name });
    assert.equal(response.status, 400, 'nom ' + name.slice(0, 20));
  }
  const duplicate = await member.post('/api/groups', { name: 'PROJET git' });
  assert.equal(duplicate.status, 409);
});

test('invitation : code valide, formats tolerants, codes faux refuses', async () => {
  const wrong = await member.post('/api/groups/join', { code: 'ABCDEFGHJK' });
  assert.equal(wrong.status, 404);
  assert.deepEqual(wrong.body, { error: 'Code invalide.' });
  const malformed = await member.post('/api/groups/join', { code: 'zzz' });
  assert.equal(malformed.status, 400);
  const formatted = group.inviteCode.slice(0, 5).toLowerCase() + ' - ' + group.inviteCode.slice(5).toLowerCase();
  const joined = await member.post('/api/groups/join', { code: formatted });
  assert.equal(joined.status, 201);
  assert.equal(joined.body.group.memberCount, 2);
  const again = await member.post('/api/groups/join', { code: group.inviteCode });
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadyMember, true);
});

test('acces : historique reserve aux membres du groupe', async () => {
  const forbidden = await outsider.get('/api/groups/' + group.id + '/messages');
  assert.equal(forbidden.status, 404);
  const allowed = await member.get('/api/groups/' + group.id + '/messages');
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body, { messages: [], hasMore: false });
  const missing = await member.get('/api/groups/999999/messages');
  assert.equal(missing.status, 404);
  assert.deepEqual(forbidden.body, missing.body);
  for (const value of ['abc', '-5', '0', '1e3', '1;DROP TABLE messages']) {
    const response = await member.get('/api/groups/' + group.id + '/messages?before=' + encodeURIComponent(value));
    assert.equal(response.status, 400, 'before=' + value);
  }
  const badId = await member.get('/api/groups/abc/messages');
  assert.equal(badId.status, 400);
});

test('depart : un non-membre ne peut pas quitter, le dernier membre supprime le groupe', async () => {
  const foreign = await outsider.post('/api/groups/' + group.id + '/leave');
  assert.equal(foreign.status, 404);
  const first = await member.post('/api/groups/' + group.id + '/leave');
  assert.equal(first.status, 200);
  assert.equal(first.body.deleted, false);
  const afterLeave = await member.get('/api/groups/' + group.id + '/messages');
  assert.equal(afterLeave.status, 404);
  const last = await owner.post('/api/groups/' + group.id + '/leave');
  assert.equal(last.status, 200);
  assert.equal(last.body.deleted, true);
  assert.deepEqual((await owner.get('/api/groups')).body.groups, []);
  const oldCode = await member.post('/api/groups/join', { code: group.inviteCode });
  assert.equal(oldCode.status, 404);
});

test('quota : un utilisateur ne peut pas appartenir a plus de 20 groupes', async () => {
  const creators = [];
  for (let index = 0; index < 3; index += 1) {
    creators.push(await registerUser(server.baseUrl, uniquePseudo('creator')));
  }
  const codes = [];
  for (const [creatorIndex, creator] of creators.entries()) {
    for (let index = 0; index < 7; index += 1) {
      const response = await creator.post('/api/groups', { name: 'Salon ' + creatorIndex + ' numero ' + index });
      assert.equal(response.status, 201);
      codes.push(response.body.group.inviteCode);
    }
  }
  assert.equal(codes.length, 21);
  const joiner = await registerUser(server.baseUrl, uniquePseudo('joiner'));
  for (const code of codes.slice(0, 20)) {
    const response = await joiner.post('/api/groups/join', { code });
    assert.equal(response.status, 201);
  }
  const excess = await joiner.post('/api/groups/join', { code: codes[20] });
  assert.equal(excess.status, 403);
  assert.match(excess.body.error, /20/);
  assert.equal((await joiner.get('/api/groups')).body.groups.length, 20);
});

test('securite : creation de groupe refusee sans origine valide', async () => {
  const response = await owner.post('/api/groups', { name: 'Groupe pirate' }, { origin: 'http://evil.example' });
  assert.equal(response.status, 403);
  const anonymous = new ApiClient(server.baseUrl);
  const login = await anonymous.post('/api/auth/login', { pseudo: owner.pseudo, password: PASSWORD });
  assert.equal(login.status, 200);
});
