'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.DB_PATH = path.join(os.tmpdir(), 'chat-git-unit-' + process.pid + '-' + Date.now() + '.db');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../src/config');
const db = require('../src/db');
const { validatePseudo, validatePassword } = require('../src/auth/validation');
const chat = require('../src/chat/validation');
const { hashPassword, verifyPassword } = require('../src/auth/passwords');
const sessions = require('../src/auth/sessions');
const service = require('../src/chat/service');
const { createRateLimiter } = require('../src/realtime/rateLimiter');
const { sameOrigin } = require('../src/middleware/security');

after(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(process.env.DB_PATH + suffix, { force: true });
    } catch (err) {
      continue;
    }
  }
});

function addUser(pseudo) {
  return Number(
    db.prepare("INSERT INTO users (pseudo, password_hash) VALUES (?, 'hash')").run(pseudo).lastInsertRowid
  );
}

test('pseudo : formats acceptes et refuses', () => {
  assert.equal(validatePseudo('alice').value, 'alice');
  assert.equal(validatePseudo('  bob_1-x ').value, 'bob_1-x');
  const invalid = ['ab', 'a'.repeat(21), 'al ice', '<script>', 'élodie', "a'b", 'a;b', '', 12, null, undefined, {}];
  for (const value of invalid) {
    assert.ok(validatePseudo(value).error, 'doit etre refuse : ' + String(value));
  }
});

test('mot de passe : longueur, octets et caracteres interdits', () => {
  assert.equal(validatePassword('12345678').value, '12345678');
  assert.equal(validatePassword('é'.repeat(36)).value, 'é'.repeat(36));
  const invalid = ['1234567', 'a'.repeat(73), 'é'.repeat(37), 'abcdefgh\u0000', 5, null, undefined];
  for (const value of invalid) {
    assert.ok(validatePassword(value).error, 'doit etre refuse : ' + String(value));
  }
});

test('nom de groupe : normalisation et refus des caracteres dangereux', () => {
  assert.equal(chat.validateGroupName('  Les   GIT  ').value, 'Les GIT');
  assert.ok(chat.validateGroupName('Équipe 3_a-b\'c').value);
  const invalid = ['ab', 'a'.repeat(31), '<b>x</b>', ' _abc', 'a;b--', 'a\u0000bc', 5, null];
  for (const value of invalid) {
    assert.ok(chat.validateGroupName(value).error, 'doit etre refuse : ' + String(value));
  }
});

test('code d\'invitation : normalisation et refus des formats invalides', () => {
  assert.equal(chat.normalizeInviteCode('abcde-fghjk').value, 'ABCDEFGHJK');
  assert.equal(chat.normalizeInviteCode(' ABCDE FGHJK ').value, 'ABCDEFGHJK');
  const invalid = ['ABCDEFGHJ', 'ABCDEFGHJ0', 'ABCDEFGHIO', "' OR 1=1", 5, '', null];
  for (const value of invalid) {
    assert.ok(chat.normalizeInviteCode(value).error, 'doit etre refuse : ' + String(value));
  }
});

test('message : bornes, caracteres de controle et emojis', () => {
  assert.equal(chat.validateMessageContent('  salut  ').value, 'salut');
  assert.equal(chat.validateMessageContent('ligne1\r\nligne2').value, 'ligne1\nligne2');
  assert.ok(chat.validateMessageContent('\u{1F600}'.repeat(config.limits.messageMax)).value);
  const invalid = ['', '   ', 'a'.repeat(config.limits.messageMax + 1), '\u{1F600}'.repeat(config.limits.messageMax + 1), 'a\u0000b', 'a\u001bb', 42, null];
  for (const value of invalid) {
    assert.ok(chat.validateMessageContent(value).error, 'doit etre refuse : ' + String(value).slice(0, 20));
  }
});

test('identifiants : seuls les entiers positifs sont acceptes', () => {
  assert.equal(chat.parseId('12'), 12);
  assert.equal(chat.parseId(7), 7);
  const invalid = ['0', '-1', '1.5', 'abc', '1e3', 1.5, 0, null, undefined, '9999999999999999', {}, ['1']];
  for (const value of invalid) {
    assert.equal(chat.parseId(value), null, 'doit etre refuse : ' + String(value));
  }
});

