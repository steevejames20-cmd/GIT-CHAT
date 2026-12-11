'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const network = require('../lan/network');

function iface(address) {
  return [{ family: 'IPv4', address, netmask: '255.255.255.0', internal: false }];
}

test('reconnaissance des cartes Wi-Fi par leur nom', () => {
  const wifi = [
    'Wi-Fi',
    'WiFi',
    'Wi-Fi 2',
    'wlan0',
    'wlp3s0',
    'Wireless Network Connection',
    'Connexion réseau sans fil',
    'Local Area Connection* 10',
    'Connexion au réseau local* 3'
  ];
  const others = [
    'Ethernet',
    'Ethernet 2',
    'vEthernet (WSL)',
    'VirtualBox Host-Only Network',
    'VMware Network Adapter VMnet8',
    'Bluetooth Network Connection',
    'docker0',
    'Wi-Fi Direct Virtual Adapter',
    'eth0'
  ];
  for (const name of wifi) {
    assert.equal(network.isWifiInterface(name), true, name);
  }
  for (const name of others) {
    assert.equal(network.isWifiInterface(name), false, name);
  }
});

test('le Wi-Fi passe en tete des adresses et fournit le QR code', () => {
  const interfaces = {
    Ethernet: iface('192.168.1.10'),
    'VirtualBox Host-Only Network': iface('192.168.56.1'),
    'Wi-Fi': iface('192.168.43.20')
  };
  const result = network.listLanAddresses(interfaces);
  assert.deepEqual(
    result.map((entry) => entry.address),
    ['192.168.43.20', '192.168.1.10', '192.168.56.1']
  );
  assert.equal(result[0].wifi, true);
  assert.equal(network.pickQrAddress(result).address, '192.168.43.20');
});

test('sans Wi-Fi, le QR code retombe sur la premiere adresse privee', () => {
  const result = network.listLanAddresses({
    publique: iface('8.8.4.4'),
    Ethernet: iface('10.0.0.5')
  });
  const picked = network.pickQrAddress(result);
  assert.equal(picked.address, '10.0.0.5');
  assert.equal(picked.wifi, false);
});

test('un Wi-Fi a adresse publique ne passe pas avant une adresse privee', () => {
  const result = network.listLanAddresses({ 'Wi-Fi': iface('8.8.4.4'), Ethernet: iface('192.168.1.2') });
  assert.equal(network.pickQrAddress(result).address, '192.168.1.2');
});

test('aucune adresse : pas de QR code', () => {
  assert.equal(network.pickQrAddress([]), null);
  assert.deepEqual(network.listLanAddresses({}), []);
});

test('point d\'acces mobile Windows : adaptateur "Connexion au reseau local*"', () => {
  const result = network.listLanAddresses({
    Ethernet: iface('192.168.1.10'),
    'Connexion au réseau local* 3': iface('192.168.137.1')
  });
  assert.equal(network.pickQrAddress(result).address, '192.168.137.1');
});
