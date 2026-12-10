'use strict';

// Connexion SQLite unique, schema de base puis migrations versionnees.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../config');
const { runMigrations } = require('./migrations');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

const db = new Database(config.dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

function migrate() {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chat_groups'")
    .get();
  if (!table) {
    return;
  }
  const hasInviteCode = db
    .prepare('PRAGMA table_info(chat_groups)')
    .all()
    .some((column) => column.name === 'invite_code');
  if (hasInviteCode) {
    return;
  }
  const { total } = db.prepare('SELECT COUNT(*) AS total FROM chat_groups').get();
  if (total > 0) {
    throw new Error('Migration impossible : des groupes existent deja sans code d\'invitation.');
  }
  db.transaction(() => {
    db.exec('DROP TABLE IF EXISTS messages');
    db.exec('DROP TABLE IF EXISTS memberships');
    db.exec('DROP TABLE IF EXISTS chat_groups');
  })();
}

migrate();

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);
runMigrations(db);

module.exports = db;
