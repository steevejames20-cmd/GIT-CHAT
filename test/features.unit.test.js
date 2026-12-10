'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = crypto.randomBytes(48).toString('hex');
process.env.DB_PATH = path.join(os.tmpdir(), 'chat-git-features-' + process.pid + '-' + Date.now() + '.db');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../src/config');
const db = require('../src/db');
const service = require('../src/chat/service');
const invitations = require('../src/chat/invitations');
const lockout = require('../src/auth/lockout');
const chat = require('../src/chat/validation');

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
  return Number(db.prepare("INSERT INTO users (pseudo, password_hash) VALUES (?, 'hash')").run(pseudo).lastInsertRowid);
}

test('migration : version de schema appliquee et idempotente', () => {
  assert.equal(db.pragma('user_version', { simple: true }), 2);
  const columns = db.prepare('PRAGMA table_info(messages)').all().map((column) => column.name);
  assert.ok(columns.includes('reply_to_id') && columns.includes('deleted_at'));
});

test('conversation privee : creation unique, nom affiche, pas de depart ni de code', () => {
  const alice = addUser('dmalice');
  const bob = addUser('dmbob');
  const first = service.createDirect(alice, bob);
  const second = service.createDirect(bob, alice);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(first.groupId, second.groupId);
  const forAlice = service.getGroupForUser(alice, first.groupId);
  const forBob = service.getGroupForUser(bob, first.groupId);
  assert.equal(forAlice.name, 'dmbob');
  assert.equal(forBob.name, 'dmalice');
  assert.equal(forAlice.kind, 'direct');
  assert.equal(forAlice.inviteCode, null);
  assert.equal(service.leaveGroup(alice, first.groupId).error, 'direct');
  const stored = db.prepare('SELECT invite_code AS code FROM chat_groups WHERE id = ?').get(first.groupId);
  assert.equal(service.joinGroup(addUser('dmintrus'), stored.code).error, 'invalid_code');
});

test('conversation privee : ne compte pas dans la limite des groupes', () => {
  const owner = addUser('dmlimite');
  for (let index = 0; index < 3; index += 1) {
    service.createDirect(owner, addUser('dmpeer' + index));
  }
  for (let index = 0; index < config.limits.maxGroupsPerUser; index += 1) {
    assert.ok(service.createGroup(owner, 'Limite groupe ' + index).group);
  }
  assert.equal(service.createGroup(owner, 'Groupe en trop').error, 'limit');
});

test('non lus : compteurs, mentions, marquage de lecture borne', () => {
  const alice = addUser('nlalice');
  const bob = addUser('nlbob');
  const group = service.createGroup(alice, 'Non lus').group;
  service.joinGroup(bob, group.inviteCode);
  assert.equal(service.getGroupForUser(bob, group.id).unread, 0);
  service.addMessage(group.id, alice, 'premier');
  service.addMessage(group.id, alice, 'salut @nlbob');
  const last = service.addMessage(group.id, alice, 'dernier');
  service.addMessage(group.id, bob, 'ma reponse');
  const before = service.getGroupForUser(bob, group.id);
  assert.equal(before.unread, 3);
  assert.equal(before.unreadMentions, 1);
  assert.equal(service.getGroupForUser(alice, group.id).unread, 1);
  const partial = service.markRead(bob, group.id, last.id - 1);
  assert.equal(partial.unread, 1);
  assert.equal(partial.unreadMentions, 0);
  const beyond = service.markRead(bob, group.id, 999999999);
  assert.equal(beyond.unread, 0);
  const back = service.markRead(bob, group.id, 1);
  assert.equal(back.unread, 0);
  assert.equal(service.markRead(addUser('nlstranger'), group.id, 5).error, 'not_member');
  const late = addUser('nllate');
  service.joinGroup(late, group.inviteCode);
  assert.equal(service.getGroupForUser(late, group.id).unread, 0);
});

