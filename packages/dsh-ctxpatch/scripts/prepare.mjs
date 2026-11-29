import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const coreRoot = join(pluginRoot, '..', 'ctxpatch-core')
const coreEntry = join(coreRoot, 'dist', 'src', 'index.js')

function tsc(cwd) {
  const result = spawnSync('tsc', ['-p', 'tsconfig.json'], { cwd, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// Monorepo installs can run this package's prepare before the workspace
// dependency has emitted dist/. Build the sibling first when it is present
// and its output is missing. A published core package already has dist/.
if (existsSync(join(coreRoot, 'tsconfig.json')) && !existsSync(coreEntry)) {
  tsc(coreRoot)
}

tsc(pluginRoot)
