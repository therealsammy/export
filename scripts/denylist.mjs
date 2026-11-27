// Fails if words Sam keeps out of public work show up anywhere in the repo.
// The list is base64 so this file does not trip itself. Em dashes only count in user-facing copy (HTML, Markdown).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const words = JSON.parse(Buffer.from('WyJjdWRvIiwib2JzZXJ2YXRvcnkiLCJscGMiLCJncmlkc2l0ZSIsInNlcnAgc2NyYXBlciIsImNyYXdsc2NvcGUiLCJib290Y2FtcCIsIuKAlCJd', 'base64').toString())
const skip = new Set(['node_modules', '.git', '.wrangler', 'dist', 'fonts', 'screenshots'])
const hits = []
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name) || name === 'pnpm-lock.yaml') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path)
    else if (/\.(ts|mjs|js|json|jsonc|html|css|md|yml|svg|txt)$/.test(name)) {
      const text = readFileSync(path, 'utf8').toLowerCase()
      const copy = /\.(html|md|svg)$/.test(name)
      for (const w of words) if ((w !== '\u2014' || copy) && new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(text)) hits.push(`${path}: ${w === '—' ? 'em dash' : w}`)
    }
  }
}
walk('.')
if (hits.length) {
  console.error(`Denylist hits:\n${hits.join('\n')}`)
  process.exit(1)
}
console.log('denylist: clean')
