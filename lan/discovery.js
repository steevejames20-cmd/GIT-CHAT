'use strict';

const dgram = require('dgram');
const { listLanAddresses, broadcastAddress } = require('./network');

const DISCOVERY_PORT = 53321;
const APP_ID = 'chat-git';
const MAX_PACKET = 512;

function sanitizeName(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
}

function buildAnnouncement({ id, name, port }) {
  return Buffer.from(JSON.stringify({ app: APP_ID, v: 1, id, name: sanitizeName(name), port }));
}

function parseAnnouncement(buffer, address) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_PACKET) {
    return null;
  }
  let data;
  try {
    data = JSON.parse(buffer.toString('utf8'));
  } catch (err) {
    return null;
  }
  if (!data || typeof data !== 'object' || data.app !== APP_ID || data.v !== 1) {
    return null;
  }
  if (typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id)) {
    return null;
  }
  const name = sanitizeName(data.name);
  if (!name) {
    return null;
  }
  if (!Number.isInteger(data.port) || data.port < 1024 || data.port > 65535) {
    return null;
  }
  return { id: data.id, name, port: data.port, address };
}

function broadcastTargets() {
  const targets = new Set(['255.255.255.255', '127.0.0.1']);
  for (const entry of listLanAddresses()) {
    targets.add(broadcastAddress(entry.address, entry.netmask));
  }
  return Array.from(targets);
}

function createAnnouncer(options) {
  const discoveryPort = options.discoveryPort || DISCOVERY_PORT;
  const intervalMs = options.intervalMs || 2000;
  const targets = options.targets || broadcastTargets;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let timer = null;
  let closed = false;

  function send() {
    if (closed) {
      return;
    }
    const payload = buildAnnouncement(options);
    for (const target of targets()) {
      socket.send(payload, discoveryPort, target, () => {});
    }
  }

  socket.on('error', () => {});
  socket.bind(0, () => {
    if (closed) {
      return;
    }
    socket.setBroadcast(true);
    send();
    timer = setInterval(send, intervalMs);
  });

  function stop() {
    if (closed) {
      return;
    }
    closed = true;
    if (timer) {
      clearInterval(timer);
    }
    try {
      socket.close();
    } catch (err) {
      return;
    }
  }

  return { stop };
}

function createListener(options = {}) {
  const discoveryPort = options.discoveryPort || DISCOVERY_PORT;
  const ttlMs = options.ttlMs || 7000;
  const pruneMs = options.pruneMs || 1000;
  const onChange = options.onChange || (() => {});
  const onError = options.onError || (() => {});
  const hosts = new Map();
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let closed = false;

  function list() {
    return Array.from(hosts.values())
      .map((host) => ({ id: host.id, name: host.name, address: host.address, port: host.port }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  socket.on('error', (err) => {
    onError(err);
  });

  socket.on('message', (buffer, rinfo) => {
    const host = parseAnnouncement(buffer, rinfo.address);
    if (!host) {
      return;
    }
    const previous = hosts.get(host.id);
    hosts.set(host.id, Object.assign({}, host, { lastSeen: Date.now() }));
    if (!previous || previous.name !== host.name || previous.address !== host.address || previous.port !== host.port) {
      onChange(list());
    }
  });

  socket.bind({ port: discoveryPort, address: '0.0.0.0', exclusive: false });

  const pruner = setInterval(() => {
    const now = Date.now();
    let removed = false;
    for (const [id, host] of hosts) {
      if (now - host.lastSeen > ttlMs) {
        hosts.delete(id);
        removed = true;
      }
    }
    if (removed) {
      onChange(list());
    }
  }, pruneMs);
  pruner.unref();

  function stop() {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(pruner);
    try {
      socket.close();
    } catch (err) {
      return;
    }
  }

  return { list, stop };
}

module.exports = {
  DISCOVERY_PORT,
  buildAnnouncement,
  parseAnnouncement,
  broadcastTargets,
  createAnnouncer,
  createListener
};
