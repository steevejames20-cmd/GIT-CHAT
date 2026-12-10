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
  expectNoEvent,
  emitAck
} = require('./helpers');

let server;
let alice;
let bob;
let carol;
let dave;
let group;
const sockets = [];

async function open(client, options) {
  const socket = await connectSocket(server.baseUrl, client, options);
  sockets.push(socket);
  return socket;
}

before(async () => {
  server = await startServer();
  alice = await registerUser(server.baseUrl, uniquePseudo('alice'));
  bob = await registerUser(server.baseUrl, uniquePseudo('bob'));
  carol = await registerUser(server.baseUrl, uniquePseudo('carol'));
  dave = await registerUser(server.baseUrl, uniquePseudo('dave'));
  const created = await alice.post('/api/groups', { name: 'Salon temps reel' });
  group = created.body.group;
  assert.equal((await bob.post('/api/groups/join', { code: group.inviteCode })).status, 201);
  assert.equal((await dave.post('/api/groups/join', { code: group.inviteCode })).status, 201);
});

after(async () => {
  for (const socket of sockets) {
    socket.close();
  }
  if (server) {
    await server.stop();
  }
});

test('connexion refusee sans session valide', async () => {
  const anonymous = new ApiClient(server.baseUrl);
  await assert.rejects(connectSocket(server.baseUrl, anonymous), /unauthorized/);
});

test('connexion refusee avec une origine etrangere ou absente', async () => {
  await assert.rejects(connectSocket(server.baseUrl, alice, { origin: 'http://evil.example' }));
  await assert.rejects(connectSocket(server.baseUrl, alice, { origin: null }));
});

test('messages : diffuses aux membres du groupe uniquement', async () => {
  const socketAlice = await open(alice);
  const socketBob = await open(bob);
  const socketCarol = await open(carol);
  const toBob = waitForEvent(socketBob, 'message:new');
  const toAlice = waitForEvent(socketAlice, 'message:new');
  const silent = expectNoEvent(socketCarol, 'message:new');
  const ack = await emitAck(socketAlice, 'message:send', { groupId: group.id, content: '  bonjour  ' });
  assert.deepEqual(ack, { ok: true });
  const received = await toBob;
  assert.equal(received.content, 'bonjour');
  assert.equal(received.groupId, group.id);
  assert.equal(received.author.pseudo, alice.pseudo);
  assert.equal((await toAlice).id, received.id);
  await silent;
});

test('messages : un non-membre ne peut pas ecrire dans le groupe', async () => {
  const socketCarol = await open(carol);
  const response = await emitAck(socketCarol, 'message:send', { groupId: group.id, content: 'intrus' });
  assert.equal(response.ok, false);
  const history = await carol.get('/api/groups/' + group.id + '/messages');
  assert.equal(history.status, 404);
});

test('messages : charges invalides refuses', async () => {
  const socketBob = await open(bob);
  const invalid = [
    { groupId: group.id, content: '' },
    { groupId: group.id, content: 'a'.repeat(1001) },
    { groupId: group.id, content: 'a\u0000b' },
    { groupId: 'abc', content: 'x' },
    { groupId: 999999, content: 'x' },
    { groupId: group.id },
    null,
    'texte'
  ];
  for (const payload of invalid) {
    const response = await emitAck(socketBob, 'message:send', payload);
    assert.equal(response.ok, false, JSON.stringify(payload));
  }
});

test('anti-spam : au plus 10 messages par fenetre de 10 secondes', async () => {
  const socketDave = await open(dave);
  let accepted = 0;
  let refused = 0;
  for (let index = 0; index < 15; index += 1) {
    const response = await emitAck(socketDave, 'message:send', { groupId: group.id, content: 'spam ' + index });
    if (response.ok) {
      accepted += 1;
    } else {
      assert.match(response.error, /Trop de messages/);
      refused += 1;
    }
  }
  assert.equal(accepted, 10);
  assert.equal(refused, 5);
});

