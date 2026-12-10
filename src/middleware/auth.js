'use strict';

const { readToken, findUserByToken } = require('../auth/sessions');

function authenticate(req, res, next) {
  const token = readToken(req.headers.cookie);
  const user = findUserByToken(token);
  req.user = user;
  req.sessionToken = user ? token : null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentification requise.' });
  }
  return next();
}

module.exports = { authenticate, requireAuth };
