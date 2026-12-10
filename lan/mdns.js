'use strict';

// Publication mDNS : rend le serveur joignable par une adresse lisible (nom.local) en plus de son adresse IP.

function sanitizeLabel(value) {
  const label = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return label || 'chat-git';
}

function localNameFor(hostname) {
  return sanitizeLabel(hostname) + '.local';
}

function defaultFactory() {
  const { Bonjour } = require('bonjour-service');
  return new Bonjour();
}

function createMdnsPublisher(options) {
  const name = localNameFor(options.hostname);
  const factory = options.factory || defaultFactory;
  let instance = null;
  try {
    instance = factory();
    instance.publish({
      name: 'Chat GIT ' + sanitizeLabel(options.hostname),
      type: 'https',
      port: options.port,
      host: name,
      txt: { app: 'chat-git' }
    });
  } catch (err) {
    if (instance && typeof instance.destroy === 'function') {
      try {
        instance.destroy();
      } catch (destroyError) {
        instance = null;
      }
    }
    return { name, active: false, error: String(err && err.message ? err.message : err), stop() {} };
  }

  let stopped = false;
  return {
    name,
    active: true,
    error: '',
    stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      try {
        instance.unpublishAll(() => instance.destroy());
      } catch (err) {
        return;
      }
    }
  };
}

module.exports = { sanitizeLabel, localNameFor, createMdnsPublisher };
