'use strict';

// Temps reel : envoi de messages, saisie, marquage de lecture. Chaque evenement revalide la session.

const { Server } = require('socket.io');
const config = require('../config');
const { readToken, findUserByToken, sessionRoom } = require('../auth/sessions');
const { listGroupIds, isMember, canWrite, addMessage, markRead } = require('../chat/service');
const { parseId, validateMessageContent, validateReplyTo } = require('../chat/validation');
const { createRateLimiter } = require('./rateLimiter');

const messageLimiter = createRateLimiter(
  config.rateLimits.message.limit,
  config.rateLimits.message.windowMs
);

const typingLimiter = createRateLimiter(
  config.rateLimits.typing.limit,
  config.rateLimits.typing.windowMs
);

const readLimiter = createRateLimiter(config.rateLimits.read.limit, config.rateLimits.read.windowMs);

const connectionsPerUser = new Map();

function isSameOrigin(headers, encrypted) {
  const origin = headers.origin;
  const host = headers.host;
  if (!origin || !host) {
    return false;
  }
  try {
    const url = new URL(origin);
    return url.host === host && (!encrypted || url.protocol === 'https:');
  } catch (err) {
    return false;
  }
}

function handleSend(io, socket, payload, ack) {
  const reply = typeof ack === 'function' ? ack : () => {};
  try {
    const user = findUserByToken(socket.data.token);
    if (!user) {
      reply({ ok: false, error: 'Session expiree.' });
      socket.emit('auth:expired');
      socket.disconnect(true);
      return;
    }
    if (!messageLimiter.allow(user.id)) {
      reply({ ok: false, error: 'Trop de messages. Ralentissez.' });
      return;
    }
    if (!payload || typeof payload !== 'object') {
      reply({ ok: false, error: 'Requete invalide.' });
      return;
    }
    const groupId = parseId(payload.groupId);
    const content = validateMessageContent(payload.content);
    const replyTo = validateReplyTo(payload.replyToId);
    if (!groupId) {
      reply({ ok: false, error: 'Groupe invalide.' });
      return;
    }
    if (content.error) {
      reply({ ok: false, error: content.error });
      return;
    }
    if (replyTo.error) {
      reply({ ok: false, error: replyTo.error });
      return;
    }
    if (!isMember(user.id, groupId)) {
      reply({ ok: false, error: 'Vous ne faites pas partie de ce groupe.' });
      return;
    }
    if (!canWrite(user.id, groupId)) {
      reply({ ok: false, error: 'Vous ne pouvez plus ecrire dans ce groupe.' });
      return;
    }
    const message = addMessage(groupId, user.id, content.value, replyTo.value);
    if (message.error) {
      reply({ ok: false, error: 'Le message cite est introuvable.' });
      return;
    }
    io.to('group:' + groupId).emit('message:new', message);
    reply({ ok: true });
  } catch (err) {
    console.error(err);
    reply({ ok: false, error: 'Erreur interne du serveur.' });
  }
}

function handleTyping(socket, payload, typing) {
  try {
    const user = findUserByToken(socket.data.token);
    if (!user) {
      socket.emit('auth:expired');
      socket.disconnect(true);
      return;
    }
    if (!typingLimiter.allow(user.id)) {
      return;
    }
    if (!payload || typeof payload !== 'object') {
      return;
    }
    const groupId = parseId(payload.groupId);
    if (!groupId || !canWrite(user.id, groupId)) {
      return;
    }
    socket.to('group:' + groupId).emit('typing:update', {
      groupId,
      typing,
      user: { id: user.id, pseudo: user.pseudo }
    });
  } catch (err) {
    console.error(err);
  }
}

function handleRead(io, socket, payload, ack) {
  const reply = typeof ack === 'function' ? ack : () => {};
  try {
    const user = findUserByToken(socket.data.token);
    if (!user) {
      socket.emit('auth:expired');
      socket.disconnect(true);
      return;
    }
    if (!readLimiter.allow(user.id)) {
      reply({ ok: false });
      return;
    }
    if (!payload || typeof payload !== 'object') {
      reply({ ok: false });
      return;
    }
    const groupId = parseId(payload.groupId);
    const upTo = parseId(payload.upTo);
    if (!groupId || !upTo) {
      reply({ ok: false });
      return;
    }
    const result = markRead(user.id, groupId, upTo);
    if (result.error) {
      reply({ ok: false });
      return;
    }
    io.to('user:' + user.id).emit('read:update', {
      groupId,
      unread: result.unread,
      unreadMentions: result.unreadMentions
    });
    reply({ ok: true });
  } catch (err) {
    console.error(err);
    reply({ ok: false });
  }
}

function createSocketServer(httpServer) {
  const io = new Server(httpServer, {
    transports: ['websocket'],
    serveClient: true,
    cors: { origin: false },
    maxHttpBufferSize: 10 * 1024,
    allowRequest: (req, callback) => {
      callback(null, isSameOrigin(req.headers, Boolean(req.socket && req.socket.encrypted)));
    }
  });

  io.use((socket, next) => {
    const token = readToken(socket.handshake.headers.cookie);
    const user = findUserByToken(token);
    if (!user) {
      return next(new Error('unauthorized'));
    }
    if ((connectionsPerUser.get(user.id) || 0) >= config.limits.maxSocketsPerUser) {
      return next(new Error('too_many_connections'));
    }
    socket.data.user = user;
    socket.data.token = token;
    return next();
  });

  io.on('connection', (socket) => {
    const { user, token } = socket.data;
    connectionsPerUser.set(user.id, (connectionsPerUser.get(user.id) || 0) + 1);

    socket.join('user:' + user.id);
    socket.join(sessionRoom(token));
    for (const groupId of listGroupIds(user.id)) {
      socket.join('group:' + groupId);
    }

    socket.on('message:send', (payload, ack) => {
      handleSend(io, socket, payload, ack);
    });

    socket.on('conversation:read', (payload, ack) => {
      handleRead(io, socket, payload, ack);
    });

    socket.on('typing:start', (payload) => {
      handleTyping(socket, payload, true);
    });

    socket.on('typing:stop', (payload) => {
      handleTyping(socket, payload, false);
    });

    socket.on('disconnect', () => {
      const remaining = (connectionsPerUser.get(user.id) || 1) - 1;
      if (remaining <= 0) {
        connectionsPerUser.delete(user.id);
      } else {
        connectionsPerUser.set(user.id, remaining);
      }
    });
  });

  const sweeper = setInterval(() => {
    for (const socket of io.sockets.sockets.values()) {
      if (!findUserByToken(socket.data.token)) {
        socket.emit('auth:expired');
        socket.disconnect(true);
      }
    }
  }, 60 * 1000);
  sweeper.unref();

  return io;
}

module.exports = { createSocketServer, handleSend, handleTyping, handleRead };