test('reponses et tags : validation serveur', () => {
  const alice = addUser('rpalice');
  const bob = addUser('rpbob');
  const outsider = addUser('rpoutsider');
  const group = service.createGroup(alice, 'Reponses').group;
  const other = service.createGroup(alice, 'Autre groupe').group;
  service.joinGroup(bob, group.inviteCode);
  const original = service.addMessage(group.id, alice, 'question initiale');
  const reply = service.addMessage(group.id, bob, 'voici @rpalice et @rpoutsider et @inconnu', original.id);
  assert.equal(reply.replyTo.id, original.id);
  assert.equal(reply.replyTo.authorPseudo, 'rpalice');
  assert.equal(reply.replyTo.excerpt, 'question initiale');
  assert.deepEqual(reply.mentions, ['rpalice']);
  assert.equal(service.getGroupForUser(alice, group.id).unreadMentions, 1);
  assert.equal(service.addMessage(other.id, alice, 'croise', original.id).error, 'invalid_reply');
  assert.equal(service.addMessage(group.id, alice, 'fantome', 999999).error, 'invalid_reply');
  const selfTag = service.addMessage(group.id, alice, 'moi @rpalice');
  assert.deepEqual(selfTag.mentions, []);
  assert.equal(outsider > 0, true);
});

test('suppression de message : auteur seulement, contenu efface, citations conservees', () => {
  const alice = addUser('sdalice');
  const bob = addUser('sdbob');
  const group = service.createGroup(alice, 'Suppression').group;
  service.joinGroup(bob, group.inviteCode);
  const message = service.addMessage(group.id, alice, 'secret @sdbob');
  const reply = service.addMessage(group.id, bob, 'je cite', message.id);
  assert.equal(service.deleteMessage(bob, message.id).error, 'not_found');
  assert.equal(service.deleteMessage(alice, message.id).groupId, group.id);
  assert.equal(service.deleteMessage(alice, message.id).error, 'not_found');
  const history = service.listMessages(group.id, null).messages;
  const masked = history.find((item) => item.id === message.id);
  assert.equal(masked.deleted, true);
  assert.equal(masked.content, '');
  assert.deepEqual(masked.mentions, []);
  const quoted = history.find((item) => item.id === reply.id);
  assert.equal(quoted.replyTo.deleted, true);
  assert.equal(quoted.replyTo.excerpt, '');
  assert.equal(db.prepare('SELECT content FROM messages WHERE id = ?').get(message.id).content, '-');
  assert.equal(service.getGroupForUser(bob, group.id).unread, 0);
  assert.equal(service.addMessage(group.id, bob, 'repondre', message.id).error, 'invalid_reply');
});

test('recherche de pseudo : prefixe, caracteres joker neutralises, soi-meme exclu', () => {
  const me = addUser('srchmoi');
  addUser('srchabc');
  addUser('srch_x1');
  addUser('srchzzz');
  assert.deepEqual(service.searchUsers(me, 'srchab'), ['srchabc']);
  assert.deepEqual(service.searchUsers(me, 'SRCHAB'), ['srchabc']);
  assert.deepEqual(service.searchUsers(me, 'srch_'), ['srch_x1']);
  assert.deepEqual(service.searchUsers(me, 'srchmoi'), []);
  assert.deepEqual(service.searchUsers(me, 'srch-'), []);
  assert.ok(service.searchUsers(me, 'srch').length <= config.limits.searchResults);
});

test('invitations : message prive, acceptation, doublons, refus et delai', () => {
  const alice = addUser('ivalice');
  const bob = addUser('ivbob');
  assert.equal(invitations.create(alice, { kind: 'direct', pseudo: 'inconnu1' }).error, 'unknown_user');
  assert.equal(invitations.create(alice, { kind: 'direct', pseudo: 'ivalice' }).error, 'self');
  const sent = invitations.create(alice, { kind: 'direct', pseudo: 'IVBOB' });
  assert.equal(sent.invitation.status, 'pending');
  assert.equal(sent.invitation.recipient.pseudo, 'ivbob');
  assert.equal(invitations.create(alice, { kind: 'direct', pseudo: 'ivbob' }).error, 'duplicate');
  assert.equal(invitations.listInvitations(bob).received.length, 1);
  assert.equal(invitations.listInvitations(alice).sent.length, 1);
  assert.equal(invitations.accept(alice, sent.invitation.id).error, 'not_found');
  const accepted = invitations.accept(bob, sent.invitation.id);
  assert.equal(accepted.invitation.status, 'accepted');
  assert.equal(service.getGroupForUser(alice, accepted.groupId).name, 'ivbob');
  assert.equal(invitations.accept(bob, sent.invitation.id).error, 'not_found');
  assert.equal(invitations.create(bob, { kind: 'direct', pseudo: 'ivalice' }).existingGroupId, accepted.groupId);

  const carol = addUser('ivcarol');
  const refused = invitations.create(alice, { kind: 'direct', pseudo: 'ivcarol' });
  assert.equal(invitations.respond(alice, refused.invitation.id, 'declined').error, 'not_found');
  assert.equal(invitations.respond(carol, refused.invitation.id, 'declined').invitation.status, 'declined');
  assert.equal(invitations.create(alice, { kind: 'direct', pseudo: 'ivcarol' }).error, 'cooldown');

  const dave = addUser('ivdave');
  const crossed = invitations.create(carol, { kind: 'direct', pseudo: 'ivdave' });
  const reverse = invitations.create(dave, { kind: 'direct', pseudo: 'ivcarol' });
  assert.equal(reverse.autoAcceptId, crossed.invitation.id);
  const cancelled = invitations.create(carol, { kind: 'direct', pseudo: 'ivalice' });
  assert.equal(invitations.respond(carol, cancelled.invitation.id, 'cancelled').invitation.status, 'cancelled');
});

