'use strict';

// Logique metier : groupes, conversations privees, messages, lecture, suppression.

const crypto = require('crypto');
const db = require('../db');
const config = require('../config');
const { CODE_ALPHABET, extractMentions, escapeLike } = require('./validation');

const DELETED_PSEUDO = '[supprime]';

const GROUP_FOR_USER_SQL =
  'SELECT g.id AS id, g.name AS name, g.kind AS kind, g.invite_code AS inviteCode, ' +
  '(SELECT COUNT(*) FROM memberships WHERE group_id = g.id) AS memberCount, ' +
  'm.last_read_id AS lastReadId, m.role AS role, m.muted AS muted, ' +
  '(SELECT COUNT(*) FROM messages x WHERE x.group_id = g.id AND x.id > m.last_read_id ' +
  'AND x.user_id <> m.user_id AND x.deleted_at IS NULL) AS unread, ' +
  '(SELECT COUNT(*) FROM messages x JOIN mentions mt ON mt.message_id = x.id AND mt.user_id = m.user_id ' +
  'WHERE x.group_id = g.id AND x.id > m.last_read_id AND x.user_id <> m.user_id AND x.deleted_at IS NULL) ' +
  'AS unreadMentions, ' +
  '(SELECT u.pseudo FROM memberships m2 JOIN users u ON u.id = m2.user_id ' +
  'WHERE m2.group_id = g.id AND m2.user_id <> m.user_id LIMIT 1) AS peerPseudo ' +
  'FROM chat_groups g JOIN memberships m ON m.group_id = g.id ';

const MESSAGE_SQL =
  'SELECT m.id AS id, m.group_id AS groupId, m.created_at AS createdAt, m.deleted_at AS deletedAt, ' +
  'CASE WHEN m.deleted_at IS NULL THEN m.content ELSE \'\' END AS content, ' +
  'u.id AS authorId, u.pseudo AS authorPseudo, ' +
  'EXISTS (SELECT 1 FROM memberships mb WHERE mb.group_id = m.group_id AND mb.user_id = m.user_id) AS authorMember, ' +
  'r.id AS replyId, ru.pseudo AS replyPseudo, r.deleted_at AS replyDeletedAt, ' +
  'CASE WHEN r.deleted_at IS NULL THEN r.content ELSE \'\' END AS replyContent, ' +
  '(SELECT group_concat(mu.pseudo, \',\') FROM mentions mt JOIN users mu ON mu.id = mt.user_id ' +
  'WHERE mt.message_id = m.id) AS mentionList ' +
  'FROM messages m JOIN users u ON u.id = m.user_id ' +
  'LEFT JOIN messages r ON r.id = m.reply_to_id ' +
  'LEFT JOIN users ru ON ru.id = r.user_id ';

