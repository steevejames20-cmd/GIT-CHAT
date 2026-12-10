'use strict';

const bcrypt = require('bcrypt');
const config = require('../config');

const dummyHash = bcrypt.hashSync('mot-de-passe-factice-pour-egaliser-les-delais', config.bcryptCost);

function hashPassword(password) {
  return bcrypt.hash(password, config.bcryptCost);
}

async function verifyPassword(password, storedHash) {
  const matches = await bcrypt.compare(password, storedHash || dummyHash);
  return Boolean(storedHash) && matches;
}

module.exports = { hashPassword, verifyPassword };