test('invitations : groupe, droits et limites', () => {
  const owner = addUser('igowner');
  const guest = addUser('igguest');
  const stranger = addUser('igstranger');
  const group = service.createGroup(owner, 'Invitations groupe').group;
  assert.equal(invitations.create(stranger, { kind: 'group', pseudo: 'igguest', groupId: group.id }).error, 'forbidden');
  const direct = service.createDirect(owner, guest);
  assert.equal(invitations.create(owner, { kind: 'group', pseudo: 'igguest', groupId: direct.groupId }).error, 'forbidden');
  const sent = invitations.create(owner, { kind: 'group', pseudo: 'igguest', groupId: group.id });
  assert.equal(sent.invitation.group.name, 'Invitations groupe');
  assert.equal(service.isMember(guest, group.id), false);
  const accepted = invitations.accept(guest, sent.invitation.id);
  assert.equal(accepted.groupId, group.id);
  assert.equal(service.isMember(guest, group.id), true);
  assert.equal(service.getGroupForUser(guest, group.id).memberCount, 2);
  assert.equal(invitations.create(owner, { kind: 'group', pseudo: 'igguest', groupId: group.id }).error, 'already_member');
  addUser('igthird');
  assert.equal(invitations.create(guest, { kind: 'group', pseudo: 'igthird', groupId: group.id }).error, 'forbidden');

  const busy = addUser('igbusy');
  const second = invitations.create(owner, { kind: 'group', pseudo: 'igbusy', groupId: group.id });
  for (let index = 0; index < config.limits.maxGroupsPerUser; index += 1) {
    service.createGroup(busy, 'Occupe ' + index);
  }
  assert.equal(invitations.accept(busy, second.invitation.id).error, 'limit');
  assert.equal(service.isMember(busy, group.id), false);
});

test('invitations : limite d\'invitations en attente', () => {
  const sender = addUser('imsender');
  for (let index = 0; index < config.limits.maxPendingInvitesSent; index += 1) {
    const target = addUser('imtarget' + index);
    assert.ok(invitations.create(sender, { kind: 'direct', pseudo: 'imtarget' + index }).invitation, String(target));
  }
  addUser('imextra');
  assert.equal(invitations.create(sender, { kind: 'direct', pseudo: 'imextra' }).error, 'too_many');
});

test('invitations : expiration et nettoyage', () => {
  const alice = addUser('exalice');
  const bob = addUser('exbob');
  const sent = invitations.create(alice, { kind: 'direct', pseudo: 'exbob' });
  const old = new Date(Date.now() - (config.limits.invitationTtlDays + 1) * 86400000).toISOString();
  db.prepare('UPDATE invitations SET created_at = ? WHERE id = ?').run(old, sent.invitation.id);
  assert.equal(invitations.listInvitations(bob).received.length, 0);
  assert.equal(invitations.accept(bob, sent.invitation.id).error, 'not_found');
});

