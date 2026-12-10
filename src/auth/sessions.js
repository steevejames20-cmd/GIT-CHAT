'use strict';

const crypto = require('crypto');
const { parseCookies } = require('./cookies');
const db = require('../db');
const config = require('../config');

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

const insertSession = db.prepare(
  'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
);
const selectUser = db.prepare(
  'SELECT u.id AS id, u.pseudo AS pseudo FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
);
const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
const deleteExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

const cookieOptions = Object.freeze({
  httpOnly: true,
  sameSite: 'strict',
  secure: config.secureCookies,
  path: '/'
});

function hashToken(token) {
  return crypto.createHmac('sha256', config.sessionSecret).update(token).digest('hex');
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + config.sessionMaxAgeMs).toISOString();
  insertSession.run(hashToken(token), userId, expiresAt);
  return token;
}

function findUserByToken(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    return null;
  }
  const row = selectUser.get(hashToken(token), new Date().toISOString());
  return row ? { id: row.id, pseudo: row.pseudo } : null;
}

function destroySession(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    return;
  }
  deleteSession.run(hashToken(token));
}

function readToken(cookieHeader) {
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return null;
  }
  const value = parseCookies(cookieHeader)[config.cookieName];
  return typeof value === 'string' ? value : null;
}

function sessionRoom(token) {
  return 'session:' + hashToken(token);
}

function purgeExpired() {
  deleteExpired.run(new Date().toISOString());
}

purgeExpired();
setInterval(purgeExpired, 60 * 60 * 1000).unref();

module.exports = {
  cookieOptions,
  createSession,
  findUserByToken,
  destroySession,
  readToken,
  sessionRoom,
  purgeExpired
};
