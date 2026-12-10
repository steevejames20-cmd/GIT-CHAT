'use strict';

// Routes des groupes et conversations : liste, creation, code d'invitation, historique, membres.

const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { requireJson } = require('../middleware/security');
const { parseId, validateGroupName, normalizeInviteCode } = require('../chat/validation');
const {
  createGroup,
  joinGroup,
  leaveGroup,
  listGroups,
  listMessages,
  listMembers,
  isMember,
  getGroupForUser,
  groupMemberCount,
  removeMember,
  setRole,
  setMuted,
  transferOwnership
} = require('../chat/service');
const hub = require('../realtime/hub');

const router = express.Router();

const byUser = (req) => String(req.user.id);

const moderateLimiter = rateLimit({
  windowMs: config.rateLimits.moderate.windowMs,
  limit: config.rateLimits.moderate.limit,
  keyGenerator: byUser,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop d\'actions. Reessayez dans un instant.' }
});

const MODERATION_ERRORS = {
  not_found: [404, 'Groupe introuvable.'],
  forbidden: [403, 'Action non autorisee.'],
  self: [400, 'Action impossible sur votre propre compte.'],
  target_not_found: [404, 'Membre introuvable.']
};

function rejectModeration(res, error) {
  const [status, message] = MODERATION_ERRORS[error] || [400, 'Action impossible.'];
  return res.status(status).json({ error: message });
}

function announceMembers(groupId) {
  hub.emitToGroup(groupId, 'group:members', { groupId, memberCount: groupMemberCount(groupId) });
}

function refreshUser(userId, groupId) {
  const group = getGroupForUser(userId, groupId);
  if (group) {
    hub.emitToUser(userId, 'conversation:updated', { group });
  }
}

function notifyCancelled(cancelled) {
  for (const item of cancelled || []) {
    hub.emitToUser(item.recipientId, 'invite:update', { id: item.id, status: 'cancelled' });
  }
}

const createLimiter = rateLimit({
  windowMs: config.rateLimits.createGroup.windowMs,
  limit: config.rateLimits.createGroup.limit,
  keyGenerator: byUser,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de groupes crees. Reessayez plus tard.' }
});

const joinLimiter = rateLimit({
  windowMs: config.rateLimits.joinFailures.windowMs,
  limit: config.rateLimits.joinFailures.limit,
  keyGenerator: byUser,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Reessayez plus tard.' }
});

const historyLimiter = rateLimit({
  windowMs: config.rateLimits.history.windowMs,
  limit: config.rateLimits.history.limit,
  keyGenerator: byUser,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de requetes. Reessayez dans un instant.' }
});

const limitMessage = 'Nombre maximal de groupes atteint (' + config.limits.maxGroupsPerUser + ').';

router.use(requireAuth);

router.get('/', (req, res, next) => {
  try {
    res.json({ groups: listGroups(req.user.id) });
  } catch (err) {
    next(err);
  }
});

router.post('/', createLimiter, requireJson, (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const name = validateGroupName(body.name);
    if (name.error) {
      return res.status(400).json({ error: name.error });
    }
    const result = createGroup(req.user.id, name.value);
    if (result.error === 'limit') {
      return res.status(403).json({ error: limitMessage });
    }
    if (result.error === 'name_taken') {
      return res.status(409).json({ error: 'Ce nom de groupe existe deja.' });
    }
    hub.joinGroupRoom(req.user.id, result.group.id);
    return res.status(201).json({ group: result.group });
  } catch (err) {
    return next(err);
  }
});

