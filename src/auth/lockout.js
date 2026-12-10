'use strict';

// Verrouillage progressif par pseudo, en base : il complete la limite par adresse IP.
// Il s'applique de la meme facon a un pseudo inexistant, pour ne pas reveler quels comptes existent.

const db = require('../db');
const config = require('../config');

const select = db.prepare('SELECT failures, locked_until AS lockedUntil, updated_at AS updatedAt FROM login_attempts WHERE pseudo_key = ?');
const upsert = db.prepare(
  'INSERT INTO login_attempts (pseudo_key, failures, locked_until, updated_at) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT (pseudo_key) DO UPDATE SET failures = excluded.failures, ' +
    'locked_until = excluded.locked_until, updated_at = excluded.updated_at'
);
const remove = db.prepare('DELETE FROM login_attempts WHERE pseudo_key = ?');
const purge = db.prepare('DELETE FROM login_attempts WHERE locked_until < ? AND updated_at < ?');

function keyOf(pseudo) {
  return pseudo.toLowerCase().slice(0, 20);
}

function check(pseudo, now = Date.now()) {
  const row = select.get(keyOf(pseudo));
  if (row && row.lockedUntil > now) {
    return { locked: true, retryAfterMinutes: Math.max(1, Math.ceil((row.lockedUntil - now) / 60000)) };
  }
  return { locked: false };
}

function fail(pseudo, now = Date.now()) {
  const key = keyOf(pseudo);
  const row = select.get(key);
  const expired = row && now - row.updatedAt > config.lockout.resetHours * 60 * 60 * 1000;
  const failures = (row && !expired ? row.failures : 0) + 1;
  let lockedUntil = 0;
  if (failures >= config.lockout.threshold) {
    const minutes = Math.min(config.lockout.maxMinutes, 2 ** (failures - config.lockout.threshold));
    lockedUntil = now + minutes * 60 * 1000;
  }
  upsert.run(key, failures, lockedUntil, now);
  return { failures, locked: lockedUntil > now };
}

function clear(pseudo) {
  remove.run(keyOf(pseudo));
}

function purgeOld(now = Date.now()) {
  purge.run(now, now - config.lockout.resetHours * 60 * 60 * 1000);
}

purgeOld();
setInterval(purgeOld, 60 * 60 * 1000).unref();

module.exports = { check, fail, clear, purgeOld };