const selectGroupForUser = db.prepare(GROUP_FOR_USER_SQL + 'WHERE g.id = ? AND m.user_id = ?');
const selectGroupByCode = db.prepare(
  'SELECT g.id AS id FROM chat_groups g WHERE g.invite_code = ? AND g.kind = \'group\''
);
const selectCodeTaken = db.prepare('SELECT 1 AS taken FROM chat_groups WHERE invite_code = ?');
const selectGroupsOfUser = db.prepare(GROUP_FOR_USER_SQL + 'WHERE m.user_id = ?');
const selectGroupIdsOfUser = db.prepare('SELECT group_id AS groupId FROM memberships WHERE user_id = ?');
const selectGroupByName = db.prepare('SELECT id FROM chat_groups WHERE name = ?');
const selectGroupKind = db.prepare('SELECT id, kind FROM chat_groups WHERE id = ?');
const countMembershipsOfKind = db.prepare(
  'SELECT COUNT(*) AS total FROM memberships m JOIN chat_groups g ON g.id = m.group_id ' +
    'WHERE m.user_id = ? AND g.kind = ?'
);
const countMembersOfGroup = db.prepare('SELECT COUNT(*) AS total FROM memberships WHERE group_id = ?');
const selectMembership = db.prepare('SELECT 1 AS ok FROM memberships WHERE user_id = ? AND group_id = ?');
const insertGroup = db.prepare('INSERT INTO chat_groups (name, created_by, invite_code, kind) VALUES (?, ?, ?, ?)');
const insertMembership = db.prepare(
  'INSERT INTO memberships (user_id, group_id, last_read_id, role) VALUES (?, ?, ' +
    'COALESCE((SELECT MAX(id) FROM messages WHERE group_id = ?), 0), ?)'
);
const selectRole = db.prepare('SELECT role, muted FROM memberships WHERE user_id = ? AND group_id = ?');
const selectManagerRole = db.prepare(
  'SELECT m.role AS role FROM memberships m JOIN chat_groups g ON g.id = m.group_id ' +
    'WHERE m.user_id = ? AND m.group_id = ? AND g.kind = \'group\''
);
const setMemberRole = db.prepare('UPDATE memberships SET role = ?, muted = ? WHERE user_id = ? AND group_id = ?');
const setMemberMuted = db.prepare('UPDATE memberships SET muted = ? WHERE user_id = ? AND group_id = ?');
const selectPendingFrom = db.prepare(
  'SELECT id, recipient_id AS recipientId FROM invitations WHERE sender_id = ? AND group_id = ? AND status = \'pending\''
);
const cancelPendingFrom = db.prepare(
  'UPDATE invitations SET status = \'cancelled\', responded_at = ? WHERE sender_id = ? AND group_id = ? AND status = \'pending\''
);
const selectOwnedGroups = db.prepare(
  'SELECT g.id AS id, g.name AS name, (SELECT COUNT(*) FROM memberships WHERE group_id = g.id) AS total ' +
    'FROM chat_groups g JOIN memberships m ON m.group_id = g.id ' +
    'WHERE m.user_id = ? AND m.role = \'owner\' AND g.kind = \'group\''
);
const reassignMessages = db.prepare(
  'UPDATE messages SET user_id = ? WHERE user_id = ? AND group_id IN (SELECT id FROM chat_groups WHERE kind = \'group\')'
);
const deleteMembership = db.prepare('DELETE FROM memberships WHERE user_id = ? AND group_id = ?');
const deleteGroup = db.prepare('DELETE FROM chat_groups WHERE id = ?');
const insertMessage = db.prepare('INSERT INTO messages (group_id, user_id, content, reply_to_id) VALUES (?, ?, ?, ?)');
const selectMessageFull = db.prepare(MESSAGE_SQL + 'WHERE m.id = ?');
const selectHistory = db.prepare(MESSAGE_SQL + 'WHERE m.group_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?');
const selectReplyTarget = db.prepare('SELECT id, group_id AS groupId, deleted_at AS deletedAt FROM messages WHERE id = ?');
const selectMemberByPseudo = db.prepare(
  'SELECT u.id AS id, u.pseudo AS pseudo FROM memberships m JOIN users u ON u.id = m.user_id ' +
    'WHERE m.group_id = ? AND u.pseudo = ?'
);
const insertMention = db.prepare('INSERT OR IGNORE INTO mentions (message_id, user_id) VALUES (?, ?)');
const deleteMentionsOfMessage = db.prepare('DELETE FROM mentions WHERE message_id = ?');
const selectOwnMessage = db.prepare('SELECT id, group_id AS groupId, user_id AS userId, deleted_at AS deletedAt FROM messages WHERE id = ?');
const markDeleted = db.prepare('UPDATE messages SET content = \'-\', deleted_at = ? WHERE id = ?');
const updateLastRead = db.prepare(
  'UPDATE memberships SET last_read_id = MAX(last_read_id, MIN(?, COALESCE(' +
    '(SELECT MAX(id) FROM messages WHERE group_id = ?), 0))) WHERE user_id = ? AND group_id = ?'
);
const selectMembers = db.prepare(
  'SELECT u.id AS id, u.pseudo AS pseudo, m.role AS role, m.muted AS muted ' +
    'FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ' +
    'ORDER BY CASE m.role WHEN \'owner\' THEN 0 WHEN \'admin\' THEN 1 ELSE 2 END, u.pseudo COLLATE NOCASE LIMIT ?'
);
const searchUsersStatement = db.prepare(
  'SELECT pseudo FROM users WHERE pseudo LIKE ? ESCAPE \'\\\' AND id <> ? ORDER BY pseudo COLLATE NOCASE LIMIT ?'
);
const selectUserByPseudo = db.prepare('SELECT id, pseudo FROM users WHERE pseudo = ?');
const selectUserGroupsKinds = db.prepare(
  'SELECT g.id AS id, g.kind AS kind FROM memberships m JOIN chat_groups g ON g.id = m.group_id WHERE m.user_id = ?'
);
const selectMemberIds = db.prepare('SELECT user_id AS userId FROM memberships WHERE group_id = ?');
const deleteUser = db.prepare('DELETE FROM users WHERE id = ?');

