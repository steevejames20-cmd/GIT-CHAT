'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  ApiClient,
  startServer,
  registerUser,
  uniquePseudo,
  connectSocket,
  waitForEvent,
  emitAck,
  PASSWORD
} = require('./helpers');

let server;
let alice;
let bob;
let carol;
let dave;
const sockets = [];

async function open(client) {
  const socket = await connectSocket(server.baseUrl, client);
  sockets.push(socket);
  return socket;
}

async function befriend(sender, receiver) {
  const sent = await sender.post('/api/invitations', { kind: 'direct', pseudo: receiver.pseudo });
  assert.equal(sent.status, 201);
  const accepted = await receiver.post('/api/invitations/' + sent.body.invitation.id + '/accept', {});
  assert.equal(accepted.status, 200);
  return accepted.body.group;
}

before(async () => {
  server = await startServer();
  alice = await registerUser(server.baseUrl, uniquePseudo('alice'));
  bob = await registerUser(server.baseUrl, uniquePseudo('bob'));
  carol = await registerUser(server.baseUrl, uniquePseudo('carol'));
  dave = await registerUser(server.baseUrl, uniquePseudo('dave'));
});

after(async () => {
  for (const socket of sockets) {
    socket.close();
  }
  if (server) {
    await server.stop();
  }
});

test('les routes sociales exigent une session', async () => {
  const anonymous = new ApiClient(server.baseUrl);
  const routes = [
    ['GET', '/api/users/search?q=abc'],
    ['GET', '/api/invitations'],
    ['POST', '/api/invitations'],
    ['POST', '/api/invitations/1/accept'],
    ['GET', '/api/groups/1/members'],
    ['DELETE', '/api/messages/1'],
    ['DELETE', '/api/auth/account']
  ];
  for (const [method, path] of routes) {
    const response = await anonymous.send(method, path, method === 'GET' ? {} : { body: {} });
    assert.equal(response.status, 401, method + ' ' + path);
  }
});

test('recherche : prefixe valide, soi-meme exclu, requetes invalides refusees', async () => {
  const found = await alice.get('/api/users/search?q=' + encodeURIComponent(bob.pseudo.slice(0, 6)));
  assert.equal(found.status, 200);
  assert.ok(found.body.users.some((user) => user.pseudo === bob.pseudo));
  assert.deepEqual(Object.keys(found.body.users[0]), ['pseudo']);
  const self = await alice.get('/api/users/search?q=' + encodeURIComponent(alice.pseudo));
  assert.deepEqual(self.body.users, []);
  for (const query of ['', 'ab', '%25%25%25', 'a b c', 'x'.repeat(21)]) {
    const response = await alice.get('/api/users/search?q=' + query);
    assert.equal(response.status, 400, query);
  }
  assert.equal((await alice.get('/api/users/search?q=abc&q=def')).status, 400);
});

test('invitation privee : envoi, doublon, droits, acceptation, conversation existante', async () => {
  const unknown = await alice.post('/api/invitations', { kind: 'direct', pseudo: 'inexistant99' });
  assert.equal(unknown.status, 404);
  const self = await alice.post('/api/invitations', { kind: 'direct', pseudo: alice.pseudo });
  assert.equal(self.status, 400);
  assert.equal((await alice.post('/api/invitations', { kind: 'autre', pseudo: bob.pseudo })).status, 400);

  const sent = await alice.post('/api/invitations', { kind: 'direct', pseudo: bob.pseudo });
  assert.equal(sent.status, 201);
  const id = sent.body.invitation.id;
  assert.equal((await alice.post('/api/invitations', { kind: 'direct', pseudo: bob.pseudo })).status, 409);

  const listed = await bob.get('/api/invitations');
  assert.equal(listed.body.received.length, 1);
  assert.equal(listed.body.received[0].sender.pseudo, alice.pseudo);
  assert.equal((await alice.get('/api/invitations')).body.sent.length, 1);

  assert.equal((await carol.post('/api/invitations/' + id + '/accept', {})).status, 404);
  assert.equal((await alice.post('/api/invitations/' + id + '/accept', {})).status, 404);
  assert.equal((await carol.post('/api/invitations/' + id + '/decline', {})).status, 404);

  const accepted = await bob.post('/api/invitations/' + id + '/accept', {});
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.group.kind, 'direct');
  assert.equal(accepted.body.group.name, alice.pseudo);
  assert.equal(accepted.body.group.inviteCode, null);

  const aliceGroups = (await alice.get('/api/groups')).body.groups;
  const direct = aliceGroups.find((group) => group.kind === 'direct');
  assert.equal(direct.name, bob.pseudo);

  const again = await alice.post('/api/invitations', { kind: 'direct', pseudo: bob.pseudo });
  assert.equal(again.status, 200);
  assert.equal(again.body.existing, true);
  assert.equal(again.body.group.id, direct.id);

  const leave = await alice.post('/api/groups/' + direct.id + '/leave', {});
  assert.equal(leave.status, 400);
  const joinByCode = await carol.post('/api/groups/join', { code: 'AAAAAAAAAA' });
  assert.equal(joinByCode.status, 404);
});

