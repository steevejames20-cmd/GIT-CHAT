'use strict';

const crypto = require('crypto');
const net = require('net');

const DNS_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function derLength(length) {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const bytes = [];
  let value = length;
  while (value > 0) {
    bytes.unshift(value % 256);
    value = Math.floor(value / 256);
  }
  return Buffer.from([0x80 | bytes.length].concat(bytes));
}

function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function seq(...parts) {
  return tlv(0x30, ...parts);
}

function set(...parts) {
  return tlv(0x31, ...parts);
}

function oid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const bytes = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk = [arc % 128];
    let rest = Math.floor(arc / 128);
    while (rest > 0) {
      chunk.unshift((rest % 128) | 0x80);
      rest = Math.floor(rest / 128);
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function integer(buffer) {
  let value = buffer;
  while (value.length > 1 && value[0] === 0 && !(value[1] & 0x80)) {
    value = value.subarray(1);
  }
  if (value[0] & 0x80) {
    value = Buffer.concat([Buffer.from([0]), value]);
  }
  return tlv(0x02, value);
}

function pad(number, width = 2) {
  return String(number).padStart(width, '0');
}

function derTime(date) {
  const year = date.getUTCFullYear();
  const rest =
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  if (year >= 1950 && year < 2050) {
    return tlv(0x17, Buffer.from(pad(year % 100) + rest, 'ascii'));
  }
  return tlv(0x18, Buffer.from(pad(year, 4) + rest, 'ascii'));
}

function extension(id, critical, value) {
  const parts = [oid(id)];
  if (critical) {
    parts.push(tlv(0x01, Buffer.from([0xff])));
  }
  parts.push(tlv(0x04, value));
  return seq(...parts);
}

function alternativeNames(dnsNames, ipAddresses) {
  const entries = [];
  for (const name of dnsNames) {
    entries.push(tlv(0x82, Buffer.from(name, 'ascii')));
  }
  for (const address of ipAddresses) {
    entries.push(tlv(0x87, Buffer.from(address.split('.').map(Number))));
  }
  return seq(...entries);
}

function toPem(der, label) {
  const lines = der.toString('base64').match(/.{1,64}/g).join('\n');
  return '-----BEGIN ' + label + '-----\n' + lines + '\n-----END ' + label + '-----\n';
}

function unique(values) {
  return Array.from(new Set(values));
}

function fingerprintFromDer(der) {
  return crypto.createHash('sha256').update(der).digest('hex');
}

function fingerprintFromPem(pem) {
  return fingerprintFromDer(new crypto.X509Certificate(pem).raw);
}

function formatFingerprint(hex) {
  const groups = hex.toUpperCase().match(/.{1,4}/g) || [];
  return groups.slice(0, 8).join(' ') + '\n' + groups.slice(8).join(' ');
}

function generateSelfSigned(options = {}) {
  const commonName = options.commonName || 'Chat GIT Local';
  const days = options.days || 730;
  const now = options.now === undefined ? Date.now() : options.now;
  const dnsNames = unique(['localhost'].concat(options.dnsNames || []).filter((name) => DNS_PATTERN.test(name)));
  const ipAddresses = unique(['127.0.0.1'].concat(options.ipAddresses || []).filter((address) => net.isIPv4(address)));

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });

  const signatureAlgorithm = seq(oid('1.2.840.10045.4.3.2'));
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(commonName, 'utf8')))));
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const notBefore = new Date(now - DAY_MS);
  const notAfter = new Date(now + days * DAY_MS);

  const extensions = seq(
    extension('2.5.29.19', true, seq()),
    extension('2.5.29.15', true, tlv(0x03, Buffer.from([7, 0x80]))),
    extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),
    extension('2.5.29.17', false, alternativeNames(dnsNames, ipAddresses))
  );

  const tbs = seq(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    signatureAlgorithm,
    name,
    seq(derTime(notBefore), derTime(notAfter)),
    name,
    spki,
    tlv(0xa3, extensions)
  );

  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, signatureAlgorithm, tlv(0x03, Buffer.from([0]), signature));

  return {
    certPem: toPem(der, 'CERTIFICATE'),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    fingerprint: fingerprintFromDer(der),
    validTo: notAfter.toISOString()
  };
}

function isValidDnsName(name) {
  return typeof name === 'string' && DNS_PATTERN.test(name);
}

module.exports = { isValidDnsName, generateSelfSigned, fingerprintFromDer, fingerprintFromPem, formatFingerprint };