function generateInviteCode() {
  let code = '';
  for (let index = 0; index < config.limits.inviteCodeLength; index += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

function uniqueInviteCode() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateInviteCode();
    if (!selectCodeTaken.get(code)) {
      return code;
    }
  }
  throw new Error('Impossible de generer un code d\'invitation unique.');
}

function isUniqueViolation(err) {
  return Boolean(err && typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed'));
}

function isManager(role) {
  return role === 'owner' || role === 'admin';
}

function toGroup(row) {
  const direct = row.kind === 'direct';
  return {
    id: row.id,
    name: direct ? row.peerPseudo || '' : row.name,
    kind: row.kind,
    role: direct ? 'member' : row.role,
    muted: row.muted === 1,
    // Le code d'invitation n'est transmis qu'au createur et aux administrateurs.
    inviteCode: direct || !isManager(row.role) ? null : row.inviteCode,
    memberCount: row.memberCount,
    unread: row.unread,
    unreadMentions: row.unreadMentions
  };
}

function directName(userA, userB) {
  return 'dm:' + Math.min(userA, userB) + ':' + Math.max(userA, userB);
}

function getGroupForUser(userId, groupId) {
  const row = selectGroupForUser.get(groupId, userId);
  return row ? toGroup(row) : null;
}

const createGroupTransaction = db.transaction((userId, name) => {
  if (countMembershipsOfKind.get(userId, 'group').total >= config.limits.maxGroupsPerUser) {
    return { error: 'limit' };
  }
  if (selectGroupByName.get(name)) {
    return { error: 'name_taken' };
  }
  const result = insertGroup.run(name, userId, uniqueInviteCode(), 'group');
  const groupId = Number(result.lastInsertRowid);
  insertMembership.run(userId, groupId, groupId, 'owner');
  return { group: getGroupForUser(userId, groupId) };
});

const joinGroupTransaction = db.transaction((userId, code) => {
  const found = selectGroupByCode.get(code);
  if (!found) {
    return { error: 'invalid_code' };
  }
  if (selectMembership.get(userId, found.id)) {
    return { group: getGroupForUser(userId, found.id), alreadyMember: true };
  }
  if (countMembershipsOfKind.get(userId, 'group').total >= config.limits.maxGroupsPerUser) {
    return { error: 'limit' };
  }
  insertMembership.run(userId, found.id, found.id, 'member');
  return { group: getGroupForUser(userId, found.id), alreadyMember: false };
});

const leaveGroupTransaction = db.transaction((userId, groupId) => {
  const group = selectGroupKind.get(groupId);
  if (!group || !selectMembership.get(userId, groupId)) {
    return { error: 'not_member' };
  }
  if (group.kind === 'direct') {
    return { error: 'direct' };
  }
  const membership = selectRole.get(userId, groupId);
  if (membership.role === 'owner' && countMembersOfGroup.get(groupId).total > 1) {
    return { error: 'owner' };
  }
  const cancelled = cancelPending(userId, groupId);
  deleteMembership.run(userId, groupId);
  const remaining = countMembersOfGroup.get(groupId).total;
  if (remaining === 0) {
    deleteGroup.run(groupId);
  }
  return { deleted: remaining === 0, memberCount: remaining, cancelled };
});

const createDirectTransaction = db.transaction((userA, userB) => {
  const name = directName(userA, userB);
  const existing = selectGroupByName.get(name);
  if (existing) {
    return { groupId: existing.id, created: false };
  }
  if (
    countMembershipsOfKind.get(userA, 'direct').total >= config.limits.maxDirectPerUser ||
    countMembershipsOfKind.get(userB, 'direct').total >= config.limits.maxDirectPerUser
  ) {
    return { error: 'limit' };
  }
  const result = insertGroup.run(name, null, uniqueInviteCode(), 'direct');
  const groupId = Number(result.lastInsertRowid);
  insertMembership.run(userA, groupId, groupId, 'member');
  insertMembership.run(userB, groupId, groupId, 'member');
  return { groupId, created: true };
});

const addMessageTransaction = db.transaction((groupId, userId, content, replyToId) => {
  if (replyToId) {
    const target = selectReplyTarget.get(replyToId);
    if (!target || target.groupId !== groupId || target.deletedAt) {
      return { error: 'invalid_reply' };
    }
  }
  const result = insertMessage.run(groupId, userId, content, replyToId || null);
  const messageId = Number(result.lastInsertRowid);
  // Seuls les membres du groupe peuvent etre cites : un pseudo inconnu reste du texte simple.
  for (const pseudo of extractMentions(content)) {
    const member = selectMemberByPseudo.get(groupId, pseudo);
    if (member && member.id !== userId) {
      insertMention.run(messageId, member.id);
    }
  }
  return { id: messageId };
});

const deleteMessageTransaction = db.transaction((userId, messageId) => {
  const message = selectOwnMessage.get(messageId);
  if (!message || message.userId !== userId || message.deletedAt || !selectMembership.get(userId, message.groupId)) {
    return { error: 'not_found' };
  }
  markDeleted.run(new Date().toISOString(), messageId);
  deleteMentionsOfMessage.run(messageId);
  return { groupId: message.groupId };
});

const deleteAccountTransaction = db.transaction((userId) => {
  const blocking = selectOwnedGroups.all(userId).filter((group) => group.total > 1);
  if (blocking.length > 0) {
    return { error: 'owner', groups: blocking.map((group) => group.name) };
  }
  const groups = selectUserGroupsKinds.all(userId);
  const peers = [];
  for (const group of groups) {
    if (group.kind === 'direct') {
      for (const row of selectMemberIds.all(group.id)) {
        if (row.userId !== userId) {
          peers.push({ userId: row.userId, groupId: group.id });
        }
      }
    }
  }
  // Les messages de groupe sont conserves : ils sont rattaches au compte de substitution.
  reassignMessages.run(deletedUserId(), userId);
  deleteUser.run(userId);
  const updated = [];
  for (const group of groups) {
    if (group.kind === 'direct') {
      deleteGroup.run(group.id);
      continue;
    }
    const remaining = countMembersOfGroup.get(group.id).total;
    if (remaining === 0) {
      deleteGroup.run(group.id);
    } else {
      updated.push({ groupId: group.id, memberCount: remaining });
    }
  }
  return { removedDirect: peers, updatedGroups: updated };
});

function cancelPending(senderId, groupId) {
  const pending = selectPendingFrom.all(senderId, groupId).map((row) => ({ id: row.id, recipientId: row.recipientId }));
  if (pending.length > 0) {
    cancelPendingFrom.run(new Date().toISOString(), senderId, groupId);
  }
  return pending;
}

function deletedUserId() {
  return selectUserByPseudo.get(DELETED_PSEUDO).id;
}

function resolveModeration(actorId, groupId, targetId) {
  const group = selectGroupKind.get(groupId);
  const actor = selectRole.get(actorId, groupId);
  if (!group || group.kind !== 'group' || !actor) {
    return { error: 'not_found' };
  }
  if (!isManager(actor.role)) {
    return { error: 'forbidden' };
  }
  if (actorId === targetId) {
    return { error: 'self' };
  }
  const target = selectRole.get(targetId, groupId);
  if (!target) {
    return { error: 'target_not_found' };
  }
  if (target.role === 'owner' || (actor.role === 'admin' && target.role !== 'member')) {
    return { error: 'forbidden' };
  }
  return { actor, target };
}

const removeMemberTransaction = db.transaction((actorId, groupId, targetId) => {
  const check = resolveModeration(actorId, groupId, targetId);
  if (check.error) {
    return check;
  }
  const cancelled = cancelPending(targetId, groupId);
  deleteMembership.run(targetId, groupId);
  return { memberCount: countMembersOfGroup.get(groupId).total, cancelled };
});

const setMutedTransaction = db.transaction((actorId, groupId, targetId, muted) => {
  const check = resolveModeration(actorId, groupId, targetId);
  if (check.error) {
    return check;
  }
  setMemberMuted.run(muted ? 1 : 0, targetId, groupId);
  return {};
});

const setRoleTransaction = db.transaction((actorId, groupId, targetId, role) => {
  const actor = selectRole.get(actorId, groupId);
  const group = selectGroupKind.get(groupId);
  if (!group || group.kind !== 'group' || !actor) {
    return { error: 'not_found' };
  }
  if (actor.role !== 'owner') {
    return { error: 'forbidden' };
  }
  if (actorId === targetId) {
    return { error: 'self' };
  }
  const target = selectRole.get(targetId, groupId);
  if (!target) {
    return { error: 'target_not_found' };
  }
  const cancelled = role === 'member' ? cancelPending(targetId, groupId) : [];
  setMemberRole.run(role, role === 'admin' ? 0 : target.muted, targetId, groupId);
  return { cancelled };
});

const transferTransaction = db.transaction((actorId, groupId, targetId) => {
  const actor = selectRole.get(actorId, groupId);
  const group = selectGroupKind.get(groupId);
  if (!group || group.kind !== 'group' || !actor) {
    return { error: 'not_found' };
  }
  if (actor.role !== 'owner') {
    return { error: 'forbidden' };
  }
  if (actorId === targetId) {
    return { error: 'self' };
  }
  if (!selectRole.get(targetId, groupId)) {
    return { error: 'target_not_found' };
  }
  setMemberRole.run('admin', 0, actorId, groupId);
  setMemberRole.run('owner', 0, targetId, groupId);
  return {};
});

function createGroup(userId, name) {
  try {
    return createGroupTransaction(userId, name);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return { error: 'name_taken' };
    }
    throw err;
  }
}

