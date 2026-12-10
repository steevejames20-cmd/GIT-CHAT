'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { generateSelfSigned, fingerprintFromPem, isValidDnsName } = require('./certificate');

const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

function readOrCreateSecret(filePath, pattern, create) {
  try {
    const value = fs.readFileSync(filePath, 'utf8').trim();
    if (pattern.test(value)) {
      return value;
    }
  } catch (err) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const value = create();
  fs.writeFileSync(filePath, value, { mode: 0o600 });
  return value;
}

// Seuls les noms DNS manquants forcent un renouvellement : les adresses IP changent avec le reseau
// et regenerer le certificat a chaque fois invaliderait l'empreinte deja approuvee par les clients.
function certificateNeedsRenewal(certPath, keyPath, now, requiredDnsNames) {
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    return true;
  }
  try {
    const certificate = new crypto.X509Certificate(fs.readFileSync(certPath));
    if (Date.parse(certificate.validTo) - now < RENEW_BEFORE_MS) {
      return true;
    }
    const present = String(certificate.subjectAltName || '')
      .split(',')
      .map((entry) => entry.trim());
    return requiredDnsNames.some((name) => !present.includes('DNS:' + name));
  } catch (err) {
    return true;
  }
}

function loadOrCreateIdentity(directory, options = {}) {
  const now = options.now === undefined ? Date.now() : options.now;
  fs.mkdirSync(directory, { recursive: true });

  const certPath = path.join(directory, 'cert.pem');
  const keyPath = path.join(directory, 'key.pem');

  const hostId = readOrCreateSecret(path.join(directory, 'host-id'), /^[a-f0-9]{32}$/, () =>
    crypto.randomBytes(16).toString('hex')
  );
  const sessionSecret = readOrCreateSecret(path.join(directory, 'session-secret'), /^[a-f0-9]{96}$/, () =>
    crypto.randomBytes(48).toString('hex')
  );

  const requiredDnsNames = (options.dnsNames || []).filter(isValidDnsName);
  const regenerated = certificateNeedsRenewal(certPath, keyPath, now, requiredDnsNames);
  if (regenerated) {
    const generated = generateSelfSigned({
      dnsNames: options.dnsNames,
      ipAddresses: options.ipAddresses,
      now
    });
    fs.writeFileSync(keyPath, generated.keyPem, { mode: 0o600 });
    fs.writeFileSync(certPath, generated.certPem);
  }

  const fingerprint = fingerprintFromPem(fs.readFileSync(certPath));
  return { hostId, sessionSecret, certPath, keyPath, fingerprint, regenerated };
}

module.exports = { loadOrCreateIdentity };
