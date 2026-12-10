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
let owner;
let admin;
let member;
let outsider;
let group;
const sockets = [];

async function open(client) {
  const socket = await connectSocket(server.baseUrl, client);
  sockets.push(socket);
  return socket;
}

function memberOf(response, client) {
  return response.body.members.find((entry) => entry.pseudo === client.pseudo);
}

before(async () => {
  server = await startServer();
  owner = await registerUser(server.baseUrl, uniquePseudo('chef'));
  admin = await registerUser(server.baseUrl, uniquePseudo('adm'));
  member = await registerUser(server.baseUrl, uniquePseudo('mem'));
  outsider = await registerUser(server.baseUrl, uniquePseudo('ext'));
  const created = await owner.post('/api/groups', { name: 'Roles ' + uniquePseudo('g') });
  group = created.body.group;
  assert.equal(group.role, 'owner');
  assert.match(group.inviteCode, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.equal((await admin.post('/api/groups/join', { code: group.inviteCode })).status, 201);
  assert.equal((await member.post('/api/groups/join', { code: group.inviteCode })).status, 201);
});

after(async () => {
  for (const socket of sockets) {
    socket.close();
  }
  if (server) {
    await server.stop();
  }
});

test('les routes de moderation exigent une session', async () => {
  const anonymous = new ApiClient(server.baseUrl);
  const routes = [
    ['DELETE', '/api/groups/1/members/2', {}],
    ['PUT', '/api/groups/1/members/2/role', { body: { role: 'admin' } }],
    ['PUT', '/api/groups/1/members/2/mute', { body: { muted: true } }],
    ['POST', '/api/groups/1/transfer', { body: { userId: 2 } }]
  ];
  for (const [method, path, options] of routes) {
    assert.equal((await anonymous.send(method, path, options)).status, 401, method + ' ' + path);
  }
});

test('le code n\'est visible que du createur et des administrateurs', async () => {
  const joined = (await member.get('/api/groups')).body.groups.find((entry) => entry.id === group.id);
  assert.equal(joined.role, 'member');
  assert.equal(joined.inviteCode, null);
  assert.equal(JSON.stringify((await member.get('/api/groups')).body).includes(group.inviteCode), false);

  const promoted = await owner.send('PUT', '/api/groups/' + group.id + '/members/' + (await idOf(admin)) + '/role', {
    body: { role: 'admin' }
  });
  assert.equal(promoted.status, 200);
  const adminView = (await admin.get('/api/groups')).body.groups.find((entry) => entry.id === group.id);
  assert.equal(adminView.role, 'admin');
  assert.equal(adminView.inviteCode, group.inviteCode);
});

async function idOf(client) {
  const members = await owner.get('/api/groups/' + group.id + '/members');
  return memberOf(members, client).id;
}

test('la liste des membres est visible de tous les membres, pas des autres', async () => {
  const asMember = await member.get('/api/groups/' + group.id + '/members');
  assert.equal(asMember.status, 200);
  assert.deepEqual(
    asMember.body.members.map((entry) => entry.role),
    ['owner', 'admin', 'member']
  );
  assert.equal((await outsider.get('/api/groups/' + group.id + '/members')).status, 404);
});

test('invitation par pseudo reservee aux administrateurs', async () => {
  const byMember = await member.post('/api/invitations', { kind: 'group', pseudo: outsider.pseudo, groupId: group.id });
  assert.equal(byMember.status, 404);
  const byAdmin = await admin.post('/api/invitations', { kind: 'group', pseudo: outsider.pseudo, groupId: group.id });
  assert.equal(byAdmin.status, 201);
  assert.equal((await admin.post('/api/invitations/' + byAdmin.body.invitation.id + '/cancel', {})).status, 200);
});

test('droits de moderation : refus, validations et cibles protegees', async () => {
  const ownerId = await idOf(owner);
  const adminId = await idOf(admin);
  const memberId = await idOf(member);
  const base = '/api/groups/' + group.id;

  assert.equal((await member.send('PUT', base + '/members/' + adminId + '/mute', { body: { muted: true } })).status, 403);
  assert.equal((await member.send('DELETE', base + '/members/' + adminId)).status, 403);
  assert.equal((await member.send('PUT', base + '/members/' + memberId + '/role', { body: { role: 'admin' } })).status, 403);
  assert.equal((await outsider.send('DELETE', base + '/members/' + memberId)).status, 404);

  assert.equal((await admin.send('PUT', base + '/members/' + adminId + '/role', { body: { role: 'member' } })).status, 403);
  assert.equal((await admin.send('DELETE', base + '/members/' + ownerId)).status, 403);
  assert.equal((await admin.send('PUT', base + '/members/' + ownerId + '/mute', { body: { muted: true } })).status, 403);
  assert.equal((await admin.send('DELETE', base + '/members/' + adminId)).status, 400);
  assert.equal((await admin.post(base + '/transfer', { userId: memberId })).status, 403);

  assert.equal((await owner.send('PUT', base + '/members/' + memberId + '/role', { body: { role: 'chef' } })).status, 400);
  assert.equal((await owner.send('PUT', base + '/members/' + memberId + '/role', { body: { role: 'owner' } })).status, 400);
  assert.equal((await owner.send('PUT', base + '/members/' + memberId + '/mute', { body: { muted: 'oui' } })).status, 400);
  assert.equal((await owner.send('PUT', base + '/members/abc/mute', { body: { muted: true } })).status, 400);
  assert.equal((await owner.send('PUT', base + '/members/999999/mute', { body: { muted: true } })).status, 404);
  assert.equal((await owner.post(base + '/transfer', { userId: ownerId })).status, 400);
});

test('empecher d\'ecrire : blocage en temps reel, levee par un administrateur', async () => {
  const memberId = await idOf(member);
  const memberSocket = await open(member);
  const ownerSocket = await open(owner);
  const base = '/api/groups/' + group.id;

  const updated = waitForEvent(memberSocket, 'conversation:updated');
  assert.equal((await admin.send('PUT', base + '/members/' + memberId + '/mute', { body: { muted: true } })).status, 200);
  assert.equal((await updated).group.muted, true);

  const refused = await emitAck(memberSocket, 'message:send', { groupId: group.id, content: 'bloque' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /plus ecrire/);

  const asAdmin = await admin.get(base + '/members');
  assert.equal(memberOf(asAdmin, member).muted, true);
  const asMember = await member.get(base + '/members');
  assert.equal(memberOf(asMember, member).muted, false);
  assert.equal((await member.get(base + '/messages')).status, 200);

  assert.equal((await admin.send('PUT', base + '/members/' + memberId + '/mute', { body: { muted: false } })).status, 200);
  const incoming = waitForEvent(ownerSocket, 'message:new');
  assert.deepEqual(await emitAck(memberSocket, 'message:send', { groupId: group.id, content: 'je peux ecrire' }), { ok: true });
  assert.equal((await incoming).content, 'je peux ecrire');
});

test('retrait d\'un membre : acces coupe, messages conserves et marques', async () => {
  const memberId = await idOf(member);
  const memberSocket = await open(member);
  const base = '/api/groups/' + group.id;

  const removed = waitForEvent(memberSocket, 'conversation:removed');
  assert.equal((await admin.send('DELETE', base + '/members/' + memberId)).status, 204);
  assert.deepEqual(await removed, { groupId: group.id, reason: 'removed' });

  assert.equal((await member.get(base + '/messages')).status, 404);
  assert.equal((await member.get(base + '/members')).status, 404);
  assert.equal((await emitAck(memberSocket, 'message:send', { groupId: group.id, content: 'dehors' })).ok, false);

  const history = (await owner.get(base + '/messages')).body.messages;
  const kept = history.find((entry) => entry.content === 'je peux ecrire');
  assert.equal(kept.author.pseudo, member.pseudo);
  assert.equal(kept.author.status, 'former');

  const rejoin = await member.post('/api/groups/join', { code: group.inviteCode });
  assert.equal(rejoin.status, 201);
  assert.equal(rejoin.body.group.role, 'member');
  assert.equal(rejoin.body.group.inviteCode, null);
  const restored = (await owner.get(base + '/messages')).body.messages.find((entry) => entry.content === 'je peux ecrire');
  assert.equal(restored.author.status, 'member');
});

test('depart du createur : successeur obligatoire puis transfert', async () => {
  const base = '/api/groups/' + group.id;
  const leave = await owner.post(base + '/leave', {});
  assert.equal(leave.status, 409);
  assert.match(leave.body.error, /successeur/);

  const adminId = await idOf(admin);
  const notice = waitForEvent(await open(admin), 'conversation:updated');
  assert.equal((await owner.post(base + '/transfer', { userId: adminId })).status, 200);
  const update = await notice;
  assert.equal(update.group.role, 'owner');
  assert.equal(update.group.inviteCode.length, 10);

  const former = (await owner.get('/api/groups')).body.groups.find((entry) => entry.id === group.id);
  assert.equal(former.role, 'admin');
  assert.equal((await owner.post(base + '/leave', {})).status, 200);
});

test('suppression de compte : bloquee pour un createur, messages conserves ensuite', async () => {
  const boss = await registerUser(server.baseUrl, uniquePseudo('boss'));
  const heir = await registerUser(server.baseUrl, uniquePseudo('heir'));
  const created = await boss.post('/api/groups', { name: 'Fin de compte ' + uniquePseudo('g') });
  const target = created.body.group;
  await heir.post('/api/groups/join', { code: target.inviteCode });
  const bossSocket = await open(boss);
  assert.deepEqual(await emitAck(bossSocket, 'message:send', { groupId: target.id, content: 'message du createur' }), { ok: true });

  const blocked = await boss.send('DELETE', '/api/auth/account', { body: { password: PASSWORD } });
  assert.equal(blocked.status, 409);
  assert.ok(blocked.body.error.includes(target.name));
  assert.equal((await boss.get('/api/auth/me')).status, 200);

  const heirId = (await heir.get('/api/groups/' + target.id + '/members')).body.members.find((entry) => entry.pseudo === heir.pseudo).id;
  assert.equal((await boss.post('/api/groups/' + target.id + '/transfer', { userId: heirId })).status, 200);
  assert.equal((await boss.send('DELETE', '/api/auth/account', { body: { password: PASSWORD } })).status, 204);

  const history = (await heir.get('/api/groups/' + target.id + '/messages')).body.messages;
  assert.equal(history.length, 1);
  assert.equal(history[0].content, 'message du createur');
  assert.equal(history[0].author.status, 'deleted');
  assert.equal(history[0].author.pseudo, '[supprime]');

  const relogin = new ApiClient(server.baseUrl);
  assert.equal((await relogin.post('/api/auth/login', { pseudo: '[supprime]', password: PASSWORD })).status, 401);
});
