'use strict';

// Invitations par pseudo : conversation privee ou entree dans un groupe, avec acceptation obligatoire.

const db = require('../db');
const config = require('../config');
const service = require('./service');

const INVITATION_SQL =
  'SELECT i.id AS id, i.kind AS kind, i.status AS status, i.created_at AS createdAt, ' +
  'i.sender_id AS senderId, s.pseudo AS senderPseudo, i.recipient_id AS recipientId, r.pseudo AS recipientPseudo, ' +
  'i.group_id AS groupId, g.name AS groupName ' +
  'FROM invitations i JOIN users s ON s.id = i.sender_id JOIN users r ON r.id = i.recipient_id ' +
  'LEFT JOIN chat_groups g ON g.id = i.group_id ';

const selectInvitation = db.prepare(INVITATION_SQL + 'WHERE i.id = ?');
const selectReceived = db.prepare(
  INVITATION_SQL + 'WHERE i.recipient_id = ? AND i.status = \'pending\' AND i.created_at > ? ORDER BY i.id DESC LIMIT 100'
);
const selectSent = db.prepare(
  INVITATION_SQL + 'WHERE i.sender_id = ? AND i.status = \'pending\' AND i.created_at > ? ORDER BY i.id DESC LIMIT 100'
);
const countPendingSent = db.prepare(
  'SELECT COUNT(*) AS total FROM invitations WHERE sender_id = ? AND status = \'pending\' AND created_at > ?'
);
const selectPendingReverse = db.prepare(
  'SELECT id FROM invitations WHERE sender_id = ? AND recipient_id = ? AND kind = \'direct\' ' +
    'AND status = \'pending\' AND created_at > ?'
);
const selectPendingSame = db.prepare(
  'SELECT id FROM invitations WHERE sender_id = ? AND recipient_id = ? AND kind = ? ' +
    'AND COALESCE(group_id, 0) = ? AND status = \'pending\' AND created_at > ?'
);
const selectRecentDecline = db.prepare(
  'SELECT id FROM invitations WHERE sender_id = ? AND recipient_id = ? AND kind = ? ' +
    'AND COALESCE(group_id, 0) = ? AND status = \'declined\' AND responded_at > ?'
);
const insertInvitation = db.prepare(
  'INSERT INTO invitations (kind, sender_id, recipient_id, group_id) VALUES (?, ?, ?, ?)'
);
const setStatus = db.prepare('UPDATE invitations SET status = ?, responded_at = ? WHERE id = ? AND status = \'pending\'');
const selectGroupKind = db.prepare('SELECT id, kind FROM chat_groups WHERE id = ?');
const insertMembership = db.prepare(
  'INSERT OR IGNORE INTO memberships (user_id, group_id, last_read_id, role) VALUES (?, ?, ' +
    'COALESCE((SELECT MAX(id) FROM messages WHERE group_id = ?), 0), \'member\')'
);
const countGroupMemberships = db.prepare(
  'SELECT COUNT(*) AS total FROM memberships m JOIN chat_groups g ON g.id = m.group_id ' +
    'WHERE m.user_id = ? AND g.kind = \'group\''
);
const purgeOld = db.prepare(
  'DELETE FROM invitations WHERE (status <> \'pending\' AND COALESCE(responded_at, created_at) < ?) OR created_at < ?'
);

function ttlCutoff() {
  return new Date(Date.now() - config.limits.invitationTtlDays * 24 * 60 * 60 * 1000).toISOString();
}

function toInvitation(row) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: row.createdAt,
    sender: { id: row.senderId, pseudo: row.senderPseudo },
    recipient: { id: row.recipientId, pseudo: row.recipientPseudo },
    group: row.groupId ? { id: row.groupId, name: row.groupName } : null
  };
}

function getInvitation(id) {
  const row = selectInvitation.get(id);
  return row ? toInvitation(row) : null;
}

function listInvitations(userId) {
  const cutoff = ttlCutoff();
  return {
    received: selectReceived.all(userId, cutoff).map(toInvitation),
    sent: selectSent.all(userId, cutoff).map(toInvitation)
  };
}

