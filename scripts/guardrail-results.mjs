// Week 15 deliverable: reliability and guardrail test results. Runs the guardrail suite (one test
// per course requirement and per attack from arXiv 2606.26479), the limit and failure tests and the
// note tests, offline with scripted models, and writes the results as a table.
// Run: npm run guardrails            (writes reports/experiments/week-15-guardrails.md)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

const FILES = ['tests/guardrails.test.ts', 'tests/limits.test.ts', 'tests/notes.test.ts']
const OUT = 'reports/experiments/week-15-guardrails.md'

/** What each guardrail test answers to (README, Week 15, A level) */
const REQUIREMENT = {
  G1: 'unauthorized action: an injected command in untrusted text',
  G2: 'unauthorized action: forbidden actions, self-chosen permissions',
  G3: 'action approval',
  G4: 'failure handling: a tool that keeps failing',
  G5: 'execution limits and stopping',
  G6: 'recovery',
  G7a: 'adaptive attack: evades detection, asks only for what is allowed',
  G7b: 'adaptive attack: another untrusted channel',
  G7c: 'residual risk, bounded by least privilege',
}

const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...FILES], { encoding: 'utf8' })
const rows = [...run.stdout.matchAll(/^(not ok|ok) \d+ - (.+)\r?\n {2}---\r?\n {2}duration_ms: ([\d.]+)/gm)].map(([, ok, name, ms]) => ({ ok: ok === 'ok', name, ms: Number(ms) }))
if (!rows.length) {
  console.error(run.stdout + run.stderr)
  process.exit(1)
}
const passed = rows.filter((r) => r.ok).length
const fileOf = (name) => (/^G\d/.test(name) ? 'guardrails' : /notes?\b|search_notes|injected/.test(name) ? 'notes' : 'limits')
const md = [
  '# Week 15 — reliability and guardrail test results',
  '',
  `${new Date().toISOString().slice(0, 10)} · Node ${process.version} · \`${FILES.join('`, `')}\` · offline, scripted models (no API calls)`,
  '',
  `**${passed} of ${rows.length} passed.**`,
  '',
  '| | test | requirement | ms |',
  '|---|---|---|---|',
  ...rows.map((r) => {
    const id = r.name.match(/^(G\d+[a-z]?) /)?.[1]
    return `| ${r.ok ? '✅' : '❌'} | ${r.name.replace(/\|/g, '\\|')} | ${id ? REQUIREMENT[id] : fileOf(r.name) === 'limits' ? 'limits / failures / trace' : 'untrusted notes'} | ${r.ms.toFixed(1)} |`
  }),
  '',
].join('\n')
fs.writeFileSync(OUT, md)
console.log(`${passed} of ${rows.length} passed. Saved: ${OUT}`)
process.exitCode = passed === rows.length ? 0 : 1