function joinGroup(userId, code) {
  return joinGroupTransaction(userId, code);
}

function leaveGroup(userId, groupId) {
  return leaveGroupTransaction(userId, groupId);
}

function createDirect(userA, userB) {
  return createDirectTransaction(userA, userB);
}

function findDirectGroupId(userA, userB) {
  const row = selectGroupByName.get(directName(userA, userB));
  return row ? row.id : null;
}

function listGroups(userId) {
  return selectGroupsOfUser
    .all(userId)
    .map(toGroup)
    .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
}

function listGroupIds(userId) {
  return selectGroupIdsOfUser.all(userId).map((row) => row.groupId);
}

function isMember(userId, groupId) {
  return Boolean(selectMembership.get(userId, groupId));
}

function groupMemberCount(groupId) {
  return countMembersOfGroup.get(groupId).total;
}

function authorStatus(row) {
  if (row.authorPseudo === DELETED_PSEUDO) {
    return 'deleted';
  }
  return row.authorMember ? 'member' : 'former';
}

function toMessage(row) {
  const replyDeleted = row.replyId !== null && row.replyDeletedAt !== null;
  return {
    id: row.id,
    groupId: row.groupId,
    content: row.content,
    createdAt: row.createdAt,
    deleted: row.deletedAt !== null,
    author: { id: row.authorId, pseudo: row.authorPseudo, status: authorStatus(row) },
    replyTo:
      row.replyId === null
        ? null
        : {
            id: row.replyId,
            authorPseudo: row.replyPseudo || '',
            deleted: replyDeleted,
            excerpt: Array.from(row.replyContent || '').slice(0, config.limits.replyExcerpt).join('')
          },
    mentions: row.mentionList ? row.mentionList.split(',') : []
  };
}

