import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runBenchmark } from './evaluate.js'
import { renderMarkdown } from './report.js'

const outDir = process.argv[2] ?? join(process.cwd(), '..', '..', 'benchmarks', 'results')

const report = await runBenchmark()
mkdirSync(outDir, { recursive: true })
const markdown = renderMarkdown(report)
writeFileSync(join(outDir, 'latest.md'), markdown)
writeFileSync(join(outDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`)
process.stdout.write(markdown)