test('invitation refusee : delai avant une nouvelle invitation', async () => {
  const sent = await alice.post('/api/invitations', { kind: 'direct', pseudo: carol.pseudo });
  assert.equal(sent.status, 201);
  assert.equal((await carol.post('/api/invitations/' + sent.body.invitation.id + '/decline', {})).status, 200);
  assert.equal((await alice.post('/api/invitations', { kind: 'direct', pseudo: carol.pseudo })).status, 429);
  const other = await dave.post('/api/invitations', { kind: 'direct', pseudo: carol.pseudo });
  assert.equal(other.status, 201);
  assert.equal((await dave.post('/api/invitations/' + other.body.invitation.id + '/cancel', {})).status, 200);
  assert.equal((await carol.get('/api/invitations')).body.received.length, 0);
});

test('invitation de groupe : droits, acceptation et liste des membres', async () => {
  const created = await alice.post('/api/groups', { name: 'Invitations ' + uniquePseudo('g') });
  const group = created.body.group;
  const outsider = await carol.post('/api/invitations', { kind: 'group', pseudo: dave.pseudo, groupId: group.id });
  assert.equal(outsider.status, 404);
  const sent = await alice.post('/api/invitations', { kind: 'group', pseudo: dave.pseudo, groupId: group.id });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.invitation.group.id, group.id);
  assert.equal(JSON.stringify(sent.body).includes(group.inviteCode), false);
  assert.equal((await dave.get('/api/groups/' + group.id + '/members')).status, 404);
  const accepted = await dave.post('/api/invitations/' + sent.body.invitation.id + '/accept', {});
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.group.memberCount, 2);
  const members = await dave.get('/api/groups/' + group.id + '/members');
  assert.deepEqual(members.body.members.map((member) => member.pseudo).sort(), [alice.pseudo, dave.pseudo].sort());
  const duplicate = await alice.post('/api/invitations', { kind: 'group', pseudo: dave.pseudo, groupId: group.id });
  assert.equal(duplicate.status, 409);
});

