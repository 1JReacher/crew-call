// SQLite storage using Node's built-in node:sqlite (Node 22.13+), so there is
// no native module to compile. One file, created on first start.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id          TEXT PRIMARY KEY,           -- Discord user id
      username    TEXT NOT NULL,
      global_name TEXT,
      avatar      TEXT,
      rsi_handle  TEXT,
      region      TEXT,
      bio         TEXT,
      banned      INTEGER NOT NULL DEFAULT 0,
      created_at  INTEGER NOT NULL,
      last_seen   INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      host_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title        TEXT NOT NULL,
      description  TEXT NOT NULL DEFAULT '',
      activity     TEXT NOT NULL,
      mission      TEXT NOT NULL DEFAULT '',
      system       TEXT NOT NULL,
      location     TEXT NOT NULL DEFAULT '',
      crew_needed  INTEGER NOT NULL,
      focus        TEXT NOT NULL,
      style        TEXT NOT NULL,
      roles        TEXT NOT NULL DEFAULT '[]', -- JSON array of role ids
      region       TEXT NOT NULL,
      language     TEXT NOT NULL,
      voice        TEXT NOT NULL,
      experience   TEXT NOT NULL,
      legality     TEXT NOT NULL,
      risk         TEXT NOT NULL,
      payout       TEXT NOT NULL,
      ship         TEXT NOT NULL DEFAULT '',
      start_at     INTEGER NOT NULL,          -- ms epoch; "now" posts use created_at
      duration_min INTEGER NOT NULL,
      status       TEXT NOT NULL DEFAULT 'open', -- open | closed
      created_at   INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS posts_status ON posts(status, expires_at);

    CREATE TABLE IF NOT EXISTS members (
      post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status     TEXT NOT NULL,                -- pending | accepted | declined | left | kicked
      role       TEXT NOT NULL DEFAULT 'any',
      message    TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (post_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS reports (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id     INTEGER REFERENCES posts(id) ON DELETE SET NULL,
      reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reason      TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      resolved    INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Columns added after v0.1: add them to older databases.
  const addColumns = {
    users: {
      tos_version: 'TEXT', tos_at: 'INTEGER', is_admin: 'INTEGER NOT NULL DEFAULT 0',
      rsi_code: 'TEXT', rsi_verified: 'INTEGER NOT NULL DEFAULT 0', rsi_requested: 'INTEGER NOT NULL DEFAULT 0',
      rsi_requested_at: 'INTEGER', rsi_checked_at: 'INTEGER',
    },
  };
  for (const [table, cols] of Object.entries(addColumns)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, type] of Object.entries(cols)) {
      if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
  // v0.4: the admin who used the claim code (is_admin = 1 before owners existed) becomes the owner.
  // Runs once per database (PRAGMA user_version).
  if (db.prepare('PRAGMA user_version').get().user_version < 4) {
    db.exec(`UPDATE users SET is_admin = 2 WHERE is_admin = 1 AND NOT EXISTS (SELECT 1 FROM users WHERE is_admin = 2)
             AND id = (SELECT id FROM users WHERE is_admin = 1 ORDER BY created_at LIMIT 1)`);
    db.exec('PRAGMA user_version = 4');
  }
  return db;
}
