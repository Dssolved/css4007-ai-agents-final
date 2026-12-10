// Week 14: the morning scenario, through the agent loop. Mira, Sunday morning after a short night
// (6.6 h against her usual 7.9, 8.5 h of sleep debt this week). Two turns of one conversation:
//   1. "what do I have today?" — get_today: what is fixed, what is on, what slipped, how much the
//      day can hold now;
//   2. "the week feels like too much" — week_balance → find_room → move_task: the week re-balanced
//      by her state, every change through the plan check and the autonomy tiers.
// The week is her own crowded plan (BUSY_WEEK): she put the inbox things on days herself, so the
// plan check does not flag them — only what the agent moves is checked.
// Run: npm run morning            (writes reports/experiments/week-14-morning.md)
import fs from 'node:fs'
import { modelConfig } from '../config.ts'
import { loadDataset } from '../data/load.ts'
import type { Dataset, Task } from '../data/types.ts'
import { createClient, type ModelClient } from '../llm/client.ts'
import { ModelError } from '../llm/types.ts'
import { checklist } from '../agent/journal.ts'
import { formatReport, runTurn, startConversation, type Conversation, type TurnResult } from '../agent/loop.ts'
import type { Limits } from '../agent/limits.ts'
import { systemPrompt } from './ask.ts'
import { PLANNING } from './plan-week.ts'

/** Mira's own crowded week: inbox things she put on days herself, plus a bank call and a second gym */
export function busyWeek(ds: Dataset): Dataset {
  const put: Record<string, string> = { t223: '2026-11-23', t215: '2026-11-24', t214: '2026-11-25', t221: '2026-11-25', t219: '2026-11-25', t218: '2026-11-26' }
  for (const t of ds.tasks) if (put[t.id]) t.date = put[t.id]
  const base = { createdAt: '2026-11-21T20:00', moves: 0 } satisfies Partial<Task>
  ds.tasks.push(
    { ...base, id: 'b1', title: 'Call the bank about my card', sphere: 'admin', size: 'small', date: '2026-11-23', time: '11:00' },
    { ...base, id: 'b2', title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-25' },
  )
  return ds
}

export const MORNING = [
  'For "what do I have today" use get_today: say what is fixed, what else is on and how much the day can hold now — in a few warm sentences, not a list.',
  'To make the week lighter: week_balance, then find_room for the things you want to move, then move_task. Move from days that are too full or hold a big event; keep fixed-time things and deadlines where they are; prefer moving to a day with room left. If the week is fine, say so honestly instead of moving things.',
].join('\n')

export const TODAY = 'Morning. I slept badly. What do I have today?'
export const LIGHTER = 'The week ahead feels like too much with the exam and the hand-in. Can you make it lighter?'

export async function morning(client: ModelClient, ds: Dataset, log = console.log, limits: Partial<Limits> = {}) {
  const conv = startConversation(ds, `${systemPrompt(ds)}\n${PLANNING}\n${MORNING}`)
  log('— turn 1')
  const today = await runTurn(client, conv, TODAY, { maxRounds: 12, ...limits }, log)
  const turn1Calls = conv.calls.length
  log('— turn 2')
  const week = await runTurn(client, conv, LIGHTER, { maxRounds: 14, ...limits }, log)
  return { conv, today, week, turn1Calls }
}

const callsTable = (conv: Conversation, from: number, to: number) => [
  '| # | round | tool | arguments | result |',
  '|---|---|---|---|---|',
  ...conv.calls
    .slice(from, to)
    .map(
      (c, i) => `| ${from + i + 1} | ${c.round} | \`${c.name}\` | \`${JSON.stringify(c.args).replace(/\|/g, '\\|')}\` | ${c.ok ? (c.status ?? 'ok') : 'error: ' + c.error!.replace(/\|/g, '\\|')} |`,
    ),
]
const turnMd = (title: string, message: string, t: TurnResult, table: string[]) => [
  `## ${title}`,
  '',
  `> ${message}`,
  '',
  `${t.rounds} rounds, stop: **${t.stop}**`,
  '',
  ...table,
  '',
  '**Reply**',
  '',
  t.reply ?? '(no reply)',
  '',
]

if (process.argv[1]?.endsWith('morning.ts')) {
  const cfg = modelConfig()
  const out = 'reports/experiments/week-14-morning.md'
  try {
    const t0 = Date.now()
    const r = await morning(createClient(cfg), busyWeek(loadDataset('data/mira.json')))
    const s = r.conv.session
    const md = [
      '# Week 14 — live run: the morning and a lighter week, through the agent loop',
      '',
      `Model: \`${cfg.model}\` · ${new Date().toISOString().slice(0, 10)} · ${((Date.now() - t0) / 1000).toFixed(1)} s · fictional person (Mira) with her own crowded week, dataset "today" ${s.dataset.today}`,
      '',
      ...turnMd('Turn 1 — what do I have today', TODAY, r.today, callsTable(r.conv, 0, r.turn1Calls)),
      ...turnMd('Turn 2 — make the week lighter', LIGHTER, r.week, callsTable(r.conv, r.turn1Calls, r.conv.calls.length)),
      '## Applied by the agent alone (journal, can be undone)',
      '',
      ...(s.journal.length ? s.journal.map((e) => `- ${e.id} ${e.summary}`) : ['- nothing']),
      '',
      '## Requests — what happened to each (computed by code)',
      '',
      '```',
      formatReport(r.week.report),
      '```',
      '',
      '## Checklist the person sees',
      '',
      '```',
      checklist(s),
      '```',
      '',
    ].join('\n')
    fs.writeFileSync(out, md)
    console.log(`\n[${r.today.stop}] ${r.today.reply}\n\n[${r.week.stop}] ${r.week.reply}\n\n${formatReport(r.week.report)}\n\n${checklist(s)}\n\nSaved: ${out}`)
  } catch (e) {
    if (e instanceof ModelError) {
      console.error(`Model error (${e.kind}): ${e.message}`)
      process.exitCode = 1
    } else throw e
  }
}
