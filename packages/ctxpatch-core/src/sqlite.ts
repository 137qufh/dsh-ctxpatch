import { createRequire } from 'node:module'

export interface StatementSync {
  run(...params: Array<string | number | bigint | null | Uint8Array>): {
    changes: number | bigint
    lastInsertRowid: number | bigint
  }
  get(...params: Array<string | number | bigint | null | Uint8Array>): Record<string, unknown> | undefined
  all(...params: Array<string | number | bigint | null | Uint8Array>): Array<Record<string, unknown>>
}

export interface DatabaseSync {
  exec(sql: string): void
  prepare(sql: string): StatementSync
  close(): void
}

interface SqliteModule {
  DatabaseSync: new (path: string) => DatabaseSync
}

let cached: SqliteModule | null = null

/**
 * node:sqlite is built in on Node 22.13+ (experimental warning) and stable on Node 24+.
 * Dynamic require keeps the error local so callers can report a version hint.
 */
export function loadSqlite(): SqliteModule {
  if (cached) return cached
  try {
    const require = createRequire(import.meta.url)
    const mod = require('node:sqlite') as SqliteModule
    if (typeof mod.DatabaseSync !== 'function') {
      throw new Error('DatabaseSync missing')
    }
    cached = mod
    return mod
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      `node:sqlite is unavailable (${detail}). dsh-ctxpatch requires Node.js >= 22.13, or Node.js 24+ where node:sqlite is stable.`,
    )
  }
}

export function openDatabase(dbPath: string): DatabaseSync {
  const { DatabaseSync } = loadSqlite()
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  return db
}
