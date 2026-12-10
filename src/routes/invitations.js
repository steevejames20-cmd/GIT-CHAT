'use strict';

// Invitations par pseudo : envoi, liste, acceptation, refus, annulation.

const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { requireJson } = require('../middleware/security');
const { validatePseudo } = require('../auth/validation');
const { parseId } = require('../chat/validation');
const { getGroupForUser, groupMemberCount } = require('../chat/service');
const invitations = require('../chat/invitations');
const hub = require('../realtime/hub');

const router = express.Router();

const inviteLimiter = rateLimit({
  windowMs: config.rateLimits.invite.windowMs,
  limit: config.rateLimits.invite.limit,
  keyGenerator: (req) => String(req.user.id),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop d\'invitations. Reessayez plus tard.' }
});

const CREATE_ERRORS = {
  unknown_user: [404, 'Membre introuvable.'],
  self: [400, 'Vous ne pouvez pas vous inviter vous-meme.'],
  forbidden: [404, 'Groupe introuvable.'],
  already_member: [409, 'Ce membre fait deja partie du groupe.'],
  duplicate: [409, 'Une invitation est deja en attente.'],
  cooldown: [429, 'Invitation impossible pour le moment.'],
  too_many: [429, 'Trop d\'invitations en attente.']
};

function announceAcceptance(result) {
  const { invitation, groupId } = result;
  for (const userId of [invitation.sender.id, invitation.recipient.id]) {
    hub.joinGroupRoom(userId, groupId);
    const group = getGroupForUser(userId, groupId);
    if (group) {
      hub.emitToUser(userId, 'conversation:added', { group });
    }
  }
  hub.emitToUser(invitation.sender.id, 'invite:update', { id: invitation.id, status: 'accepted' });
  hub.emitToUser(invitation.recipient.id, 'invite:update', { id: invitation.id, status: 'accepted' });
  if (invitation.kind === 'group') {
    hub.emitToGroup(groupId, 'group:members', { groupId, memberCount: groupMemberCount(groupId) });
  }
}

router.use(requireAuth);

router.get('/', (req, res, next) => {
  try {
    res.json(invitations.listInvitations(req.user.id));
  } catch (err) {
    next(err);
  }
});

router.post('/', inviteLimiter, requireJson, (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.kind !== 'direct' && body.kind !== 'group') {
      return res.status(400).json({ error: 'Type d\'invitation invalide.' });
    }
    const pseudo = validatePseudo(body.pseudo);
    if (pseudo.error) {
      return res.status(400).json({ error: pseudo.error });
    }
    let groupId = null;
    if (body.kind === 'group') {
      groupId = parseId(body.groupId);
      if (!groupId) {
        return res.status(400).json({ error: 'Groupe invalide.' });
      }
    }
    const result = invitations.create(req.user.id, { kind: body.kind, pseudo: pseudo.value, groupId });
    if (result.error) {
      const [status, message] = CREATE_ERRORS[result.error] || [400, 'Invitation impossible.'];
      return res.status(status).json({ error: message });
    }
    if (result.existingGroupId) {
      return res.json({ existing: true, group: getGroupForUser(req.user.id, result.existingGroupId) });
    }
    if (result.autoAcceptId) {
      const accepted = invitations.accept(req.user.id, result.autoAcceptId);
      if (accepted.error) {
        return res.status(409).json({ error: 'Invitation impossible pour le moment.' });
      }
      announceAcceptance(accepted);
      return res.json({ accepted: true, group: getGroupForUser(req.user.id, accepted.groupId) });
    }
    hub.emitToUser(result.recipient.id, 'invite:new', { invitation: result.invitation });
    return res.status(201).json({ invitation: result.invitation });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/accept', (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'Invitation invalide.' });
    }
    const result = invitations.accept(req.user.id, id);
    if (result.error === 'limit') {
      return res.status(403).json({ error: 'Nombre maximal de conversations atteint.' });
    }
    if (result.error) {
      return res.status(404).json({ error: 'Invitation introuvable.' });
    }
    announceAcceptance(result);
    return res.json({ group: getGroupForUser(req.user.id, result.groupId) });
  } catch (err) {
    return next(err);
  }
});

function respondRoute(status, notifyKey) {
  return (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!id) {
        return res.status(400).json({ error: 'Invitation invalide.' });
      }
      const result = invitations.respond(req.user.id, id, status);
      if (result.error) {
        return res.status(404).json({ error: 'Invitation introuvable.' });
      }
      hub.emitToUser(result.invitation[notifyKey].id, 'invite:update', { id, status });
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  };
}

router.post('/:id/decline', respondRoute('declined', 'sender'));
router.post('/:id/cancel', respondRoute('cancelled', 'recipient'));

module.exports = router;