test('suppression de compte : proprietaire bloque, messages conserves, conversations privees effacees', () => {
  const alice = addUser('acalice');
  const bob = addUser('acbob');
  const solo = service.createGroup(alice, 'Groupe solo').group;
  const shared = service.createGroup(alice, 'Groupe partage').group;
  service.joinGroup(bob, shared.inviteCode);
  const direct = service.createDirect(alice, bob);
  service.addMessage(shared.id, alice, 'avant depart');
  service.addMessage(shared.id, bob, 'cite @acalice');
  service.addMessage(direct.groupId, alice, 'prive');

  const blocked = service.deleteAccount(alice);
  assert.equal(blocked.error, 'owner');
  assert.deepEqual(blocked.groups, ['Groupe partage']);
  assert.equal(service.findUserByPseudo('acalice').pseudo, 'acalice');

  assert.deepEqual(service.transferOwnership(alice, shared.id, bob), {});
  const result = service.deleteAccount(alice);
  assert.deepEqual(result.removedDirect, [{ userId: bob, groupId: direct.groupId }]);
  assert.deepEqual(result.updatedGroups, [{ groupId: shared.id, memberCount: 1 }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM chat_groups WHERE id IN (?, ?)').get(solo.id, direct.groupId).total, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM mentions WHERE user_id = ?').get(alice).total, 0);
  assert.equal(service.listGroups(bob).length, 1);
  assert.equal(service.findUserByPseudo('acalice'), null);

  const history = service.listMessages(shared.id, null).messages;
  assert.equal(history.length, 2);
  const kept = history.find((message) => message.content === 'avant depart');
  assert.equal(kept.author.status, 'deleted');
  assert.equal(kept.author.pseudo, '[supprime]');
  assert.equal(history.find((message) => message.author.id === bob).author.status, 'member');
});

test('compte de substitution : inconnu des recherches et sans mot de passe utilisable', () => {
  const row = db.prepare('SELECT password_hash AS hash FROM users WHERE pseudo = ?').get('[supprime]');
  assert.match(row.hash, /^\$2b\$12\$\.{53}$/);
  assert.deepEqual(service.searchUsers(addUser('subsearch'), 'supprime'), []);
  assert.equal(chat.validateSearchQuery('[supprime]').error !== undefined, true);
});

test('verrouillage de compte : progressif, uniforme et reinitialise', () => {
  const now = Date.now();
  const threshold = config.lockout.threshold;
  for (let index = 1; index < threshold; index += 1) {
    assert.equal(lockout.fail('Cible', now).locked, false);
    assert.equal(lockout.check('cible', now).locked, false);
  }
  assert.equal(lockout.fail('CIBLE', now).locked, true);
  const status = lockout.check('cible', now);
  assert.equal(status.locked, true);
  assert.equal(status.retryAfterMinutes, 1);
  assert.equal(lockout.check('cible', now + 61 * 1000).locked, false);
  assert.equal(lockout.fail('cible', now + 62 * 1000).locked, true);
  assert.equal(lockout.check('cible', now + 62 * 1000).retryAfterMinutes, 2);
  lockout.clear('cible');
  assert.equal(lockout.check('cible', now).locked, false);
  for (let index = 0; index < 40; index += 1) {
    lockout.fail('plafond', now);
  }
  assert.equal(lockout.check('plafond', now).retryAfterMinutes, config.lockout.maxMinutes);
  const later = now + (config.lockout.resetHours * 3600 + config.lockout.maxMinutes * 60 + 1) * 1000;
  assert.equal(lockout.fail('plafond', later).failures, 1);
  assert.equal(chat.extractMentions('@abc').length, 1);
});

test('roles : createur proprietaire, code reserve aux administrateurs', () => {
  const owner = addUser('rlowner');
  const member = addUser('rlmember');
  const group = service.createGroup(owner, 'Roles et codes').group;
  assert.equal(group.role, 'owner');
  assert.match(group.inviteCode, /^[A-HJ-NP-Z2-9]{10}$/);
  const joined = service.joinGroup(member, group.inviteCode).group;
  assert.equal(joined.role, 'member');
  assert.equal(joined.inviteCode, null);
  assert.equal(service.getGroupForUser(member, group.id).inviteCode, null);
  assert.equal(service.listGroups(member)[0].inviteCode, null);

  assert.deepEqual(service.setRole(owner, group.id, member, 'admin'), { cancelled: [] });
  assert.equal(service.getGroupForUser(member, group.id).role, 'admin');
  assert.equal(service.getGroupForUser(member, group.id).inviteCode, group.inviteCode);
  assert.equal(service.canInvite(member, group.id), true);
  service.setRole(owner, group.id, member, 'member');
  assert.equal(service.getGroupForUser(member, group.id).inviteCode, null);
  assert.equal(service.canInvite(member, group.id), false);

  const members = service.listMembers(group.id, member);
  assert.deepEqual(members.map((entry) => [entry.pseudo, entry.role]), [['rlowner', 'owner'], ['rlmember', 'member']]);
  assert.equal(members.every((entry) => entry.muted === false), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM memberships WHERE group_id = ? AND role = \'owner\'').get(group.id).total, 1);
});

