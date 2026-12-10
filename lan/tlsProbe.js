'use strict';

const net = require('net');
const tls = require('tls');
const { fingerprintFromDer } = require('./certificate');

function fetchFingerprint(host, port, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const options = { host, port, rejectUnauthorized: false, minVersion: 'TLSv1.2' };
    if (!net.isIP(host)) {
      options.servername = host;
    }
    const socket = tls.connect(options);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Delai depasse : l\'ordinateur hote ne repond pas.'));
    }, timeoutMs);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const certificate = socket.getPeerCertificate(true);
      socket.end();
      if (!certificate || !certificate.raw) {
        reject(new Error('Certificat introuvable.'));
        return;
      }
      resolve(fingerprintFromDer(certificate.raw));
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

module.exports = { fetchFingerprint };