function addMessage(groupId, userId, content, replyToId) {
  const result = addMessageTransaction(groupId, userId, content, replyToId || null);
  if (result.error) {
    return result;
  }
  return toMessage(selectMessageFull.get(result.id));
}

function listMessages(groupId, before) {
  const pageSize = config.limits.historyPageSize;
  const rows = selectHistory.all(groupId, before || Number.MAX_SAFE_INTEGER, pageSize + 1);
  return {
    messages: rows.slice(0, pageSize).reverse().map(toMessage),
    hasMore: rows.length > pageSize
  };
}

function deleteMessage(userId, messageId) {
  return deleteMessageTransaction(userId, messageId);
}

function markRead(userId, groupId, upTo) {
  const result = updateLastRead.run(upTo, groupId, userId, groupId);
  if (result.changes === 0) {
    return { error: 'not_member' };
  }
  const group = getGroupForUser(userId, groupId);
  return { unread: group.unread, unreadMentions: group.unreadMentions };
}

function listMembers(groupId, viewerId) {
  const viewer = selectRole.get(viewerId, groupId);
  const showMuted = Boolean(viewer && isManager(viewer.role));
  return selectMembers.all(groupId, config.limits.membersListMax).map((row) => ({
    id: row.id,
    pseudo: row.pseudo,
    role: row.role,
    muted: showMuted && row.muted === 1
  }));
}

