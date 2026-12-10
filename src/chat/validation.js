'use strict';

const { limits } = require('../config');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_PATTERN = new RegExp('^[' + CODE_ALPHABET + ']{' + limits.inviteCodeLength + '}$');
const GROUP_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} _'-]*$/u;
const MENTION_PATTERN = /(?<![A-Za-z0-9_-])@([A-Za-z0-9_-]{3,20})(?![A-Za-z0-9_-])/g;
const SEARCH_PATTERN = /^[A-Za-z0-9_-]+$/;
const CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function countChars(text) {
  return Array.from(text).length;
}

function parseId(value) {
  let id = value;
  if (typeof value === 'string') {
    id = /^\d{1,12}$/.test(value) ? Number(value) : null;
  }
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validateGroupName(value) {
  if (typeof value !== 'string') {
    return { error: 'Le nom du groupe est requis.' };
  }
  const name = value.trim().replace(/\s+/g, ' ');
  const length = countChars(name);
  if (length < limits.groupNameMin || length > limits.groupNameMax) {
    return {
      error: 'Le nom du groupe doit contenir entre ' + limits.groupNameMin + ' et ' + limits.groupNameMax + ' caracteres.'
    };
  }
  if (!GROUP_NAME_PATTERN.test(name)) {
    return { error: 'Le nom du groupe ne peut contenir que des lettres, des chiffres, des espaces, _, - et \'.' };
  }
  return { value: name };
}

function normalizeInviteCode(value) {
  if (typeof value !== 'string') {
    return { error: 'Code invalide.' };
  }
  const code = value.toUpperCase().replace(/[\s-]/g, '');
  if (!CODE_PATTERN.test(code)) {
    return { error: 'Code invalide.' };
  }
  return { value: code };
}

function validateMessageContent(value) {
  if (typeof value !== 'string') {
    return { error: 'Le message est requis.' };
  }
  const content = value.replace(/\r\n?/g, '\n').trim();
  if (content.length === 0) {
    return { error: 'Le message est vide.' };
  }
  if (countChars(content) > limits.messageMax) {
    return { error: 'Le message est trop long (' + limits.messageMax + ' caracteres maximum).' };
  }
  if (CONTROL_PATTERN.test(content)) {
    return { error: 'Le message contient un caractere interdit.' };
  }
  return { value: content };
}

function extractMentions(content) {
  const found = new Map();
  for (const match of content.matchAll(MENTION_PATTERN)) {
    const key = match[1].toLowerCase();
    if (!found.has(key)) {
      found.set(key, match[1]);
    }
    if (found.size >= limits.maxMentionsPerMessage) {
      break;
    }
  }
  return Array.from(found.values());
}

function validateSearchQuery(value) {
  if (typeof value !== 'string') {
    return { error: 'Recherche invalide.' };
  }
  const query = value.trim();
  if (query.length < limits.searchMin || query.length > limits.pseudoMax || !SEARCH_PATTERN.test(query)) {
    return { error: 'Saisissez au moins ' + limits.searchMin + ' caracteres (lettres, chiffres, _ et -).' };
  }
  return { value: query };
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (character) => '\\' + character);
}

function validateReplyTo(value) {
  if (value === undefined || value === null) {
    return { value: null };
  }
  const id = parseId(value);
  return id ? { value: id } : { error: 'Message cite invalide.' };
}

module.exports = {
  CODE_ALPHABET,
  extractMentions,
  validateSearchQuery,
  escapeLike,
  validateReplyTo,
  parseId,
  validateGroupName,
  normalizeInviteCode,
  validateMessageContent
};
