'use strict';

// Lancement du serveur sans Electron : HTTPS auto-signe, detection reseau, adresse nom.local et QR code.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const { loadOrCreateIdentity } = require('../lan/identity');
const { createAnnouncer } = require('../lan/discovery');
const { createMdnsPublisher } = require('../lan/mdns');
const { listLanAddresses } = require('../lan/network');
const { formatFingerprint } = require('../lan/certificate');

const port = Number(process.env.PORT) || 3000;
const home = process.env.CHAT_GIT_HOME || path.join(os.homedir(), '.chat-git-host');
const addresses = listLanAddresses();
const mdns = createMdnsPublisher({ hostname: os.hostname(), port });

const identity = loadOrCreateIdentity(path.join(home, 'identity'), {
  dnsNames: [os.hostname(), mdns.name],
  ipAddresses: addresses.map((entry) => entry.address)
});

fs.mkdirSync(path.join(home, 'data'), { recursive: true });

Object.assign(process.env, {
  NODE_ENV: 'production',
  PORT: String(port),
  DB_PATH: path.join(home, 'data', 'chat.db'),
  SESSION_SECRET: identity.sessionSecret,
  TLS_CERT_PATH: identity.certPath,
  TLS_KEY_PATH: identity.keyPath,
  TRUST_PROXY: '0'
});

const announcer = createAnnouncer({ id: identity.hostId, name: os.hostname(), port });

function waitForPort(target, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    function attempt() {
      const socket = net.connect(target, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error('Le serveur ne repond pas.'));
        } else {
          setTimeout(attempt, 200);
        }
      });
    }
    attempt();
  });
}

function cleanup() {
  announcer.stop();
  mdns.stop();
}

process.on('exit', cleanup);

require('../src/server');

async function report() {
  await waitForPort(port, 20000);
  console.log('');
  console.log('Chat GIT est pret. Les autres appareils du meme reseau peuvent se connecter :');
  for (const entry of addresses) {
    console.log('  https://' + entry.address + ':' + port + '/   (' + entry.name + ')');
  }
  if (mdns.active) {
    console.log('  https://' + mdns.name + ':' + port + '/   (adresse lisible)');
  } else {
    console.log('Adresse lisible indisponible : ' + mdns.error);
  }
  console.log('');
  console.log('Empreinte du certificat : ' + formatFingerprint(identity.fingerprint));
  console.log('Au premier acces, le navigateur affiche un avertissement : comparez cette empreinte puis continuez.');
  if (addresses.length > 0) {
    const url = 'https://' + addresses[0].address + ':' + port + '/';
    console.log('');
    console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
  }
  console.log('Ctrl+C pour arreter.');
}

report().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
