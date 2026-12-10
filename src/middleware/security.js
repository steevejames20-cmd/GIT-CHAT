'use strict';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function sameOrigin(req, res, next) {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }
  const origin = req.get('origin');
  const host = req.get('host');
  if (!origin || !host) {
    return res.status(403).json({ error: 'Origine de la requete non autorisee.' });
  }
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch (err) {
    return res.status(403).json({ error: 'Origine de la requete non autorisee.' });
  }
  const encrypted = Boolean(req.socket && req.socket.encrypted);
  if (originUrl.host !== host || (encrypted && originUrl.protocol !== 'https:')) {
    return res.status(403).json({ error: 'Origine de la requete non autorisee.' });
  }
  return next();
}

function requireJson(req, res, next) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Le contenu doit etre au format JSON.' });
  }
  return next();
}

function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

module.exports = { sameOrigin, requireJson, noStore };
