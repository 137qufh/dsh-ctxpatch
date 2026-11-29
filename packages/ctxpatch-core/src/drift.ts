import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { sha256 } from './hash.js'
import type { DriftReport, FileSnapshot } from './types.js'

export function readGitHead(cwd: string): string | null {
  try {
    const output = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const head = output.trim()
    return head.length > 0 ? head : null
  } catch {
    return null
  }
}

export function hashSnapshot(files: FileSnapshot): Array<{ path: string; sha256: string }> {
  return Object.keys(files).sort().map(path => ({ path, sha256: sha256(files[path] ?? '') }))
}

export function readFilesFromDisk(cwd: string, paths: string[]): FileSnapshot {
  const files: FileSnapshot = {}
  for (const filePath of [...paths].sort()) {
    try {
      files[filePath] = readFileSync(`${cwd.replace(/\/$/, '')}/${filePath}`, 'utf8')
    } catch {
      // Missing files are reported by detectDrift as deletions.
    }
  }
  return files
}

export function diffFiles(
  checkpointId: string,
  checkpointFiles: Array<{ path: string; sha256: string }>,
  liveFiles: Array<{ path: string; sha256: string }>,
  gitHeadCheckpoint: string | null,
  gitHeadLive: string | null,
): DriftReport {
  const before = new Map(checkpointFiles.map(file => [file.path, file.sha256]))
  const after = new Map(liveFiles.map(file => [file.path, file.sha256]))
  const modified: DriftReport['modified'] = []
  const deleted: DriftReport['deleted'] = []
  const added: DriftReport['added'] = []
  const unchanged: string[] = []
  for (const [path, digest] of before) {
    const live = after.get(path)
    if (live === undefined) deleted.push({ path, checkpointSha256: digest, liveSha256: null })
    else if (live !== digest) modified.push({ path, checkpointSha256: digest, liveSha256: live })
    else unchanged.push(path)
  }
  for (const [path, digest] of after) {
    if (!before.has(path)) added.push({ path, checkpointSha256: null, liveSha256: digest })
  }
  return {
    checkpointId,
    gitHeadCheckpoint,
    gitHeadLive,
    gitChanged: gitHeadCheckpoint !== gitHeadLive,
    modified,
    deleted,
    added,
    unchanged,
  }
}