test('saisie : annoncee aux autres membres uniquement', async () => {
  const socketAlice = await open(alice);
  const socketBob = await open(bob);
  const socketCarol = await open(carol);
  const toBob = waitForEvent(socketBob, 'typing:update');
  const silentSelf = expectNoEvent(socketAlice, 'typing:update');
  const silentOutsider = expectNoEvent(socketCarol, 'typing:update');
  socketAlice.emit('typing:start', { groupId: group.id });
  const started = await toBob;
  assert.deepEqual(started, {
    groupId: group.id,
    typing: true,
    user: { id: alice.id, pseudo: alice.pseudo }
  });
  await silentSelf;
  await silentOutsider;
  const stopped = waitForEvent(socketBob, 'typing:update');
  socketAlice.emit('typing:stop', { groupId: group.id });
  assert.equal((await stopped).typing, false);
});

test('saisie : evenements d\'un non-membre ignores', async () => {
  const socketBob = await open(bob);
  const socketCarol = await open(carol);
  const silent = expectNoEvent(socketBob, 'typing:update');
  socketCarol.emit('typing:start', { groupId: group.id });
  await silent;
});

test('historique : pagination par pages de 50 messages', async () => {
  const created = await alice.post('/api/groups', { name: 'Historique pagine' });
  const target = created.body.group;
  const db = server.openDb();
  try {
    const insert = db.prepare('INSERT INTO messages (group_id, user_id, content) VALUES (?, ?, ?)');
    db.transaction(() => {
      for (let index = 1; index <= 120; index += 1) {
        insert.run(target.id, alice.id, 'hist ' + index);
      }
    })();
  } finally {
    db.close();
  }
  const base = '/api/groups/' + target.id + '/messages';
  const first = await alice.get(base);
  assert.equal(first.body.messages.length, 50);
  assert.equal(first.body.hasMore, true);
  assert.equal(first.body.messages[0].content, 'hist 71');
  assert.equal(first.body.messages[49].content, 'hist 120');
  assert.equal(first.body.messages[0].author.pseudo, alice.pseudo);
  const second = await alice.get(base + '?before=' + first.body.messages[0].id);
  assert.equal(second.body.messages.length, 50);
  assert.equal(second.body.messages[0].content, 'hist 21');
  assert.equal(second.body.hasMore, true);
  const third = await alice.get(base + '?before=' + second.body.messages[0].id);
  assert.equal(third.body.messages.length, 20);
  assert.equal(third.body.messages[0].content, 'hist 1');
  assert.equal(third.body.hasMore, false);
});

test('quitter un groupe : plus aucun message recu ni envoye', async () => {
  const socketAlice = await open(alice);
  const socketBob = await open(bob);
  const leave = await bob.post('/api/groups/' + group.id + '/leave');
  assert.equal(leave.status, 200);
  const silent = expectNoEvent(socketBob, 'message:new');
  const ack = await emitAck(socketAlice, 'message:send', { groupId: group.id, content: 'apres le depart' });
  assert.equal(ack.ok, true);
  await silent;
  const refused = await emitAck(socketBob, 'message:send', { groupId: group.id, content: 'je ne devrais pas' });
  assert.equal(refused.ok, false);
});

test('limite de connexions temps reel par utilisateur', async () => {
  const user = await registerUser(server.baseUrl, uniquePseudo('eve'));
  const opened = [];
  for (let index = 0; index < 10; index += 1) {
    opened.push(await open(user));
  }
  await assert.rejects(connectSocket(server.baseUrl, user), /too_many_connections/);
  for (const socket of opened) {
    socket.close();
  }
});

test('session expiree : evenement refuse et connexion coupee', async () => {
  const user = await registerUser(server.baseUrl, uniquePseudo('frank'));
  const created = await user.post('/api/groups', { name: 'Salon expire' });
  const socket = await open(user);
  const db = server.openDb();
  try {
    db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = ?").run(user.id);
  } finally {
    db.close();
  }
  const gone = waitForEvent(socket, 'disconnect');
  const ack = await emitAck(socket, 'message:send', { groupId: created.body.group.id, content: 'trop tard' });
  assert.equal(ack.ok, false);
  assert.equal(await gone, 'io server disconnect');
});

test('deconnexion HTTP : la connexion temps reel est coupee immediatement', async () => {
  const socket = await open(alice);
  const gone = waitForEvent(socket, 'disconnect');
  const logout = await alice.post('/api/auth/logout');
  assert.equal(logout.status, 204);
  assert.equal(await gone, 'io server disconnect');
});
