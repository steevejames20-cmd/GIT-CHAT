'use strict';

const { limits } = require('../config');

const PSEUDO_PATTERN = /^[A-Za-z0-9_-]+$/;

function validatePseudo(value) {
  if (typeof value !== 'string') {
    return { error: 'Le pseudo est requis.' };
  }
  const pseudo = value.trim();
  if (pseudo.length < limits.pseudoMin || pseudo.length > limits.pseudoMax) {
    return {
      error: 'Le pseudo doit contenir entre ' + limits.pseudoMin + ' et ' + limits.pseudoMax + ' caracteres.'
    };
  }
  if (!PSEUDO_PATTERN.test(pseudo)) {
    return { error: 'Le pseudo ne peut contenir que des lettres, des chiffres, _ et -.' };
  }
  return { value: pseudo };
}

function validatePassword(value) {
  if (typeof value !== 'string') {
    return { error: 'Le mot de passe est requis.' };
  }
  if (value.length < limits.passwordMin) {
    return { error: 'Le mot de passe doit contenir au moins ' + limits.passwordMin + ' caracteres.' };
  }
  if (Buffer.byteLength(value, 'utf8') > limits.passwordMaxBytes) {
    return { error: 'Le mot de passe est trop long (' + limits.passwordMaxBytes + ' octets maximum).' };
  }
  if (value.includes('\u0000')) {
    return { error: 'Le mot de passe contient un caractere interdit.' };
  }
  return { value };
}

module.exports = { validatePseudo, validatePassword };
