import test from 'node:test'
import assert from 'node:assert/strict'
import { generate } from '../src/data/generate.ts'
import { changeOf, commonChange } from '../src/analytics/change.ts'
import { callTool } from '../src/tools/registry.ts'
import { METRICS, READ_TOOLS } from '../src/tools/read.ts'
import { namesDay, windowsUsed } from '../src/demo/what-changed.ts'
import { runTurn, startConversation } from '../src/agent/loop.ts'
import type { ModelClient } from '../src/llm/client.ts'
import type { ModelReply, ToolCall } from '../src/llm/types.ts'

// Mira's two heavy weeks start on 2026-11-09 (truth.heavyFrom) — never shown to the tools.
const { dataset: ds, truth } = generate()
const read = (name: string, args: Record<string, unknown>) => {
  const o = callTool(READ_TOOLS, { id: 'c', name, arguments: args }, { dataset: ds })
  assert.ok(o.ok, !o.ok ? o.error : '')
  return o.result as any
}

test('the code finds the planted change in life on its own day, from several metrics', () => {
  const life = commonChange(ds)!
  assert.equal(life.from, truth.heavyFrom)
  assert.ok(life.metrics.length >= 5, String(life.metrics))
  for (const m of ['asleep_time', 'energy', 'mood', 'screen_after_22_min']) assert.ok(life.metrics.includes(m), m)
  // directions: later to sleep, less energy, more late screens
  assert.ok(changeOf(ds, 'energy')!.score < 0)
  assert.ok(changeOf(ds, 'screen_after_22_min')!.score > 0)
})

test('no change is invented where there is none: the same person before the heavy weeks', () => {
  const before = { ...ds, today: '2026-11-08', days: ds.days.filter((d) => d.date <= '2026-11-08') }
  assert.equal(commonChange(before), null)
  for (const k of Object.keys(METRICS)) assert.ok(!changeOf(before, k)?.strong, k)
  // and a metric that did not move is listed as such
  assert.deepEqual(read('find_change', { metric: 'wake_time' }).no_clear_change, ['wake_time'])
})

test('a "usual" across the change is flagged with the window to use instead; a window before it is not', () => {
  const across = read('get_baseline', { metric: 'asleep_time', days: 30 })
  assert.match(across.warning, /mixes 16 days before and 14 days after a change around 2026-11-09/)
  assert.match(across.warning, /end the window on 2026-11-08 \(until\); for "lately", start it on 2026-11-09/)
  const usual = read('get_baseline', { metric: 'asleep_time', days: 28, until: '2026-11-08' })
  const lately = read('get_baseline', { metric: 'asleep_time', days: 14 })
  assert.equal(usual.warning, undefined)
  assert.equal(lately.warning, undefined)
  // the blur this is about: a 30-day "usual" sits halfway between the two lives
  assert.deepEqual([usual.median, across.median, lately.median], ['23:49', '00:20', '00:58'])
})

test('find_change without a metric: every strong change, the change in life, and how to compare', () => {
  const r = read('find_change', {})
  assert.equal(r.change_in_life.from, '2026-11-09')
  const asleep = r.changes.find((c: { metric: string }) => c.metric === 'asleep_time')
  assert.deepEqual([asleep.before.median, asleep.after.median], ['23:48', '00:56'])
  assert.match(r.how_to_compare, /until = the day before the change/)
})

test('the run records which windows the model compared against, and the code judges each', async () => {
  const rounds: Omit<ToolCall, 'id'>[][] = [
    [{ name: 'track_request', arguments: { text: 'what changed and since when' } }],
    // first the lazy window, then the right one after find_change
    [{ name: 'get_baseline', arguments: { metric: 'energy', days: 30 } }],
    [{ name: 'find_change', arguments: {} }],
    [{ name: 'get_baseline', arguments: { metric: 'energy', days: 28, until: '2026-11-08' } }],
    [
      { name: 'close_request', arguments: { request_id: 'r1', outcome: 'answered', why: 'Since 9 November.' } },
      { name: 'finish', arguments: { reply: 'Since 9 November your energy is lower than your usual before it.' } },
    ],
  ]
  let i = 0
  const model: ModelClient = {
    model: 'scripted',
    async complete(): Promise<ModelReply> {
      const r = rounds[i++]
      return { text: null, toolCalls: r.map((c, k) => ({ ...c, id: `c${i}-${k}` })), usage: { inputTokens: 0, outputTokens: 0 }, finishReason: 'tool_calls' }
    },
  }
  const conv = startConversation(ds, 'test')
  const t = await runTurn(model, conv, '…')
  assert.equal(t.stop, 'finished')
  const w = windowsUsed(ds, conv.calls)
  assert.deepEqual(
    w.filter((x) => x.via === 'get_baseline').map((x) => [x.from, x.to, x.mixed]),
    [
      ['2026-10-24', '2026-11-22', true],
      ['2026-10-12', '2026-11-08', false],
    ],
  )
  // the model saw the warning in the first result
  assert.match(String(conv.messages.find((m) => m.role === 'tool' && String(m.content).includes('"metric":"energy"'))!.content), /mixes/)
})

test('the reply "names the day" in the ways people write it — and not a different day', () => {
  const yes = ['Since 2026-11-09 things moved.', 'Around November 9, a clear shift happened', 'started dipping around November 4th to 9th', 'since the 9th of November', 'from Nov. 9th on']
  const no = ['since November 19', 'around November 4th', 'on the 9th of October', 'two weeks ago']
  for (const r of yes) assert.ok(namesDay(r, '2026-11-09'), r)
  for (const r of no) assert.ok(!namesDay(r, '2026-11-09'), r)
})
