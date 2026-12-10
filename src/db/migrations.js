'use strict';

// Migrations versionnees (PRAGMA user_version). Non destructives : les donnees existantes sont conservees.

function hasColumn(db, table, column) {
  return db.prepare('PRAGMA table_info(' + table + ')').all().some((entry) => entry.name === column);
}

function addColumn(db, table, column, definition) {
  if (!hasColumn(db, table, column)) {
    db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  }
}

const migrations = [
  (db) => {
    addColumn(db, 'chat_groups', 'kind', "TEXT NOT NULL DEFAULT 'group' CHECK (kind IN ('group', 'direct'))");
    addColumn(db, 'memberships', 'last_read_id', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'messages', 'reply_to_id', 'INTEGER REFERENCES messages (id) ON DELETE SET NULL');
    addColumn(db, 'messages', 'deleted_at', 'TEXT');

    // Les messages deja presents sont consideres comme lus : aucun compteur geant apres la mise a jour.
    db.exec(
      'UPDATE memberships SET last_read_id = COALESCE(' +
        '(SELECT MAX(id) FROM messages WHERE messages.group_id = memberships.group_id), 0)'
    );

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_reply ON messages (reply_to_id);

      CREATE TABLE IF NOT EXISTS mentions (
        message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        PRIMARY KEY (message_id, user_id)
      ) WITHOUT ROWID;

      CREATE INDEX IF NOT EXISTS idx_mentions_user ON mentions (user_id, message_id);

      CREATE TABLE IF NOT EXISTS invitations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
        sender_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        recipient_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        group_id INTEGER REFERENCES chat_groups (id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        responded_at TEXT,
        CHECK (sender_id <> recipient_id),
        CHECK ((kind = 'group' AND group_id IS NOT NULL) OR (kind = 'direct' AND group_id IS NULL))
      );

      CREATE INDEX IF NOT EXISTS idx_invitations_recipient ON invitations (recipient_id, status);
      CREATE INDEX IF NOT EXISTS idx_invitations_sender ON invitations (sender_id, status);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_pending_unique
        ON invitations (sender_id, recipient_id, kind, COALESCE(group_id, 0))
        WHERE status = 'pending';

      CREATE TABLE IF NOT EXISTS login_attempts (
        pseudo_key TEXT PRIMARY KEY CHECK (length(pseudo_key) BETWEEN 1 AND 20),
        failures INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      ) WITHOUT ROWID;
    `);
  },
  (db) => {
    addColumn(db, 'memberships', 'role', "TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin', 'owner'))");
    addColumn(db, 'memberships', 'muted', 'INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1))');

    db.exec(
      "UPDATE memberships SET role = 'owner' WHERE EXISTS (SELECT 1 FROM chat_groups g " +
        "WHERE g.id = memberships.group_id AND g.kind = 'group' AND g.created_by = memberships.user_id)"
    );

    // Un groupe dont le createur n'est plus membre recoit comme proprietaire son plus ancien membre.
    const orphans = db
      .prepare(
        "SELECT g.id AS id FROM chat_groups g WHERE g.kind = 'group' AND NOT EXISTS " +
          "(SELECT 1 FROM memberships m WHERE m.group_id = g.id AND m.role = 'owner')"
      )
      .all();
    const earliest = db.prepare('SELECT user_id AS userId FROM memberships WHERE group_id = ? ORDER BY joined_at, user_id LIMIT 1');
    const promote = db.prepare("UPDATE memberships SET role = 'owner' WHERE group_id = ? AND user_id = ?");
    for (const group of orphans) {
      const first = earliest.get(group.id);
      if (first) {
        promote.run(group.id, first.userId);
      }
    }

    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_owner ON memberships (group_id) WHERE role = 'owner'");

    // Compte de substitution : il recoit les messages d'un compte supprime. Son pseudo contient des crochets,
    // refuses a l'inscription, et son hash est syntaxiquement valide mais ne correspond a aucun mot de passe.
    db.prepare('INSERT OR IGNORE INTO users (pseudo, password_hash) VALUES (?, ?)').run(
      '[supprime]',
      '$2b$12$' + '.'.repeat(53)
    );
  }
];

function runMigrations(db) {
  const current = db.pragma('user_version', { simple: true });
  for (let version = current; version < migrations.length; version += 1) {
    db.transaction(() => {
      migrations[version](db);
      db.pragma('user_version = ' + (version + 1));
    })();
  }
}

module.exports = { runMigrations };
