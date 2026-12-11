'use strict';

// Lancement du serveur sans Electron : HTTPS auto-signe, detection reseau, adresse nom.local et QR code.

const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const QRCode = require('qrcode');
const { loadOrCreateIdentity } = require('../lan/identity');
const { createAnnouncer } = require('../lan/discovery');
const { createMdnsPublisher } = require('../lan/mdns');
const { listLanAddresses, pickQrAddress } = require('../lan/network');
const { formatFingerprint } = require('../lan/certificate');

const port = Number(process.env.PORT) || 3000;
const shouldOpen = process.argv.includes('--open');
const home = process.env.CHAT_GIT_HOME || path.join(os.homedir(), '.chat-git-host');

function portIsFree(target) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(target);
  });
}

function probeHealth(client, target) {
  return new Promise((resolve) => {
    const options = { host: '127.0.0.1', port: target, path: '/health', timeout: 2000 };
    if (client === https) {
      options.rejectUnauthorized = false;
    }
    const request = client.get(options, (response) => {
      let data = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        data += chunk;
        if (data.length > 2048) {
          request.destroy();
        }
      });
      response.on('end', () => {
        try {
          resolve(JSON.parse(data).status === 'ok');
        } catch (err) {
          resolve(false);
        }
      });
    });
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
  });
}

async function explainPortConflict(target) {
  console.error('');
  console.error('Impossible de demarrer : le port ' + target + ' est deja utilise.');
  if (await probeHealth(https, target)) {
    console.error('Chat GIT est deja lance en mode hote (autre fenetre ou session precedente).');
    console.error('Utilisez-le directement : https://localhost:' + target + '/');
    console.error('Pour le relancer, fermez d\'abord l\'autre fenetre.');
  } else if (await probeHealth(http, target)) {
    console.error('Un serveur Chat GIT en HTTP occupe le port, probablement lance avec "npm start",');
    console.error('peut-etre d\'une ancienne version : il ne propose pas les fonctions recentes.');
    console.error('Fermez-le (Ctrl+C dans sa fenetre) puis relancez l\'hote.');
  } else {
    console.error('Un autre programme utilise ce port.');
  }
  console.error('');
  console.error('Pour trouver et arreter le programme (PowerShell) :');
  console.error('  netstat -ano | findstr :' + target);
  console.error('  taskkill /PID <numero de la derniere colonne> /F');
  console.error('Ou choisir un autre port : lancer-hote.bat 3001');
}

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

function openBrowser(url) {
  let command;
  if (process.platform === 'win32') {
    command = ['cmd', ['/c', 'start', '', url]];
  } else if (process.platform === 'darwin') {
    command = ['open', [url]];
  } else {
    command = ['xdg-open', [url]];
  }
  try {
    const child = spawn(command[0], command[1], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (err) {
    return;
  }
}

async function main() {
  if (!(await portIsFree(port))) {
    await explainPortConflict(port);
    process.exit(1);
  }

  const addresses = listLanAddresses();
  const mdns = createMdnsPublisher({ hostname: os.hostname(), port });
  const identity = loadOrCreateIdentity(path.join(home, 'identity'), {
    dnsNames: [os.hostname(), mdns.name, 'localhost'],
    ipAddresses: ['127.0.0.1'].concat(addresses.map((entry) => entry.address))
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
  process.on('exit', () => {
    announcer.stop();
    mdns.stop();
  });

  require('../src/server');
  await waitForPort(port, 20000);

  const localUrl = 'https://localhost:' + port + '/';
  console.log('');
  console.log('Chat GIT est pret.');
  console.log('');
  console.log('Sur cet ordinateur (hote) : ' + localUrl);
  console.log('Pour les autres appareils du meme reseau :');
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
  const qrTarget = pickQrAddress(addresses);
  if (qrTarget) {
    const url = 'https://' + qrTarget.address + ':' + port + '/';
    console.log('');
    if (qrTarget.wifi) {
      console.log('QR code : adresse du reseau Wi-Fi (' + qrTarget.name + ') ' + url);
    } else {
      console.log('Aucune carte Wi-Fi detectee. QR code de l\'adresse ' + url + ' (' + qrTarget.name + ')');
    }
    console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
  }
  console.log('Ctrl+C pour arreter.');

  if (shouldOpen) {
    openBrowser(localUrl);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
