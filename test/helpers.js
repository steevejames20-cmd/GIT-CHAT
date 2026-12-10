'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PASSWORD = 'motdepasse-solide-1';
const SERVER_ENTRY = path.join(__dirname, '..', 'src', 'server.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function request(baseUrl, method, urlPath, headers, payload) {
  return new Promise((resolve, reject) => {
    const target = new URL(urlPath, baseUrl);
    const secure = target.protocol === 'https:';
    const req = (secure ? https : http).request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method,
        headers,
        agent: false,
        rejectUnauthorized: !secure
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try {
            body = text ? JSON.parse(text) : null;
          } catch (err) {
            body = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, body });
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}

class ApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  cookieHeader() {
    return Array.from(this.cookies, ([name, value]) => name + '=' + value).join('; ');
  }

  storeCookies(setCookie) {
    for (const line of setCookie || []) {
      const pair = line.split(';')[0];
      const index = pair.indexOf('=');
      if (index < 1) {
        continue;
      }
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '') {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  async send(method, urlPath, options = {}) {
    const headers = {};
    const origin = options.origin === undefined ? this.baseUrl : options.origin;
    if (origin !== null) {
      headers.Origin = origin;
    }
    if (options.rawCookie !== undefined) {
      headers.Cookie = options.rawCookie;
    } else if (this.cookies.size > 0) {
      headers.Cookie = this.cookieHeader();
    }
    let payload;
    if (options.rawBody !== undefined) {
      payload = options.rawBody;
    } else if (options.body !== undefined) {
      payload = JSON.stringify(options.body);
    }
    if (payload !== undefined) {
      if (options.contentType !== null) {
        headers['Content-Type'] = options.contentType === undefined ? 'application/json' : options.contentType;
      }
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const response = await request(this.baseUrl, method, urlPath, headers, payload);
    this.storeCookies(response.headers['set-cookie']);
    return response;
  }

  get(urlPath, options) {
    return this.send('GET', urlPath, options);
  }

  post(urlPath, body, options = {}) {
    return this.send('POST', urlPath, Object.assign({}, options, { body }));
  }
}

async function startServer(extraEnv = {}) {
  const port = await freePort();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-git-test-'));
  const dbPath = path.join(directory, 'test.db');
  const env = Object.assign({}, process.env, {
    NODE_ENV: 'test',
    PORT: String(port),
    DB_PATH: dbPath,
    SESSION_SECRET: crypto.randomBytes(48).toString('hex'),
    SESSION_MAX_AGE_HOURS: '24'
  }, extraEnv);

  const child = spawn(process.execPath, [SERVER_ENTRY], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let exited = false;
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  child.on('exit', () => {
    exited = true;
  });

  const baseUrl = (extraEnv.TLS_CERT_PATH ? 'https://127.0.0.1:' : 'http://127.0.0.1:') + port;
  const deadline = Date.now() + 20000;
  for (;;) {
    if (exited) {
      throw new Error('Le serveur s\'est arrete :\n' + output);
    }
    try {
      const response = await request(baseUrl, 'GET', '/health', {});
      if (response.status === 200) {
        break;
      }
    } catch (err) {
      exited = exited || false;
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error('Demarrage du serveur trop long :\n' + output);
    }
    await sleep(100);
  }

  async function stop() {
    if (!exited) {
      child.kill();
      await new Promise((resolve) => {
        child.once('exit', resolve);
        setTimeout(resolve, 3000);
      });
    }
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch (err) {
      return;
    }
  }

  function openDb() {
    const Database = require('better-sqlite3');
    const db = new Database(dbPath);
    db.pragma('busy_timeout = 5000');
    return db;
  }

  return { baseUrl, dbPath, openDb, stop, getOutput: () => output };
}

function uniquePseudo(prefix = 'u') {
  return prefix + crypto.randomBytes(5).toString('hex');
}

async function registerUser(baseUrl, pseudo = uniquePseudo()) {
  const client = new ApiClient(baseUrl);
  const response = await client.post('/api/auth/register', { pseudo, password: PASSWORD });
  if (response.status !== 201) {
    throw new Error('Inscription impossible : ' + response.status + ' ' + response.text);
  }
  client.pseudo = pseudo;
  client.id = response.body.user.id;
  return client;
}

function connectSocket(baseUrl, client, options = {}) {
  const { io } = require('socket.io-client');
  const headers = {};
  const origin = options.origin === undefined ? baseUrl : options.origin;
  if (origin !== null) {
    headers.Origin = origin;
  }
  if (client && client.cookies.size > 0) {
    headers.Cookie = client.cookieHeader();
  }
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      extraHeaders: headers,
      rejectUnauthorized: !baseUrl.startsWith('https:'),
      timeout: 5000
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

function waitForEvent(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error('Evenement non recu : ' + event));
    }, timeoutMs);
    function handler(data) {
      clearTimeout(timer);
      resolve(data);
    }
    socket.once(event, handler);
  });
}

function expectNoEvent(socket, event, durationMs = 500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, durationMs);
    function handler(data) {
      clearTimeout(timer);
      reject(new Error('Evenement inattendu : ' + event + ' ' + JSON.stringify(data)));
    }
    socket.once(event, handler);
  });
}

function emitAck(socket, event, payload) {
  return socket.timeout(3000).emitWithAck(event, payload);
}

module.exports = {
  PASSWORD,
  sleep,
  ApiClient,
  startServer,
  uniquePseudo,
  registerUser,
  connectSocket,
  waitForEvent,
  expectNoEvent,
  emitAck
};
