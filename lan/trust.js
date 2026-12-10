'use strict';

const fs = require('fs');
const path = require('path');

const KEY_PATTERN = /^([a-f0-9]{32}|manual:\d{1,3}(\.\d{1,3}){3}:\d{1,5})$/;
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;

function createTrustStore(filePath) {
  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (data && typeof data === 'object' && data.hosts && typeof data.hosts === 'object') {
        return data;
      }
    } catch (err) {
      return { hosts: {} };
    }
    return { hosts: {} };
  }

  function write(data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporary = filePath + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2));
    fs.renameSync(temporary, filePath);
  }

  function get(key) {
    if (!KEY_PATTERN.test(key)) {
      return null;
    }
    const hosts = read().hosts;
    if (!Object.prototype.hasOwnProperty.call(hosts, key)) {
      return null;
    }
    const entry = hosts[key];
    if (!entry || typeof entry.fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(entry.fingerprint)) {
      return null;
    }
    return { fingerprint: entry.fingerprint, name: String(entry.name || '') };
  }

  function set(key, entry) {
    if (!KEY_PATTERN.test(key)) {
      throw new Error('Cle d\'hote invalide.');
    }
    if (typeof entry.fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(entry.fingerprint)) {
      throw new Error('Empreinte invalide.');
    }
    const data = read();
    data.hosts[key] = {
      fingerprint: entry.fingerprint,
      name: String(entry.name || '').slice(0, 40),
      trustedAt: new Date().toISOString()
    };
    write(data);
  }

  function remove(key) {
    if (!KEY_PATTERN.test(key)) {
      return;
    }
    const data = read();
    if (Object.prototype.hasOwnProperty.call(data.hosts, key)) {
      delete data.hosts[key];
      write(data);
    }
  }

  return { get, set, remove };
}

module.exports = { createTrustStore };
