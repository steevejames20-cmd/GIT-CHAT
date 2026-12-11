'use strict';

const { app, BrowserWindow, ipcMain, dialog, session } = require('electron');
const { fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const { loadOrCreateIdentity } = require('../lan/identity');
const { createAnnouncer, createListener } = require('../lan/discovery');
const { createMdnsPublisher, localNameFor } = require('../lan/mdns');
const { createTrustStore } = require('../lan/trust');
const { fetchFingerprint } = require('../lan/tlsProbe');
const { fingerprintFromPem, formatFingerprint } = require('../lan/certificate');
const { listLanAddresses } = require('../lan/network');

const SERVER_PORT = 3000;
const CHAT_PARTITION = 'persist:chat-local';
const MANUAL_PATTERN = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/;

const pinnedByHost = new Map();
let launcher = null;
let chatWindow = null;
let listener = null;
let trustStore = null;
let hosting = null;
let discoveryError = '';

function hostAddresses() {
  const entries = listLanAddresses().map((entry) => ({ name: entry.name, address: entry.address }));
  if (hosting && hosting.mdns && hosting.mdns.active) {
    entries.push({ name: 'adresse lisible', address: hosting.mdns.name });
  }
  return entries;
}

function hostingState() {
  if (!hosting) {
    return { active: false };
  }
  return {
    active: true,
    port: SERVER_PORT,
    name: os.hostname(),
    fingerprint: formatFingerprint(hosting.identity.fingerprint),
    addresses: hostAddresses()
  };
}

function currentState() {
  return {
    hosts: listener ? listener.list() : [],
    hosting: hostingState(),
    ownId: hosting ? hosting.identity.hostId : null,
    discoveryError
  };
}

function pushState() {
  if (launcher && !launcher.isDestroyed()) {
    launcher.webContents.send('state:update', currentState());
  }
}

function waitUntilReady(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const collect = (chunk) => {
      output += chunk;
      if (output.includes('Serveur demarre')) {
        clearTimeout(timer);
        child.stdout.removeListener('data', collect);
        child.stderr.removeListener('data', collect);
        child.stdout.resume();
        child.stderr.resume();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Le serveur ne repond pas.\n' + output));
    }, 20000);
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Le serveur s\'est arrete (code ' + code + ').\n' + output));
    });
  });
}