function canWrite(userId, groupId) {
  const membership = selectRole.get(userId, groupId);
  return Boolean(membership && membership.muted === 0);
}

function canInvite(userId, groupId) {
  const row = selectManagerRole.get(userId, groupId);
  return Boolean(row && isManager(row.role));
}

function removeMember(actorId, groupId, targetId) {
  return removeMemberTransaction(actorId, groupId, targetId);
}

function setMuted(actorId, groupId, targetId, muted) {
  return setMutedTransaction(actorId, groupId, targetId, muted);
}

function setRole(actorId, groupId, targetId, role) {
  return setRoleTransaction(actorId, groupId, targetId, role);
}

function transferOwnership(actorId, groupId, targetId) {
  return transferTransaction(actorId, groupId, targetId);
}

function searchUsers(userId, query) {
  return searchUsersStatement
    .all(escapeLike(query) + '%', userId, config.limits.searchResults)
    .map((row) => row.pseudo);
}

function findUserByPseudo(pseudo) {
  return selectUserByPseudo.get(pseudo) || null;
}

function deleteAccount(userId) {
  return deleteAccountTransaction(userId);
}

module.exports = {
  createGroup,
  joinGroup,
  leaveGroup,
  createDirect,
  findDirectGroupId,
  getGroupForUser,
  listGroups,
  listGroupIds,
  isMember,
  groupMemberCount,
  addMessage,
  listMessages,
  deleteMessage,
  markRead,
  listMembers,
  canWrite,
  canInvite,
  removeMember,
  setMuted,
  setRole,
  transferOwnership,
  searchUsers,
  findUserByPseudo,
  deleteAccount
};
