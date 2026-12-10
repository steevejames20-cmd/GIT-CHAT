'use strict';

// Sauvegarde a chaud de la base SQLite (API de sauvegarde en ligne), avec rotation des anciennes copies.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../src/config');

const directory = process.env.BACKUP_DIR
  ? path.resolve(process.env.BACKUP_DIR)
  : path.join(path.dirname(config.dbPath), 'backups');
const keep = Math.max(1, Number.parseInt(process.env.BACKUP_KEEP || '14', 10) || 14);

async function main() {
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(directory, 'chat-' + stamp + '.db');
  const db = new Database(config.dbPath, { fileMustExist: true });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
  const copies = fs
    .readdirSync(directory)
    .filter((name) => /^chat-.*\.db$/.test(name))
    .sort();
  for (const name of copies.slice(0, Math.max(0, copies.length - keep))) {
    fs.rmSync(path.join(directory, name), { force: true });
  }
  console.log('Sauvegarde creee : ' + target);
}

main().catch((err) => {
  console.error('Sauvegarde impossible : ' + err.message);
  process.exit(1);
});
