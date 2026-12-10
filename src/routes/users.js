'use strict';

// Recherche de membres existants par debut de pseudo.

const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { validateSearchQuery } = require('../chat/validation');
const { searchUsers } = require('../chat/service');

const router = express.Router();

const searchLimiter = rateLimit({
  windowMs: config.rateLimits.search.windowMs,
  limit: config.rateLimits.search.limit,
  keyGenerator: (req) => String(req.user.id),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de recherches. Reessayez dans un instant.' }
});

router.use(requireAuth);

router.get('/search', searchLimiter, (req, res, next) => {
  try {
    const query = validateSearchQuery(req.query.q);
    if (query.error) {
      return res.status(400).json({ error: query.error });
    }
    const users = searchUsers(req.user.id, query.value).map((pseudo) => ({ pseudo }));
    return res.json({ users });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
