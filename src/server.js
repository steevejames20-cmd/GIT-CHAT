'use strict';

// Point d'entree : Express, en-tetes de securite, routes, Socket.IO, arret propre.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const config = require('./config');
const db = require('./db');
const authRoutes = require('./routes/auth');
const groupRoutes = require('./routes/groups');
const userRoutes = require('./routes/users');
const invitationRoutes = require('./routes/invitations');
const messageRoutes = require('./routes/messages');
const { authenticate } = require('./middleware/auth');
const { sameOrigin, noStore } = require('./middleware/security');
const { createSocketServer } = require('./realtime/socket');
const hub = require('./realtime/hub');

const app = express();
app.disable('x-powered-by');

if (config.trustProxy) {
  app.set('trust proxy', 1);
}

const helmetOptions = {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  crossOriginResourcePolicy: { policy: 'same-origin' }
};

if (config.tls) {
  helmetOptions.strictTransportSecurity = false;
}

app.use(helmet(helmetOptions));

app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
});

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));

app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    dotfiles: 'ignore',
    index: 'index.html'
  })
);

app.get('/health', (req, res) => {
  db.prepare('SELECT 1').get();
  res.json({ status: 'ok' });
});

app.use('/api', noStore, sameOrigin, authenticate);
app.use('/api/auth', authRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/users', userRoutes);
app.use('/api/invitations', invitationRoutes);
app.use('/api/messages', messageRoutes);

app.use((req, res) => {
  res.status(404).json({ error: 'Ressource introuvable.' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) {
    console.error(err);
    return res.status(500).json({ error: 'Erreur interne du serveur.' });
  }
  return res.status(status).json({ error: 'Requete invalide.' });
});

const server = config.tls
  ? https.createServer(
      {
        cert: fs.readFileSync(config.tls.certPath),
        key: fs.readFileSync(config.tls.keyPath),
        minVersion: 'TLSv1.2'
      },
      app
    )
  : http.createServer(app);
const io = createSocketServer(server);
hub.setIo(io);

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      'Le port ' + config.port + ' est deja utilise par un autre programme ou une autre instance de Chat GIT. ' +
        'Fermez-le, ou choisissez un autre port avec la variable PORT.'
    );
    process.exit(1);
  }
  throw err;
});

server.listen(config.port, () => {
  console.log('Serveur demarre sur ' + (config.tls ? 'https' : 'http') + '://localhost:' + config.port);
});

let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  io.close(() => {
    server.close(() => {
      db.close();
      process.exit(code);
    });
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

process.on('message', (message) => {
  if (message === 'shutdown') {
    shutdown(0);
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('Promesse rejetee non geree :', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Exception non geree :', err);
  shutdown(1);
});

module.exports = { app, server, io };
