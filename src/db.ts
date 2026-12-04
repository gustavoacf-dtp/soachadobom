import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function openDb(file: string): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS destinations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jid TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at INTEGER NOT NULL,
      source_url TEXT NOT NULL,
      final_url TEXT,
      store TEXT,
      category TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      affiliate_url TEXT,
      name TEXT,
      headline TEXT,
      highlights TEXT,
      price_from REAL,
      price_to REAL,
      discount INTEGER,
      image_url TEXT,
      error TEXT,
      sent_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS send_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      queue_id INTEGER NOT NULL,
      destination_id INTEGER,
      destination_name TEXT,
      ok INTEGER NOT NULL,
      error TEXT,
      message_id TEXT,
      at INTEGER NOT NULL
    );
  `);
  // Bancos criados antes da busca automática não têm a coluna "origem" (manual ou auto).
  const cols = db.prepare('PRAGMA table_info(queue)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'origin')) db.exec("ALTER TABLE queue ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'");
  return db;
}

export function getKv<T>(db: Db, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setKv(db: Db, key: string, value: unknown): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}
