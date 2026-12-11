'use strict';

// Cree le fichier .env s'il manque et remplace le secret d'exemple par un secret aleatoire.
// Un secret deja valide n'est jamais modifie.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = process.env.CHAT_GIT_ROOT || path.join(__dirname, '..');
const envPath = path.join(root, '.env');
const examplePath = path.join(root, '.env.example');
const FALLBACK = 'NODE_ENV=development\nPORT=3000\nDB_PATH=./data/chat.db\nSESSION_SECRET=remplacer_par_une_valeur\n';

function withSecret(text) {
  const line = 'SESSION_SECRET=' + crypto.randomBytes(48).toString('hex');
  if (/^SESSION_SECRET=.*$/m.test(text)) {
    return text.replace(/^SESSION_SECRET=.*$/m, line);
  }
  return text.replace(/\s*$/, '\n') + line + '\n';
}

function main() {
  if (!fs.existsSync(envPath)) {
    const template = fs.existsSync(examplePath) ? fs.readFileSync(examplePath, 'utf8') : FALLBACK;
    fs.writeFileSync(envPath, withSecret(template), { mode: 0o600 });
    console.log('Fichier .env cree avec un nouveau secret de session.');
    return;
  }
  const current = fs.readFileSync(envPath, 'utf8');
  if (/^SESSION_SECRET=\s*remplacer_par/m.test(current) || !/^SESSION_SECRET=/m.test(current)) {
    fs.writeFileSync(envPath, withSecret(current), { mode: 0o600 });
    console.log('Secret de session genere dans le fichier .env.');
  }
}

main();