test('moderation : matrice des droits proprietaire, administrateur, membre', () => {
  const owner = addUser('mdowner');
  const admin = addUser('mdadmin');
  const other = addUser('mdother');
  const plain = addUser('mdplain');
  const outsider = addUser('mdoutsider');
  const group = service.createGroup(owner, 'Moderation droits').group;
  for (const user of [admin, other, plain]) {
    service.joinGroup(user, group.inviteCode);
  }
  assert.equal(service.setRole(admin, group.id, other, 'admin').error, 'forbidden');
  service.setRole(owner, group.id, admin, 'admin');
  service.setRole(owner, group.id, other, 'admin');
  assert.equal(service.setRole(admin, group.id, plain, 'admin').error, 'forbidden');
  assert.equal(service.setRole(owner, group.id, owner, 'member').error, 'self');
  assert.equal(service.setRole(owner, group.id, outsider, 'admin').error, 'target_not_found');
  assert.equal(service.setRole(outsider, group.id, plain, 'admin').error, 'not_found');

  assert.equal(service.setMuted(plain, group.id, admin, true).error, 'forbidden');
  assert.equal(service.setMuted(admin, group.id, owner, true).error, 'forbidden');
  assert.equal(service.setMuted(admin, group.id, other, true).error, 'forbidden');
  assert.equal(service.setMuted(admin, group.id, admin, true).error, 'self');
  assert.deepEqual(service.setMuted(admin, group.id, plain, true), {});
  assert.equal(service.canWrite(plain, group.id), false);
  assert.equal(service.canWrite(admin, group.id), true);
  assert.equal(service.getGroupForUser(plain, group.id).muted, true);
  assert.equal(service.listMembers(group.id, admin).find((entry) => entry.id === plain).muted, true);
  assert.equal(service.listMembers(group.id, plain).find((entry) => entry.id === plain).muted, false);
  assert.deepEqual(service.setMuted(owner, group.id, other, true), {});
  assert.equal(service.canWrite(other, group.id), false);
  service.setRole(owner, group.id, other, 'admin');
  assert.equal(service.canWrite(other, group.id), true);
  assert.deepEqual(service.setMuted(admin, group.id, plain, false), {});
  assert.equal(service.canWrite(plain, group.id), true);

  assert.equal(service.removeMember(plain, group.id, other).error, 'forbidden');
  assert.equal(service.removeMember(admin, group.id, owner).error, 'forbidden');
  assert.equal(service.removeMember(admin, group.id, other).error, 'forbidden');
  assert.equal(service.removeMember(admin, group.id, admin).error, 'self');
  assert.equal(service.removeMember(admin, group.id, outsider).error, 'target_not_found');
  assert.equal(service.removeMember(owner, group.id, owner).error, 'self');
  assert.equal(service.removeMember(admin, group.id, plain).memberCount, 3);
  assert.equal(service.isMember(plain, group.id), false);
  assert.equal(service.removeMember(owner, group.id, other).memberCount, 2);
  const direct = service.createDirect(owner, admin);
  assert.equal(service.removeMember(owner, direct.groupId, admin).error, 'not_found');
  assert.equal(service.setMuted(owner, direct.groupId, admin, true).error, 'not_found');
});