router.post('/join', joinLimiter, requireJson, (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const code = normalizeInviteCode(body.code);
    if (code.error) {
      return res.status(400).json({ error: code.error });
    }
    const result = joinGroup(req.user.id, code.value);
    if (result.error === 'invalid_code') {
      return res.status(404).json({ error: 'Code invalide.' });
    }
    if (result.error === 'limit') {
      return res.status(403).json({ error: limitMessage });
    }
    hub.joinGroupRoom(req.user.id, result.group.id);
    if (!result.alreadyMember) {
      hub.emitToGroup(result.group.id, 'group:members', {
        groupId: result.group.id,
        memberCount: result.group.memberCount
      });
    }
    return res.status(result.alreadyMember ? 200 : 201).json({
      group: result.group,
      alreadyMember: result.alreadyMember
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/messages', historyLimiter, (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    if (!groupId) {
      return res.status(400).json({ error: 'Groupe invalide.' });
    }
    let before = null;
    if (req.query.before !== undefined) {
      before = parseId(req.query.before);
      if (!before) {
        return res.status(400).json({ error: 'Parametre invalide.' });
      }
    }
    if (!isMember(req.user.id, groupId)) {
      return res.status(404).json({ error: 'Groupe introuvable.' });
    }
    return res.json(listMessages(groupId, before));
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/members', historyLimiter, (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    if (!groupId) {
      return res.status(400).json({ error: 'Groupe invalide.' });
    }
    if (!isMember(req.user.id, groupId)) {
      return res.status(404).json({ error: 'Groupe introuvable.' });
    }
    return res.json({ members: listMembers(groupId, req.user.id) });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/leave', (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    if (!groupId) {
      return res.status(400).json({ error: 'Groupe invalide.' });
    }
    const result = leaveGroup(req.user.id, groupId);
    if (result.error === 'direct') {
      return res.status(400).json({ error: 'Une conversation privee ne peut pas etre quittee.' });
    }
    if (result.error === 'owner') {
      return res.status(409).json({ error: 'Designez d\'abord un successeur avant de quitter le groupe.' });
    }
    if (result.error) {
      return res.status(404).json({ error: 'Groupe introuvable.' });
    }
    hub.leaveGroupRoom(req.user.id, groupId);
    notifyCancelled(result.cancelled);
    if (!result.deleted) {
      hub.emitToGroup(groupId, 'group:members', { groupId, memberCount: result.memberCount });
    }
    return res.json({ deleted: result.deleted });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id/members/:userId', moderateLimiter, (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    const targetId = parseId(req.params.userId);
    if (!groupId || !targetId) {
      return res.status(400).json({ error: 'Requete invalide.' });
    }
    const result = removeMember(req.user.id, groupId, targetId);
    if (result.error) {
      return rejectModeration(res, result.error);
    }
    hub.leaveGroupRoom(targetId, groupId);
    hub.emitToUser(targetId, 'conversation:removed', { groupId, reason: 'removed' });
    notifyCancelled(result.cancelled);
    announceMembers(groupId);
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

router.put('/:id/members/:userId/role', moderateLimiter, requireJson, (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    const targetId = parseId(req.params.userId);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!groupId || !targetId || (body.role !== 'admin' && body.role !== 'member')) {
      return res.status(400).json({ error: 'Requete invalide.' });
    }
    const result = setRole(req.user.id, groupId, targetId, body.role);
    if (result.error) {
      return rejectModeration(res, result.error);
    }
    refreshUser(targetId, groupId);
    notifyCancelled(result.cancelled);
    announceMembers(groupId);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

router.put('/:id/members/:userId/mute', moderateLimiter, requireJson, (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    const targetId = parseId(req.params.userId);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!groupId || !targetId || typeof body.muted !== 'boolean') {
      return res.status(400).json({ error: 'Requete invalide.' });
    }
    const result = setMuted(req.user.id, groupId, targetId, body.muted);
    if (result.error) {
      return rejectModeration(res, result.error);
    }
    refreshUser(targetId, groupId);
    announceMembers(groupId);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/transfer', moderateLimiter, requireJson, (req, res, next) => {
  try {
    const groupId = parseId(req.params.id);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const targetId = parseId(body.userId);
    if (!groupId || !targetId) {
      return res.status(400).json({ error: 'Requete invalide.' });
    }
    const result = transferOwnership(req.user.id, groupId, targetId);
    if (result.error) {
      return rejectModeration(res, result.error);
    }
    refreshUser(req.user.id, groupId);
    refreshUser(targetId, groupId);
    announceMembers(groupId);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
