'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, ApiClient, uniquePseudo, PASSWORD } = require('./helpers');

let server;
let main;
let mainPseudo;
let registration;

before(async () => {
  server = await startServer();
  main = new ApiClient(server.baseUrl);
  mainPseudo = uniquePseudo('main');
  registration = await main.post('/api/auth/register', { pseudo: mainPseudo, password: PASSWORD });
});

after(async () => {
  if (server) {
    await server.stop();
  }
});

test('inscription : compte cree et cookie de session securise', async () => {
  assert.equal(registration.status, 201);
  assert.equal(registration.body.user.pseudo, mainPseudo);
  const cookie = registration.headers['set-cookie'][0];
  assert.match(cookie, /^sid=[a-f0-9]{64};/);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  assert.doesNotMatch(cookie, /Expires|Max-Age/i);
  const me = await main.get('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.pseudo, mainPseudo);
});

test('stockage : mot de passe hache avec bcrypt et jeton de session non stocke en clair', () => {
  const db = server.openDb();
  try {
    const row = db.prepare('SELECT password_hash FROM users WHERE pseudo = ?').get(mainPseudo);
    assert.match(row.password_hash, /^\$2[aby]\$12\$/);
    assert.ok(!row.password_hash.includes(PASSWORD));
    const token = main.cookies.get('sid');
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM sessions WHERE token_hash = ?').get(token).total, 0);
    assert.ok(db.prepare('SELECT COUNT(*) AS total FROM sessions').get().total >= 1);
  } finally {
    db.close();
  }
});

test('inscription : pseudo deja utilise, sans tenir compte de la casse', async () => {
  const client = new ApiClient(server.baseUrl);
  const same = await client.post('/api/auth/register', { pseudo: mainPseudo, password: PASSWORD });
  assert.equal(same.status, 409);
  const upper = await client.post('/api/auth/register', { pseudo: mainPseudo.toUpperCase(), password: PASSWORD });
  assert.equal(upper.status, 409);
});

test('inscription : pseudos et mots de passe invalides refuses', async () => {
  const client = new ApiClient(server.baseUrl);
  const pseudos = ['ab', 'al ice', "x' OR '1'='1", '<img src=x onerror=alert(1)>'];
  for (const pseudo of pseudos) {
    const response = await client.post('/api/auth/register', { pseudo, password: PASSWORD });
    assert.equal(response.status, 400, 'pseudo ' + pseudo);
  }
  const valid = uniquePseudo('pw');
  const passwords = ['court', 'a'.repeat(73), valid];
  for (const password of passwords) {
    const response = await client.post('/api/auth/register', { pseudo: valid, password });
    assert.equal(response.status, 400, 'mot de passe de ' + password.length + ' caracteres');
  }
});

test('connexion : meme reponse pour un mauvais mot de passe et un pseudo inconnu', async () => {
  const client = new ApiClient(server.baseUrl);
  const wrong = await client.post('/api/auth/login', { pseudo: mainPseudo, password: 'mauvais-mot-de-passe' });
  const unknown = await client.post('/api/auth/login', { pseudo: uniquePseudo('inconnu'), password: PASSWORD });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
  assert.equal(client.cookies.size, 0);
});

test('connexion : injection SQL sans effet', async () => {
  const client = new ApiClient(server.baseUrl);
  const response = await client.post('/api/auth/login', { pseudo: mainPseudo + "' OR '1'='1", password: 'x' });
  assert.equal(response.status, 401);
});

test('connexion : nouvelle session et revocation de l\'ancienne', async () => {
  const oldToken = main.cookies.get('sid');
  const login = await main.post('/api/auth/login', { pseudo: mainPseudo, password: PASSWORD });
  assert.equal(login.status, 200);
  const newToken = main.cookies.get('sid');
  assert.notEqual(newToken, oldToken);
  const ghost = new ApiClient(server.baseUrl);
  ghost.cookies.set('sid', oldToken);
  assert.equal((await ghost.get('/api/auth/me')).status, 401);
  assert.equal((await main.get('/api/auth/me')).status, 200);
});

test('deconnexion : la session est revoquee cote serveur', async () => {
  const client = new ApiClient(server.baseUrl);
  const login = await client.post('/api/auth/login', { pseudo: mainPseudo, password: PASSWORD });
  assert.equal(login.status, 200);
  const token = client.cookies.get('sid');
  const logout = await client.post('/api/auth/logout');
  assert.equal(logout.status, 204);
  assert.equal(client.cookies.has('sid'), false);
  const replay = new ApiClient(server.baseUrl);
  replay.cookies.set('sid', token);
  assert.equal((await replay.get('/api/auth/me')).status, 401);
});

test('session : cookie absent, falsifie ou malveillant refuse', async () => {
  const anonymous = new ApiClient(server.baseUrl);
  assert.equal((await anonymous.get('/api/auth/me')).status, 401);
  assert.equal((await anonymous.get('/api/auth/me', { rawCookie: 'sid=' + 'a'.repeat(64) })).status, 401);
  assert.equal((await anonymous.get('/api/auth/me', { rawCookie: "sid=' OR 1=1 --" })).status, 401);
  assert.equal((await anonymous.get('/api/auth/me', { rawCookie: 'sid=' + 'a'.repeat(5000) })).status, 401);
  const valid = await anonymous.get('/api/auth/me', { rawCookie: 'autre=1; sid=' + main.cookies.get('sid') + '; encore=2' });
  assert.equal(valid.status, 200);
});

test('CSRF : origine absente ou etrangere refusee', async () => {
  const client = new ApiClient(server.baseUrl);
  const body = { pseudo: mainPseudo, password: PASSWORD };
  assert.equal((await client.post('/api/auth/login', body, { origin: null })).status, 403);
  assert.equal((await client.post('/api/auth/login', body, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await client.post('/api/auth/login', body, { origin: 'pas une url' })).status, 403);
  assert.equal((await client.post('/api/auth/logout', undefined, { origin: 'http://evil.example' })).status, 403);
});

test('requetes : type de contenu, JSON invalide et corps trop grand', async () => {
  const client = new ApiClient(server.baseUrl);
  const text = await client.send('POST', '/api/auth/login', {
    rawBody: 'pseudo=a&password=b',
    contentType: 'text/plain'
  });
  assert.equal(text.status, 415);
  const broken = await client.send('POST', '/api/auth/register', { rawBody: '{"pseudo":' });
  assert.equal(broken.status, 400);
  assert.deepEqual(broken.body, { error: 'Requete invalide.' });
  assert.doesNotMatch(broken.text, /at |node_modules|\.js/);
  const large = await client.send('POST', '/api/auth/register', {
    rawBody: JSON.stringify({ pseudo: 'a'.repeat(20000), password: PASSWORD })
  });
  assert.equal(large.status, 413);
  assert.deepEqual(large.body, { error: 'Requete invalide.' });
});

test('en-tetes de securite presents et technologie non divulguee', async () => {
  const client = new ApiClient(server.baseUrl);
  const response = await client.get('/health');
  const csp = response.headers['content-security-policy'];
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.ok(response.headers['permissions-policy']);
  assert.equal(response.headers['x-powered-by'], undefined);
  const api = await client.get('/api/auth/me');
  assert.equal(api.headers['cache-control'], 'no-store');
});

test('fichiers sensibles inaccessibles et reponses 404 sobres', async () => {
  const client = new ApiClient(server.baseUrl);
  for (const target of ['/.env', '/src/config.js', '/package.json', '/data/chat.db', '/%2e%2e/src/config.js']) {
    const response = await client.get(target);
    assert.equal(response.status, 404, target);
    assert.doesNotMatch(response.text, /SESSION_SECRET|password_hash/);
  }
  const unknown = await client.get('/api/inexistant');
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { error: 'Ressource introuvable.' });
});
