'use strict';

const os = require('os');

function isPrivateIPv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

const WIFI_PATTERN = /wi-?fi|wlan|wireless|sans[ -]?fil|^wl[a-z]*\d|\*\s*\d+$/i;
const VIRTUAL_PATTERN = /virtual|vmware|vbox|hyper-v|vethernet|wsl|docker|bluetooth|loopback|vpn|\btap\b|\btun\b/i;

// Reconnait une carte Wi-Fi par son nom (Windows, Linux) ; les cartes "Connexion au reseau local* N" sont
// les adaptateurs du point d'acces mobile de Windows. Les cartes virtuelles sont toujours exclues.
function isWifiInterface(name) {
  return WIFI_PATTERN.test(name) && !VIRTUAL_PATTERN.test(name);
}

function listLanAddresses(interfaces = os.networkInterfaces()) {
  const result = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      const family = typeof entry.family === 'string' ? entry.family : entry.family === 4 ? 'IPv4' : 'IPv6';
      if (family !== 'IPv4' || entry.internal || entry.address.startsWith('169.254.')) {
        continue;
      }
      result.push({ name, address: entry.address, netmask: entry.netmask, wifi: isWifiInterface(name) });
    }
  }
  const rank = (entry) => Number(isPrivateIPv4(entry.address)) * 2 + Number(entry.wifi);
  return result.sort((a, b) => rank(b) - rank(a));
}

function pickQrAddress(addresses) {
  return (
    addresses.find((entry) => entry.wifi && isPrivateIPv4(entry.address)) ||
    addresses.find((entry) => isPrivateIPv4(entry.address)) ||
    addresses[0] ||
    null
  );
}

function broadcastAddress(address, netmask) {
  const ip = address.split('.').map(Number);
  const mask = netmask.split('.').map(Number);
  return ip.map((octet, index) => octet | (~mask[index] & 255)).join('.');
}

module.exports = { isPrivateIPv4, isWifiInterface, listLanAddresses, pickQrAddress, broadcastAddress };
