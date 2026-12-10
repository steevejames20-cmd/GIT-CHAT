'use strict';

// Suppression de ses propres messages.

const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { parseId } = require('../chat/validation');
const { deleteMessage } = require('../chat/service');
const hub = require('../realtime/hub');

const router = express.Router();

const deleteLimiter = rateLimit({
  windowMs: config.rateLimits.deleteMessage.windowMs,
  limit: config.rateLimits.deleteMessage.limit,
  keyGenerator: (req) => String(req.user.id),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de suppressions. Reessayez dans un instant.' }
});

router.use(requireAuth);

router.delete('/:id', deleteLimiter, (req, res, next) => {
  try {
    const messageId = parseId(req.params.id);
    if (!messageId) {
      return res.status(400).json({ error: 'Message invalide.' });
    }
    const result = deleteMessage(req.user.id, messageId);
    if (result.error) {
      return res.status(404).json({ error: 'Message introuvable.' });
    }
    hub.emitToGroup(result.groupId, 'message:deleted', { id: messageId, groupId: result.groupId });
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
