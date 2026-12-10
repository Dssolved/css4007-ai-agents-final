// Week 14: the agent chooses its comparison window. Mira asks what changed lately; her two heavy
// weeks started on 2026-11-09 (planted in the generator, never shown to the tools). A "usual"
// taken over the last 30 days would already hold them and blur the answer. The run records every
// window the model compared against, and the code — not the model — says whether each one mixed
// the time before and after the change.
// Run: npm run what-changed            (writes reports/experiments/week-14-what-changed.md)
import fs from 'node:fs'
import { modelConfig } from '../config.ts'
import { loadDataset } from '../data/load.ts'
import type { Dataset } from '../data/types.ts'
import { createClient, type ModelClient } from '../llm/client.ts'
import { ModelError } from '../llm/types.ts'
import { commonChange } from '../analytics/change.ts'
import { callTool } from '../tools/registry.ts'
import { READ_TOOLS } from '../tools/read.ts'
import { formatReport, runTurn, startConversation, type CallLog } from '../agent/loop.ts'
import type { Limits } from '../agent/limits.ts'
import { systemPrompt } from './ask.ts'
import { PLANNING } from './plan-week.ts'

export const QUESTION = "I've felt worse lately than I used to — more tired, falling asleep later. What changed, and since when? Compare with how I usually am."

/**
 * Every "usual" the model was given, with the code's verdict on its window: get_baseline calls
 * (mixed when the window runs across the change), and find_change results (their "before" is a
 * usual that ends the day before the change by construction)
 */
export function windowsUsed(ds: Dataset, calls: CallLog[]) {
  return calls
    .filter((c) => (c.name === 'get_baseline' || c.name === 'find_change') && c.ok)
    .flatMap((c) => {
      const o = callTool(READ_TOOLS, { id: 'w', name: c.name, arguments: c.args }, { dataset: ds })
      if (!o.ok) return []
      if (c.name === 'find_change') {
        const r = o.result as { changes: { metric: string; before: { from: string; to: string; median: unknown } }[] }
        return r.changes.map((x) => ({ via: 'find_change', metric: x.metric, from: x.before.from, to: x.before.to, median: x.before.median, mixed: false }))
      }
      const r = o.result as { metric?: string; from?: string; to?: string; median?: unknown; warning?: string }
      return [{ via: 'get_baseline', metric: r.metric, from: r.from, to: r.to, median: r.median, mixed: !!r.warning }]
    })
}

/** The reply names the day of the change: the date, "November 9", "Nov 4th to 9th", "9th of November" */
export function namesDay(reply: string, date: string) {
  const d = Number(date.slice(8, 10))
  const month = new Date(`${date}T12:00`).toLocaleString('en', { month: 'long' })
  const mon = month.slice(0, 3)
  const day = `${d}(st|nd|rd|th)?`
  return (
    reply.includes(date) ||
    new RegExp(String.raw`\b(${month}|${mon})\.? (\d{1,2}(st|nd|rd|th)? ?(to|-|–|and) ?)?${day}\b`, 'i').test(reply) ||
    new RegExp(String.raw`\b${day} (of )?(${month}|${mon})\b`, 'i').test(reply)
  )
}

export async function whatChanged(client: ModelClient, ds: Dataset, log = console.log, limits: Partial<Limits> = {}) {
  const conv = startConversation(ds, `${systemPrompt(ds)}\n${PLANNING}`)
  const turn = await runTurn(client, conv, QUESTION, { maxRounds: 12, ...limits }, log)
  return { conv, turn, windows: windowsUsed(ds, conv.calls), change: commonChange(ds) }
}

if (process.argv[1]?.endsWith('what-changed.ts')) {
  const cfg = modelConfig()
  const out = 'reports/experiments/week-14-what-changed.md'
  try {
    const t0 = Date.now()
    const ds = loadDataset('data/mira.json')
    const { conv, turn, windows, change } = await whatChanged(createClient(cfg), ds)
    const named = !!change && !!turn.reply && namesDay(turn.reply, change.from)
    const md = [
      '# Week 14 — live run: what changed lately, and against which window',
      '',
      `Model: \`${cfg.model}\` · ${new Date().toISOString().slice(0, 10)} · ${((Date.now() - t0) / 1000).toFixed(1)} s · ${turn.rounds} rounds, stop: **${turn.stop}** · fictional person (Mira), dataset "today" ${ds.today}`,
      '',
      `> ${QUESTION}`,
      '',
      '## Tool calls (in order)',
      '',
      '| # | round | tool | arguments | result |',
      '|---|---|---|---|---|',
      ...conv.calls.map((c, i) => `| ${i + 1} | ${c.round} | \`${c.name}\` | \`${JSON.stringify(c.args).replace(/\|/g, '\\|')}\` | ${c.ok ? (c.status ?? 'ok') : 'error: ' + c.error!.replace(/\|/g, '\\|')} |`),
      '',
      '## Windows compared against (checked by code)',
      '',
      `Change in life found by code: ${change ? `**${change.from}** (${change.metrics.join(', ')})` : 'none'}. Planted: the heavy period from 2026-11-09.`,
      '',
      '| via | metric | window | median | mixes before and after? |',
      '|---|---|---|---|---|',
      ...(windows.length ? windows.map((w) => `| ${w.via} | ${w.metric} | ${w.from} … ${w.to} | ${w.median} | ${w.mixed ? '**yes**' : 'no'} |`) : ['| — | — | no usual was looked up | | |']),
      '',
      `Reply names the day of the change: **${named ? 'yes' : 'no'}**`,
      '',
      '## Reply',
      '',
      turn.reply ?? '(no reply)',
      '',
      '```',
      formatReport(turn.report),
      '```',
      '',
    ].join('\n')
    fs.writeFileSync(out, md)
    console.log(`\n[${turn.stop}] ${turn.reply}\n\nwindows: ${JSON.stringify(windows)}\nnamed the day: ${named}\n\nSaved: ${out}`)
  } catch (e) {
    if (e instanceof ModelError) {
      console.error(`Model error (${e.kind}): ${e.message}`)
      process.exitCode = 1
    } else throw e
  }
}