test('mots de passe : hachage non reversible et verification', async () => {
  const hash = await hashPassword('mot de passe secret');
  assert.notEqual(hash, 'mot de passe secret');
  assert.equal(await verifyPassword('mot de passe secret', hash), true);
  assert.equal(await verifyPassword('autre mot de passe', hash), false);
  assert.equal(await verifyPassword('mot de passe secret', null), false);
});

test('sessions : creation, expiration, falsification et revocation', () => {
  const userId = addUser('sessionuser');
  const token = sessions.createSession(userId);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual(sessions.findUserByToken(token), { id: userId, pseudo: 'sessionuser' });
  const stored = db.prepare('SELECT token_hash FROM sessions').all().map((row) => row.token_hash);
  assert.ok(!stored.includes(token), 'le jeton ne doit pas etre stocke en clair');
  assert.equal(sessions.findUserByToken(token.slice(1) + 'a'), null);
  assert.equal(sessions.findUserByToken("' OR 1=1 --"), null);
  assert.equal(sessions.findUserByToken(undefined), null);
  assert.equal(sessions.readToken('autre=1; ' + config.cookieName + '=' + token), token);
  assert.equal(sessions.readToken(''), null);
  assert.equal(sessions.readToken('a=1; ' + config.cookieName + '="' + token + '"; b=2'), token);
  assert.equal(sessions.readToken(config.cookieName + '=premier; ' + config.cookieName + '=second'), 'premier');
  assert.equal(sessions.readToken('__proto__=x; constructor=y; autre=z'), null);
  assert.equal(sessions.readToken('=vide; ;;; sansvaleur'), null);
  assert.equal(sessions.readToken(config.cookieName + '=' + 'a'.repeat(9000)), null);
  sessions.destroySession(token);
  assert.equal(sessions.findUserByToken(token), null);

  const expiring = sessions.createSession(userId);
  db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  assert.equal(sessions.findUserByToken(expiring), null);
  sessions.purgeExpired();
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions').get().total, 0);

  const cascading = sessions.createSession(userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  assert.equal(sessions.findUserByToken(cascading), null);
});

test('limiteur : bloque au-dela de la limite puis libere apres la fenetre', async () => {
  const limiter = createRateLimiter(3, 80);
  assert.ok(limiter.allow('a'));
  assert.ok(limiter.allow('a'));
  assert.ok(limiter.allow('a'));
  assert.equal(limiter.allow('a'), false);
  assert.ok(limiter.allow('b'));
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.ok(limiter.allow('a'));
});

test('base : les contraintes refusent les donnees invalides', () => {
  const userId = addUser('contraintes');
  const insertGroup = db.prepare('INSERT INTO chat_groups (name, invite_code, created_by) VALUES (?, ?, ?)');
  assert.throws(() => insertGroup.run('ab', 'ABCDEFGHJK', userId));
  assert.throws(() => insertGroup.run('Groupe ok', 'COURT', userId));
  insertGroup.run('Groupe ok', 'ABCDEFGHJK', userId);
  assert.throws(() => insertGroup.run('GROUPE OK', 'KJHGFEDCBA', userId));
  assert.throws(() => insertGroup.run('Autre nom', 'ABCDEFGHJK', userId));
  assert.throws(() => addUser('CONTRAINTES'));
  assert.throws(() => addUser('ab'));
  const groupId = db.prepare("SELECT id FROM chat_groups WHERE name = 'Groupe ok'").get().id;
  const insertMessage = db.prepare('INSERT INTO messages (group_id, user_id, content) VALUES (?, ?, ?)');
  assert.throws(() => insertMessage.run(groupId, userId, ''));
  assert.throws(() => insertMessage.run(groupId, userId, 'a'.repeat(1001)));
  assert.throws(() => insertMessage.run(999999, userId, 'orphelin'));
});

test('groupes : creation, invitation, depart et suppression en cascade', () => {
  const alice = addUser('galice');
  const bob = addUser('gbob');
  const created = service.createGroup(alice, 'Projet GIT');
  assert.match(created.group.inviteCode, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.equal(created.group.memberCount, 1);
  assert.equal(service.createGroup(bob, 'projet git').error, 'name_taken');
  assert.equal(service.joinGroup(bob, 'AAAAAAAAAA').error, 'invalid_code');
  const joined = service.joinGroup(bob, created.group.inviteCode);
  assert.equal(joined.group.memberCount, 2);
  assert.equal(joined.alreadyMember, false);
  assert.equal(service.joinGroup(bob, created.group.inviteCode).alreadyMember, true);
  assert.ok(service.isMember(bob, created.group.id));
  service.addMessage(created.group.id, alice, 'bonjour');
  assert.equal(service.leaveGroup(bob, created.group.id).deleted, false);
  assert.equal(service.leaveGroup(bob, created.group.id).error, 'not_member');
  assert.equal(service.leaveGroup(alice, created.group.id).deleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM messages WHERE group_id = ?').get(created.group.id).total, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM memberships WHERE group_id = ?').get(created.group.id).total, 0);
});

test('groupes : limite du nombre de groupes par utilisateur', () => {
  const owner = addUser('glimite');
  const other = addUser('gautre');
  for (let index = 0; index < config.limits.maxGroupsPerUser; index += 1) {
    assert.ok(service.createGroup(owner, 'Groupe numero ' + index).group);
  }
  assert.equal(service.createGroup(owner, 'Un groupe de trop').error, 'limit');
  const foreign = service.createGroup(other, 'Groupe etranger');
  assert.equal(service.joinGroup(owner, foreign.group.inviteCode).error, 'limit');
});

test('historique : pagination exacte et ordre chronologique', () => {
  const author = addUser('hauteur');
  const group = service.createGroup(author, 'Historique complet').group;
  for (let index = 1; index <= 120; index += 1) {
    service.addMessage(group.id, author, 'message ' + index);
  }
  const first = service.listMessages(group.id, null);
  assert.equal(first.messages.length, config.limits.historyPageSize);
  assert.equal(first.hasMore, true);
  assert.equal(first.messages[0].content, 'message 71');
  assert.equal(first.messages[49].content, 'message 120');
  const second = service.listMessages(group.id, first.messages[0].id);
  assert.equal(second.messages[0].content, 'message 21');
  assert.equal(second.hasMore, true);
  const third = service.listMessages(group.id, second.messages[0].id);
  assert.equal(third.messages.length, 20);
  assert.equal(third.hasMore, false);
  const ids = first.messages.map((message) => message.id);
  assert.deepEqual(ids, ids.slice().sort((a, b) => a - b));
  assert.equal(first.messages[0].author.pseudo, 'hauteur');
});

test('cookie : lecture robuste de l\'en-tete', () => {
  const token = 'a'.repeat(64);
  const name = config.cookieName;
  assert.equal(sessions.readToken(name + '=' + token), token);
  assert.equal(sessions.readToken('x=1;  ' + name + '=' + token + ' ; y=2'), token);
  assert.equal(sessions.readToken(name + '="' + token + '"'), token);
  assert.equal(sessions.readToken(name + '=premier; ' + name + '=second'), 'premier');
  for (const header of [undefined, null, '', ';;;', name, '=' + token, 'autre=1', name + 'x=' + token, 'a'.repeat(9000)]) {
    assert.equal(sessions.readToken(header), null, String(header).slice(0, 20));
  }
});

test('origine : schema controle quand le serveur est en HTTPS', () => {
  function run(origin, encrypted) {
    const headers = { origin, host: '192.168.43.12:3000' };
    const req = { method: 'POST', get: (name) => headers[name.toLowerCase()], socket: { encrypted } };
    const res = { statusCode: 200 };
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.json = () => res;
    let passed = false;
    sameOrigin(req, res, () => {
      passed = true;
    });
    return { passed, status: res.statusCode };
  }
  assert.equal(run('https://192.168.43.12:3000', true).passed, true);
  assert.equal(run('http://192.168.43.12:3000', true).status, 403);
  assert.equal(run('https://192.168.43.99:3000', true).status, 403);
  assert.equal(run('http://192.168.43.12:3000', false).passed, true);
  assert.equal(run(undefined, false).status, 403);
});
