import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export class Database {
  readonly connection: DatabaseSync
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.connection = new DatabaseSync(path)
    this.connection.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS platform_records (
        namespace TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
        document TEXT NOT NULL CHECK(json_valid(document)),
        updated_at TEXT NOT NULL, PRIMARY KEY(namespace, kind, id)
      );
      CREATE TABLE IF NOT EXISTS platform_tasks (
        id TEXT PRIMARY KEY, namespace TEXT NOT NULL, type TEXT NOT NULL,
        status TEXT NOT NULL, payload TEXT NOT NULL, result TEXT,
        error TEXT, progress INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 1, message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS platform_task_queue ON platform_tasks(namespace,status,created_at);
      CREATE TABLE IF NOT EXISTS platform_task_events (
        task_id TEXT NOT NULL REFERENCES platform_tasks(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task_id,sequence)
      );
      CREATE TABLE IF NOT EXISTS platform_idempotency (
        namespace TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
        response TEXT NOT NULL, PRIMARY KEY(namespace,key)
      );
      CREATE TABLE IF NOT EXISTS platform_ai_calls (
        id TEXT PRIMARY KEY, namespace TEXT NOT NULL, task TEXT NOT NULL,
        model TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `)
  }
  get<T>(namespace: string, kind: string, id: string): T | undefined {
    const row = this.connection
      .prepare('SELECT document FROM platform_records WHERE namespace=? AND kind=? AND id=?')
      .get(namespace, kind, id)
    return row ? (JSON.parse(String(row.document)) as T) : undefined
  }
  list<T>(namespace: string, kind: string): T[] {
    return this.connection
      .prepare('SELECT document FROM platform_records WHERE namespace=? AND kind=? ORDER BY updated_at DESC')
      .all(namespace, kind)
      .map((row) => JSON.parse(String(row.document)) as T)
  }
  put(namespace: string, kind: string, id: string, value: unknown) {
    this.connection
      .prepare(
        'INSERT INTO platform_records VALUES(?,?,?,?,?) ON CONFLICT(namespace,kind,id) DO UPDATE SET document=excluded.document,updated_at=excluded.updated_at'
      )
      .run(namespace, kind, id, JSON.stringify(value), new Date().toISOString())
  }
  remove(namespace: string, kind: string, id: string) {
    this.connection
      .prepare('DELETE FROM platform_records WHERE namespace=? AND kind=? AND id=?')
      .run(namespace, kind, id)
  }
  transaction<T>(fn: () => T): T {
    this.connection.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.connection.exec('COMMIT')
      return result
    } catch (error) {
      this.connection.exec('ROLLBACK')
      throw error
    }
  }
  export(namespace: string) {
    return this.connection
      .prepare('SELECT kind,id,document FROM platform_records WHERE namespace=? ORDER BY kind,id')
      .all(namespace)
      .map((row) => ({ kind: String(row.kind), id: String(row.id), data: JSON.parse(String(row.document)) as unknown }))
  }
  close() {
    this.connection.close()
  }
}
