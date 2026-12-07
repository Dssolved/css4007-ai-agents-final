// Week 15: one live run with its execution trace. The brain dump from Week 13–14 through the agent
// loop, with the limits on and every step recorded: what the model was sent and answered (tokens,
// time), what each tool call did and what the code decided, what the app told the model, why the
// turn stopped and what it cost. The price comes from LLM_PRICE_IN / LLM_PRICE_OUT (USD per 1M
// tokens) in .env; without it only tokens are counted.
// Run: npm run trace            (writes reports/experiments/week-15-trace.md)
import fs from 'node:fs'
import { modelConfig } from '../config.ts'
import { loadDataset } from '../data/load.ts'
import { createClient } from '../llm/client.ts'
import { ModelError } from '../llm/types.ts'
import { formatReport } from '../agent/loop.ts'
import { costOf, limitsOf, priceFromEnv, tokensOf } from '../agent/limits.ts'
import { formatTrace } from '../agent/trace.ts'
import { BRAIN_DUMP, planWeek } from './plan-week.ts'

if (process.argv[1]?.endsWith('trace.ts')) {
  const cfg = modelConfig()
  const limits = limitsOf({ price: priceFromEnv() })
  const out = 'reports/experiments/week-15-trace.md'
  try {
    const t0 = Date.now()
    const turn = await planWeek(createClient(cfg), loadDataset('data/mira.json'), BRAIN_DUMP, limits)
    const s = turn.spent
    const cost = costOf(s, limits.price)
    const { price: _, ...shown } = limits
    const md = [
      '# Week 15 — live run with the execution trace: brain dump → sort my week',
      '',
      `Model: \`${cfg.model}\` · ${new Date().toISOString().slice(0, 10)} · ${((Date.now() - t0) / 1000).toFixed(1)} s · stop: **${turn.stop}**${turn.detail ? ` (${turn.detail})` : ''} · fictional person (Mira)`,
      '',
      `Limits: \`${JSON.stringify(shown)}\`${limits.price ? ` · price $${limits.price.inPerM} / $${limits.price.outPerM} per 1M tokens in / out` : ' · price unknown: only tokens are counted'}`,
      '',
      `Spent: ${s.modelCalls} model calls, ${s.toolCalls} tool calls, ${s.inputTokens} input + ${s.outputTokens} output = **${tokensOf(s)} tokens**${cost !== null ? ` ≈ **$${cost.toFixed(4)}**` : ''}`,
      '',
      '## Trace',
      '',
      '```',
      formatTrace(turn.conv.trace),
      '```',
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
    console.log(`\n${formatTrace(turn.conv.trace)}\n\nSaved: ${out}`)
  } catch (e) {
    if (e instanceof ModelError) {
      console.error(`Model error (${e.kind}): ${e.message}`)
      process.exitCode = 1
    } else throw e
  }
}
