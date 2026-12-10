'use strict';

const { sessionRoom } = require('../auth/sessions');

let io = null;

function setIo(instance) {
  io = instance;
}

function joinGroupRoom(userId, groupId) {
  if (io) {
    io.in('user:' + userId).socketsJoin('group:' + groupId);
  }
}

function leaveGroupRoom(userId, groupId) {
  if (io) {
    io.in('user:' + userId).socketsLeave('group:' + groupId);
  }
}

function disconnectSession(token) {
  if (io && typeof token === 'string') {
    io.in(sessionRoom(token)).disconnectSockets(true);
  }
}

function disconnectUser(userId) {
  if (io) {
    io.in('user:' + userId).disconnectSockets(true);
  }
}

function emitToUser(userId, event, payload) {
  if (io) {
    io.to('user:' + userId).emit(event, payload);
  }
}

function emitToGroup(groupId, event, payload) {
  if (io) {
    io.to('group:' + groupId).emit(event, payload);
  }
}

module.exports = {
  setIo,
  joinGroupRoom,
  leaveGroupRoom,
  disconnectSession,
  disconnectUser,
  emitToUser,
  emitToGroup
};
