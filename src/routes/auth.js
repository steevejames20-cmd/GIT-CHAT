'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const config = require('../config');
const { validatePseudo, validatePassword } = require('../auth/validation');
const { hashPassword, verifyPassword } = require('../auth/passwords');
const { createSession, destroySession, cookieOptions } = require('../auth/sessions');
const lockout = require('../auth/lockout');
const { deleteAccount } = require('../chat/service');
const { requireAuth } = require('../middleware/auth');
const { requireJson } = require('../middleware/security');
const hub = require('../realtime/hub');

const router = express.Router();

const insertUser = db.prepare('INSERT INTO users (pseudo, password_hash) VALUES (?, ?)');
const findUser = db.prepare('SELECT id, pseudo, password_hash FROM users WHERE pseudo = ?');
const findPasswordHash = db.prepare('SELECT password_hash AS hash FROM users WHERE id = ?');

const PSEUDO_FORMAT = /^[A-Za-z0-9_-]{3,20}$/;

const loginLimiter = rateLimit({
  windowMs: config.rateLimits.loginFailures.windowMs,
  limit: config.rateLimits.loginFailures.limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Trop de tentatives. Reessayez plus tard.' }
});

const registerLimiter = rateLimit({
  windowMs: config.rateLimits.register.windowMs,
  limit: config.rateLimits.register.limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de creations de compte. Reessayez plus tard.' }
});

const deleteAccountLimiter = rateLimit({
  windowMs: config.rateLimits.deleteAccountFailures.windowMs,
  limit: config.rateLimits.deleteAccountFailures.limit,
  keyGenerator: (req) => String(req.user.id),
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Trop de tentatives. Reessayez plus tard.' }
});

function startSession(req, res, user) {
  if (req.sessionToken) {
    hub.disconnectSession(req.sessionToken);
    destroySession(req.sessionToken);
  }
  const token = createSession(user.id);
  res.cookie(config.cookieName, token, cookieOptions);
}

router.post('/register', registerLimiter, requireJson, async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const pseudo = validatePseudo(body.pseudo);
    if (pseudo.error) {
      return res.status(400).json({ error: pseudo.error });
    }
    const password = validatePassword(body.password);
    if (password.error) {
      return res.status(400).json({ error: password.error });
    }
    if (password.value.toLowerCase() === pseudo.value.toLowerCase()) {
      return res.status(400).json({ error: 'Le mot de passe ne doit pas etre identique au pseudo.' });
    }

    const hash = await hashPassword(password.value);

    let result;
    try {
      result = insertUser.run(pseudo.value, hash);
    } catch (err) {
      if (err && err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return res.status(409).json({ error: 'Ce pseudo est deja utilise.' });
      }
      throw err;
    }

    const user = { id: Number(result.lastInsertRowid), pseudo: pseudo.value };
    startSession(req, res, user);
    return res.status(201).json({ user });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', loginLimiter, requireJson, async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const pseudo = typeof body.pseudo === 'string' ? body.pseudo.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const failure = { error: 'Pseudo ou mot de passe incorrect.' };

    if (
      pseudo.length === 0 ||
      pseudo.length > config.limits.pseudoMax ||
      password.length === 0 ||
      Buffer.byteLength(password, 'utf8') > config.limits.passwordMaxBytes
    ) {
      return res.status(401).json(failure);
    }

    const lock = lockout.check(pseudo);
    if (lock.locked) {
      return res.status(429).json({
        error: 'Compte temporairement verrouille. Reessayez dans ' + lock.retryAfterMinutes + ' minute(s).'
      });
    }

    const user = PSEUDO_FORMAT.test(pseudo) ? findUser.get(pseudo) : undefined;
    const valid = await verifyPassword(password, user ? user.password_hash : null);
    if (!user || !valid) {
      lockout.fail(pseudo);
      return res.status(401).json(failure);
    }
    lockout.clear(pseudo);

    startSession(req, res, user);
    return res.json({ user: { id: user.id, pseudo: user.pseudo } });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', (req, res) => {
  if (req.sessionToken) {
    hub.disconnectSession(req.sessionToken);
    destroySession(req.sessionToken);
  }
  res.clearCookie(config.cookieName, cookieOptions);
  res.status(204).end();
});

router.delete('/account', requireAuth, deleteAccountLimiter, requireJson, async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length === 0 || Buffer.byteLength(password, 'utf8') > config.limits.passwordMaxBytes) {
      return res.status(403).json({ error: 'Mot de passe incorrect.' });
    }
    const record = findPasswordHash.get(req.user.id);
    const valid = await verifyPassword(password, record ? record.hash : null);
    if (!valid) {
      return res.status(403).json({ error: 'Mot de passe incorrect.' });
    }
    const result = deleteAccount(req.user.id);
    if (result.error === 'owner') {
      return res.status(409).json({
        error: 'Designez d\'abord un successeur dans : ' + result.groups.join(', ') + '.'
      });
    }
    hub.disconnectUser(req.user.id);
    for (const peer of result.removedDirect) {
      hub.emitToUser(peer.userId, 'conversation:removed', { groupId: peer.groupId });
    }
    for (const group of result.updatedGroups) {
      hub.emitToGroup(group.groupId, 'group:members', group);
    }
    res.clearCookie(config.cookieName, cookieOptions);
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