test('messages prives en temps reel : non lus, tag, reponse, lecture et suppression', async () => {
  const direct = (await alice.get('/api/groups')).body.groups.find((group) => group.kind === 'direct');
  const aliceSocket = await open(alice);
  const bobSocket = await open(bob);

  const incoming = waitForEvent(bobSocket, 'message:new');
  const ack = await emitAck(aliceSocket, 'message:send', {
    groupId: direct.id,
    content: 'salut @' + bob.pseudo + ' et @inconnu'
  });
  assert.deepEqual(ack, { ok: true });
  const message = await incoming;
  assert.deepEqual(message.mentions, [bob.pseudo]);
  assert.equal(message.replyTo, null);

  const before = (await bob.get('/api/groups')).body.groups.find((group) => group.id === direct.id);
  assert.equal(before.unread, 1);
  assert.equal(before.unreadMentions, 1);

  const update = waitForEvent(bobSocket, 'read:update');
  assert.deepEqual(await emitAck(bobSocket, 'conversation:read', { groupId: direct.id, upTo: message.id }), { ok: true });
  assert.deepEqual(await update, { groupId: direct.id, unread: 0, unreadMentions: 0 });
  const after = (await bob.get('/api/groups')).body.groups.find((group) => group.id === direct.id);
  assert.equal(after.unread, 0);

  const refused = await emitAck(bobSocket, 'conversation:read', { groupId: 999999, upTo: 1 });
  assert.equal(refused.ok, false);
  const invalid = await emitAck(bobSocket, 'message:send', { groupId: direct.id, content: 'x', replyToId: 999999 });
  assert.equal(invalid.ok, false);

  const answer = waitForEvent(aliceSocket, 'message:new');
  await emitAck(bobSocket, 'message:send', { groupId: direct.id, content: 'bien recu', replyToId: message.id });
  const reply = await answer;
  assert.equal(reply.replyTo.id, message.id);
  assert.equal(reply.replyTo.authorPseudo, alice.pseudo);

  assert.equal((await bob.send('DELETE', '/api/messages/' + message.id, { body: {} })).status, 404);
  const deleted = waitForEvent(bobSocket, 'message:deleted');
  assert.equal((await alice.send('DELETE', '/api/messages/' + message.id, { body: {} })).status, 204);
  assert.deepEqual(await deleted, { id: message.id, groupId: direct.id });
  assert.equal((await alice.send('DELETE', '/api/messages/' + message.id, { body: {} })).status, 404);

  const history = (await bob.get('/api/groups/' + direct.id + '/messages')).body.messages;
  const masked = history.find((item) => item.id === message.id);
  assert.equal(masked.deleted, true);
  assert.equal(masked.content, '');
  const quoted = history.find((item) => item.id === reply.id);
  assert.equal(quoted.replyTo.deleted, true);
});

test('une nouvelle conversation fonctionne sans reconnexion des sockets', async () => {
  const erin = await registerUser(server.baseUrl, uniquePseudo('erin'));
  const frank = await registerUser(server.baseUrl, uniquePseudo('frank'));
  const erinSocket = await open(erin);
  const frankSocket = await open(frank);

  const notice = waitForEvent(erinSocket, 'invite:new');
  const sent = await frank.post('/api/invitations', { kind: 'direct', pseudo: erin.pseudo });
  assert.equal((await notice).invitation.id, sent.body.invitation.id);

  const addedErin = waitForEvent(erinSocket, 'conversation:added');
  const addedFrank = waitForEvent(frankSocket, 'conversation:added');
  const accepted = await erin.post('/api/invitations/' + sent.body.invitation.id + '/accept', {});
  assert.equal((await addedErin).group.name, frank.pseudo);
  assert.equal((await addedFrank).group.name, erin.pseudo);

  const incoming = waitForEvent(erinSocket, 'message:new');
  await emitAck(frankSocket, 'message:send', { groupId: accepted.body.group.id, content: 'premier message' });
  assert.equal((await incoming).content, 'premier message');
});

test('suppression de compte : mot de passe exige, donnees effacees, pair prevenu', async () => {
  const gina = await registerUser(server.baseUrl, uniquePseudo('gina'));
  const hank = await registerUser(server.baseUrl, uniquePseudo('hank'));
  const direct = await befriend(hank, gina);
  const hankSocket = await open(hank);

  assert.equal((await gina.send('DELETE', '/api/auth/account', { body: { password: 'mauvais-mot-de-passe' } })).status, 403);
  assert.equal((await gina.get('/api/auth/me')).status, 200);

  const removed = waitForEvent(hankSocket, 'conversation:removed');
  const response = await gina.send('DELETE', '/api/auth/account', { body: { password: PASSWORD } });
  assert.equal(response.status, 204);
  assert.deepEqual(await removed, { groupId: direct.id });

  assert.equal((await gina.get('/api/auth/me')).status, 401);
  const relogin = new ApiClient(server.baseUrl);
  assert.equal((await relogin.post('/api/auth/login', { pseudo: gina.pseudo, password: PASSWORD })).status, 401);
  assert.equal((await hank.get('/api/groups')).body.groups.length, 0);
  assert.deepEqual((await hank.get('/api/users/search?q=' + encodeURIComponent(gina.pseudo))).body.users, []);
});
