import { loadSqlite, openDatabase } from './sqlite.js'
import { tokenize } from './tokens.js'

export interface RuntimeCheck {
  ok: boolean
  node: string
  sqlite: boolean
  fts5: boolean
  trigram: boolean
  segmenter: boolean
  message: string
}

/** Confirms node:sqlite, FTS5, the trigram tokenizer, and Intl.Segmenter('zh'). */
export function checkRuntime(): RuntimeCheck {
  const node = process.versions.node ?? '0'
  let sqlite = false
  let fts5 = false
  let trigram = false
  let segmenter = false
  const failures: string[] = []
  try {
    loadSqlite()
    sqlite = true
    const db = openDatabase(':memory:')
    try {
      db.exec("CREATE VIRTUAL TABLE runtime_fts USING fts5(body)")
      db.prepare('INSERT INTO runtime_fts(body) VALUES (?)').run('青鸟')
      fts5 = true
    } catch (error) {
      failures.push(`fts5: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      db.exec("CREATE VIRTUAL TABLE runtime_tri USING fts5(body, tokenize = 'trigram')")
      db.prepare('INSERT INTO runtime_tri(body) VALUES (?)').run('token-bucket')
      const row = db.prepare('SELECT body FROM runtime_tri WHERE runtime_tri MATCH ?').get('"token"')
      trigram = Boolean(row)
      if (!trigram) failures.push('trigram: query returned no row')
    } catch (error) {
      failures.push(`trigram: ${error instanceof Error ? error.message : String(error)}`)
    }
    db.close()
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error))
  }
  try {
    const tokens = tokenize('上下文修补器')
    segmenter = tokens.tokens.includes('上下文') || tokens.tokens.some(token => token.includes('上下'))
    if (!segmenter) failures.push('segmenter produced no Chinese tokens')
  } catch (error) {
    failures.push(`segmenter: ${error instanceof Error ? error.message : String(error)}`)
  }
  const ok = sqlite && fts5 && trigram && segmenter
  return {
    ok,
    node,
    sqlite,
    fts5,
    trigram,
    segmenter,
    message: ok
      ? `node ${node}: sqlite, fts5, trigram, and Intl.Segmenter('zh') are available`
      : failures.join('; '),
  }
}
