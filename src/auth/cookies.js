'use strict';

const MAX_HEADER_LENGTH = 8192;

function parseCookies(header) {
  const cookies = Object.create(null);
  if (typeof header !== 'string' || header.length === 0 || header.length > MAX_HEADER_LENGTH) {
    return cookies;
  }
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) {
      continue;
    }
    const name = part.slice(0, index).trim();
    if (name.length === 0 || name in cookies) {
      continue;
    }
    let value = part.slice(index + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    cookies[name] = value;
  }
  return cookies;
}

module.exports = { parseCookies };