async function startHosting() {
  if (hosting) {
    return;
  }
  const dataDirectory = app.getPath('userData');
  const addresses = listLanAddresses().map((entry) => entry.address);
  const identity = loadOrCreateIdentity(path.join(dataDirectory, 'identity'), {
    dnsNames: [os.hostname(), localNameFor(os.hostname()), 'localhost'],
    ipAddresses: ['127.0.0.1'].concat(addresses)
  });
  const databaseDirectory = path.join(dataDirectory, 'data');
  fs.mkdirSync(databaseDirectory, { recursive: true });

  const child = fork(path.join(app.getAppPath(), 'src', 'server.js'), [], {
    env: Object.assign({}, process.env, {
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(SERVER_PORT),
      DB_PATH: path.join(databaseDirectory, 'chat.db'),
      SESSION_SECRET: identity.sessionSecret,
      TLS_CERT_PATH: identity.certPath,
      TLS_KEY_PATH: identity.keyPath,
      TRUST_PROXY: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });

  await waitUntilReady(child);

  const announcer = createAnnouncer({ id: identity.hostId, name: os.hostname(), port: SERVER_PORT });
  const mdns = createMdnsPublisher({ hostname: os.hostname(), port: SERVER_PORT });
  hosting = { child, announcer, mdns, identity };
  pinnedByHost.set('127.0.0.1', identity.fingerprint);
  child.once('exit', () => {
    if (hosting && hosting.child === child) {
      hosting.announcer.stop();
      hosting.mdns.stop();
      hosting = null;
      pushState();
    }
  });
  pushState();
}

async function stopHosting() {
  if (!hosting) {
    return;
  }
  const current = hosting;
  hosting = null;
  current.announcer.stop();
  current.mdns.stop();
  await new Promise((resolve) => {
    const fallback = setTimeout(() => {
      current.child.kill();
      resolve();
    }, 5000);
    current.child.once('exit', () => {
      clearTimeout(fallback);
      resolve();
    });
    if (current.child.connected) {
      current.child.send('shutdown');
    } else {
      current.child.kill();
    }
  });
  pushState();
}

function openChatWindow(address, port, fingerprint) {
  pinnedByHost.set(address, fingerprint);
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.destroy();
  }
  const origin = 'https://' + address + ':' + port;
  chatWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    autoHideMenuBar: true,
    title: 'Chat GIT',
    webPreferences: {
      partition: CHAT_PARTITION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  chatWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  chatWindow.webContents.on('will-navigate', (event, url) => {
    let target = '';
    try {
      target = new URL(url).origin;
    } catch (err) {
      target = '';
    }
    if (target !== origin) {
      event.preventDefault();
    }
  });
  chatWindow.webContents.on('did-fail-load', (event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      dialog.showErrorBox('Connexion impossible', description + '\n' + url);
    }
  });
  chatWindow.loadURL(origin + '/');
}

async function confirmTrust(details) {
  const result = await dialog.showMessageBox(launcher, {
    type: details.changed ? 'warning' : 'question',
    buttons: ['Annuler', details.changed ? 'Faire confiance quand même' : 'Faire confiance'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Vérification de l\'ordinateur hôte',
    message: details.changed
      ? 'L\'empreinte de « ' + details.name + ' » a changé.'
      : 'Première connexion à « ' + details.name + ' ».',
    detail:
      'Adresse : ' + details.address + ':' + details.port +
      '\n\nEmpreinte :\n' + formatFingerprint(details.fingerprint) +
      '\n\nComparez-la avec celle affichée sur l\'ordinateur hôte avant de continuer.' +
      (details.changed ? '\n\nUn changement inattendu peut signaler une usurpation.' : '')
  });
  return result.response === 1;
}

function resolveTarget(target) {
  if (target && typeof target.id === 'string') {
    const host = listener ? listener.list().find((item) => item.id === target.id) : null;
    if (!host) {
      throw new Error('Cet ordinateur n\'est plus visible sur le réseau.');
    }
    return { address: host.address, port: host.port, key: host.id, name: host.name };
  }
  if (target && typeof target.address === 'string') {
    const match = MANUAL_PATTERN.exec(target.address.trim());
    if (!match || match[1].split('.').some((octet) => Number(octet) > 255)) {
      throw new Error('Adresse invalide. Exemple : 192.168.43.20');
    }
    const port = match[2] ? Number(match[2]) : SERVER_PORT;
    if (port < 1 || port > 65535) {
      throw new Error('Port invalide.');
    }
    return { address: match[1], port, key: 'manual:' + match[1] + ':' + port, name: match[1] };
  }
  throw new Error('Requête invalide.');
}

async function connectTo(target) {
  const resolved = resolveTarget(target);
  const fingerprint = await fetchFingerprint(resolved.address, resolved.port);
  const isOwn = Boolean(hosting && hosting.identity.fingerprint === fingerprint);
  if (!isOwn) {
    const known = trustStore.get(resolved.key);
    if (!known || known.fingerprint !== fingerprint) {
      const accepted = await confirmTrust(Object.assign({}, resolved, { fingerprint, changed: Boolean(known) }));
      if (!accepted) {
        return { cancelled: true };
      }
      trustStore.set(resolved.key, { fingerprint, name: resolved.name });
    }
  }
  openChatWindow(resolved.address, resolved.port, fingerprint);
  return { ok: true };
}

function fromLauncher(event) {
  return Boolean(launcher && !launcher.isDestroyed() && event.sender === launcher.webContents);
}

function handle(channel, action) {
  ipcMain.handle(channel, async (event, argument) => {
    if (!fromLauncher(event)) {
      return { error: 'Appel refusé.' };
    }
    try {
      return await action(argument);
    } catch (err) {
      const message = String(err && err.message ? err.message : err);
      if (message.includes('EADDRINUSE')) {
        return { error: 'Le port ' + SERVER_PORT + ' est déjà utilisé sur cet ordinateur.' };
      }
      return { error: message.split('\n')[0] };
    }
  });
}

function registerIpc() {
  handle('state:get', () => currentState());
  handle('host:start', async () => {
    await startHosting();
    return currentState();
  });
  handle('host:stop', async () => {
    await stopHosting();
    return currentState();
  });
  handle('host:open', () => {
    if (!hosting) {
      throw new Error('L\'hébergement n\'est pas actif.');
    }
    openChatWindow('127.0.0.1', SERVER_PORT, hosting.identity.fingerprint);
    return { ok: true };
  });
  handle('host:qr', async (address) => {
    const allowed = hostAddresses().some((entry) => entry.address === address);
    if (!hosting || typeof address !== 'string' || !allowed) {
      throw new Error('Adresse indisponible.');
    }
    const url = 'https://' + address + ':' + SERVER_PORT + '/';
    const image = await QRCode.toDataURL(url, { width: 280, margin: 1, errorCorrectionLevel: 'M' });
    return { url, image };
  });
  handle('client:connect', (target) => connectTo(target));
}

function configureChatSession() {
  const chatSession = session.fromPartition(CHAT_PARTITION);
  chatSession.setCertificateVerifyProc((request, callback) => {
    const expected = pinnedByHost.get(request.hostname);
    let actual = '';
    try {
      actual = fingerprintFromPem(request.certificate.data);
    } catch (err) {
      actual = '';
    }
    callback(expected && actual === expected ? 0 : -2);
  });
  chatSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
}

function createLauncher() {
  launcher = new BrowserWindow({
    width: 560,
    height: 840,
    title: 'Chat GIT Local',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  launcher.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  launcher.webContents.on('will-navigate', (event) => event.preventDefault());
  launcher.on('closed', () => {
    launcher = null;
  });
  launcher.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function start() {
  trustStore = createTrustStore(path.join(app.getPath('userData'), 'trusted-hosts.json'));
  configureChatSession();
  listener = createListener({
    onChange: pushState,
    onError: (err) => {
      discoveryError = 'La détection automatique est indisponible : ' + err.message;
      pushState();
    }
  });
  registerIpc();
  createLauncher();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (launcher && !launcher.isDestroyed()) {
      if (launcher.isMinimized()) {
        launcher.restore();
      }
      launcher.focus();
    }
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  app.on('before-quit', () => {
    if (listener) {
      listener.stop();
    }
    if (hosting) {
      hosting.announcer.stop();
      hosting.mdns.stop();
      hosting.child.kill();
    }
  });
  app.whenReady().then(start);
}