const createTransaction = db.transaction((senderId, input) => {
  const recipient = service.findUserByPseudo(input.pseudo);
  if (!recipient) {
    return { error: 'unknown_user' };
  }
  if (recipient.id === senderId) {
    return { error: 'self' };
  }
  const cutoff = ttlCutoff();
  const groupKey = input.kind === 'group' ? input.groupId : 0;

  if (input.kind === 'direct') {
    const existing = service.findDirectGroupId(senderId, recipient.id);
    if (existing) {
      return { existingGroupId: existing, recipient };
    }
    const reverse = selectPendingReverse.get(recipient.id, senderId, cutoff);
    if (reverse) {
      return { autoAcceptId: reverse.id, recipient };
    }
  } else {
    const group = selectGroupKind.get(input.groupId);
    if (!group || group.kind !== 'group' || !service.canInvite(senderId, group.id)) {
      return { error: 'forbidden' };
    }
    if (service.isMember(recipient.id, group.id)) {
      return { error: 'already_member' };
    }
  }

  if (selectPendingSame.get(senderId, recipient.id, input.kind, groupKey, cutoff)) {
    return { error: 'duplicate' };
  }
  const declineCutoff = new Date(Date.now() - config.limits.inviteCooldownHours * 60 * 60 * 1000).toISOString();
  if (selectRecentDecline.get(senderId, recipient.id, input.kind, groupKey, declineCutoff)) {
    return { error: 'cooldown' };
  }
  if (countPendingSent.get(senderId, cutoff).total >= config.limits.maxPendingInvitesSent) {
    return { error: 'too_many' };
  }
  const result = insertInvitation.run(input.kind, senderId, recipient.id, input.kind === 'group' ? input.groupId : null);
  return { invitationId: Number(result.lastInsertRowid), recipient };
});

const acceptTransaction = db.transaction((userId, invitationId) => {
  const invitation = selectInvitation.get(invitationId);
  if (!invitation || invitation.recipientId !== userId || invitation.status !== 'pending') {
    return { error: 'not_found' };
  }
  if (invitation.createdAt <= ttlCutoff()) {
    return { error: 'not_found' };
  }
  let groupId;
  if (invitation.kind === 'direct') {
    const direct = service.createDirect(invitation.senderId, invitation.recipientId);
    if (direct.error) {
      return { error: direct.error };
    }
    groupId = direct.groupId;
  } else {
    groupId = invitation.groupId;
    if (!service.canInvite(invitation.senderId, groupId)) {
      return { error: 'not_found' };
    }
    if (!service.isMember(userId, groupId)) {
      if (countGroupMemberships.get(userId).total >= config.limits.maxGroupsPerUser) {
        return { error: 'limit' };
      }
      insertMembership.run(userId, groupId, groupId);
    }
  }
  setStatus.run('accepted', new Date().toISOString(), invitationId);
  return { invitation: toInvitation(selectInvitation.get(invitationId)), groupId };
});

function create(senderId, input) {
  const result = createTransaction(senderId, input);
  if (result.invitationId) {
    return { invitation: getInvitation(result.invitationId), recipient: result.recipient };
  }
  return result;
}

function accept(userId, invitationId) {
  return acceptTransaction(userId, invitationId);
}

function respond(userId, invitationId, status) {
  const invitation = selectInvitation.get(invitationId);
  const allowed =
    invitation &&
    invitation.status === 'pending' &&
    ((status === 'declined' && invitation.recipientId === userId) ||
      (status === 'cancelled' && invitation.senderId === userId));
  if (!allowed) {
    return { error: 'not_found' };
  }
  setStatus.run(status, new Date().toISOString(), invitationId);
  return { invitation: toInvitation(selectInvitation.get(invitationId)) };
}

function purgeExpired() {
  const cutoff = ttlCutoff();
  purgeOld.run(cutoff, cutoff);
}

purgeExpired();
setInterval(purgeExpired, 60 * 60 * 1000).unref();

module.exports = { create, accept, respond, listInvitations, getInvitation };