test('messages conserves : membre retire ou parti marque ancien membre, retabli au retour', () => {
  const owner = addUser('kpowner');
  const leaver = addUser('kpleaver');
  const kicked = addUser('kpkicked');
  const group = service.createGroup(owner, 'Messages conserves').group;
  service.joinGroup(leaver, group.inviteCode);
  service.joinGroup(kicked, group.inviteCode);
  service.addMessage(group.id, leaver, 'je pars');
  const quoted = service.addMessage(group.id, kicked, 'je suis retire');
  service.addMessage(group.id, owner, 'reponse', quoted.id);
  assert.equal(service.leaveGroup(leaver, group.id).deleted, false);
  assert.equal(service.removeMember(owner, group.id, kicked).memberCount, 1);
  const history = service.listMessages(group.id, null).messages;
  assert.equal(history.length, 3);
  assert.equal(history.find((message) => message.author.id === leaver).author.status, 'former');
  assert.equal(history.find((message) => message.author.id === kicked).author.status, 'former');
  assert.equal(history.find((message) => message.author.id === owner).author.status, 'member');
  assert.equal(history.find((message) => message.author.id === owner).replyTo.authorPseudo, 'kpkicked');
  service.joinGroup(leaver, group.inviteCode);
  const back = service.listMessages(group.id, null).messages;
  assert.equal(back.find((message) => message.author.id === leaver).author.status, 'member');
  assert.equal(service.listMessages(group.id, null).messages.length, 3);
});

test('depart du proprietaire : successeur obligatoire, transfert, dernier membre', () => {
  const owner = addUser('tfowner');
  const heir = addUser('tfheir');
  const third = addUser('tfthird');
  const group = service.createGroup(owner, 'Transfert propriete').group;
  service.joinGroup(heir, group.inviteCode);
  service.joinGroup(third, group.inviteCode);
  assert.equal(service.leaveGroup(owner, group.id).error, 'owner');
  assert.equal(service.isMember(owner, group.id), true);
  assert.equal(service.transferOwnership(heir, group.id, third).error, 'forbidden');
  assert.equal(service.transferOwnership(owner, group.id, owner).error, 'self');
  assert.equal(service.transferOwnership(owner, group.id, addUser('tfstranger')).error, 'target_not_found');
  service.setMuted(owner, group.id, third, true);
  assert.deepEqual(service.transferOwnership(owner, group.id, third), {});
  assert.equal(service.getGroupForUser(third, group.id).role, 'owner');
  assert.equal(service.getGroupForUser(third, group.id).muted, false);
  assert.equal(service.getGroupForUser(third, group.id).inviteCode, group.inviteCode);
  assert.equal(service.getGroupForUser(owner, group.id).role, 'admin');
  assert.equal(service.leaveGroup(owner, group.id).deleted, false);
  assert.equal(service.leaveGroup(heir, group.id).deleted, false);
  assert.equal(service.leaveGroup(third, group.id).deleted, true);
});

test('invitations de groupe : annulees quand leur auteur perd son droit', () => {
  const owner = addUser('cnowner');
  const helper = addUser('cnhelper');
  const target = addUser('cntarget');
  const group = service.createGroup(owner, 'Invitations annulees').group;
  service.joinGroup(helper, group.inviteCode);
  service.setRole(owner, group.id, helper, 'admin');
  const sent = invitations.create(helper, { kind: 'group', pseudo: 'cntarget', groupId: group.id });
  assert.equal(sent.invitation.status, 'pending');
  const demotion = service.setRole(owner, group.id, helper, 'member');
  assert.deepEqual(demotion.cancelled, [{ id: sent.invitation.id, recipientId: target }]);
  assert.equal(invitations.accept(target, sent.invitation.id).error, 'not_found');
  assert.equal(invitations.getInvitation(sent.invitation.id).status, 'cancelled');

  service.setRole(owner, group.id, helper, 'admin');
  const again = invitations.create(helper, { kind: 'group', pseudo: 'cntarget', groupId: group.id });
  const removal = service.removeMember(owner, group.id, helper);
  assert.deepEqual(removal.cancelled, [{ id: again.invitation.id, recipientId: target }]);
  assert.equal(invitations.listInvitations(target).received.length, 0);
});

test('migration des roles : createur proprietaire, groupe orphelin au plus ancien membre', () => {
  const rows = db.prepare('SELECT COUNT(*) AS total FROM chat_groups g WHERE g.kind = \'group\' AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.group_id = g.id AND m.role = \'owner\')').get();
  assert.equal(rows.total, 0);
  assert.throws(() => db.prepare("UPDATE memberships SET role = 'chef' WHERE rowid IS NOT NULL").run());
});
