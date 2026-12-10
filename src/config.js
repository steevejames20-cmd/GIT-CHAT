'use strict';

// Configuration validee au demarrage : le serveur refuse de demarrer si elle est invalide.

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const nodeEnv = process.env.NODE_ENV || 'development';
const port = Number.parseInt(process.env.PORT || '3000', 10);
const sessionSecret = process.env.SESSION_SECRET || '';
const sessionMaxAgeHours = Number.parseInt(process.env.SESSION_MAX_AGE_HOURS || '24', 10);
const dbPath = path.resolve(__dirname, '..', process.env.DB_PATH || './data/chat.db');
const tlsCertPath = process.env.TLS_CERT_PATH ? path.resolve(process.env.TLS_CERT_PATH) : '';
const tlsKeyPath = process.env.TLS_KEY_PATH ? path.resolve(process.env.TLS_KEY_PATH) : '';
const trustProxyValue =
  process.env.TRUST_PROXY === undefined ? (nodeEnv === 'production' ? '1' : '0') : process.env.TRUST_PROXY;

const errors = [];

if (!['development', 'production', 'test'].includes(nodeEnv)) {
  errors.push('NODE_ENV doit valoir development, production ou test.');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  errors.push('PORT doit etre un entier compris entre 1 et 65535.');
}
if (sessionSecret.length < 32 || sessionSecret.startsWith('remplacer_par')) {
  errors.push('SESSION_SECRET doit etre une valeur aleatoire d\'au moins 32 caracteres.');
}
if (!Number.isInteger(sessionMaxAgeHours) || sessionMaxAgeHours < 1 || sessionMaxAgeHours > 720) {
  errors.push('SESSION_MAX_AGE_HOURS doit etre un entier compris entre 1 et 720.');
}

if (Boolean(tlsCertPath) !== Boolean(tlsKeyPath)) {
  errors.push('TLS_CERT_PATH et TLS_KEY_PATH doivent etre definis ensemble.');
} else if (tlsCertPath && (!fs.existsSync(tlsCertPath) || !fs.existsSync(tlsKeyPath))) {
  errors.push('Les fichiers TLS_CERT_PATH et TLS_KEY_PATH doivent exister.');
}
if (!['0', '1'].includes(trustProxyValue)) {
  errors.push('TRUST_PROXY doit valoir 0 ou 1.');
}

if (errors.length > 0) {
  console.error('Configuration invalide :');
  for (const message of errors) {
    console.error('- ' + message);
  }
  process.exit(1);
}

const isProduction = nodeEnv === 'production';
const secureCookies = isProduction || Boolean(tlsCertPath);

module.exports = Object.freeze({
  nodeEnv,
  isProduction,
  port,
  sessionSecret,
  sessionMaxAgeMs: sessionMaxAgeHours * 60 * 60 * 1000,
  secureCookies,
  trustProxy: trustProxyValue === '1',
  tls: tlsCertPath ? Object.freeze({ certPath: tlsCertPath, keyPath: tlsKeyPath }) : null,
  cookieName: secureCookies ? '__Host-sid' : 'sid',
  bcryptCost: 12,
  dbPath,
  limits: Object.freeze({
    pseudoMin: 3,
    pseudoMax: 20,
    passwordMin: 8,
    passwordMaxBytes: 72,
    groupNameMin: 3,
    groupNameMax: 30,
    messageMax: 1000,
    inviteCodeLength: 10,
    maxGroupsPerUser: 20,
    maxSocketsPerUser: 10,
    historyPageSize: 50,
    maxDirectPerUser: 50,
    maxPendingInvitesSent: 30,
    maxMentionsPerMessage: 10,
    searchMin: 3,
    searchResults: 8,
    replyExcerpt: 100,
    membersListMax: 500,
    invitationTtlDays: 30,
    inviteCooldownHours: 24
  }),
  lockout: Object.freeze({
    threshold: 8,
    maxMinutes: 60,
    resetHours: 24
  }),
  rateLimits: Object.freeze({
    loginFailures: Object.freeze({ windowMs: 15 * 60 * 1000, limit: 10 }),
    register: Object.freeze({ windowMs: 60 * 60 * 1000, limit: 20 }),
    createGroup: Object.freeze({ windowMs: 60 * 60 * 1000, limit: 10 }),
    joinFailures: Object.freeze({ windowMs: 15 * 60 * 1000, limit: 10 }),
    message: Object.freeze({ windowMs: 10 * 1000, limit: 10 }),
    typing: Object.freeze({ windowMs: 10 * 1000, limit: 20 }),
    history: Object.freeze({ windowMs: 60 * 1000, limit: 60 }),
    search: Object.freeze({ windowMs: 60 * 1000, limit: 30 }),
    invite: Object.freeze({ windowMs: 60 * 60 * 1000, limit: 30 }),
    deleteMessage: Object.freeze({ windowMs: 60 * 1000, limit: 30 }),
    deleteAccountFailures: Object.freeze({ windowMs: 15 * 60 * 1000, limit: 5 }),
    read: Object.freeze({ windowMs: 10 * 1000, limit: 30 }),
    moderate: Object.freeze({ windowMs: 60 * 1000, limit: 30 })
  })
});
