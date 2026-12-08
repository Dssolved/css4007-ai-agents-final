import test from 'node:test'
import assert from 'node:assert/strict'
import { generate } from '../src/data/generate.ts'
import { callTool } from '../src/tools/registry.ts'
import { DAY_TOOLS } from '../src/tools/day.ts'
import { WRITE_TOOLS } from '../src/tools/write.ts'
import { startSession } from '../src/agent/journal.ts'
import { capacityOn } from '../src/agent/check.ts'
import { runTurn, startConversation } from '../src/agent/loop.ts'
import { busyWeek, LIGHTER, TODAY } from '../src/demo/morning.ts'
import type { ModelClient } from '../src/llm/client.ts'
import type { ModelReply, ToolCall } from '../src/llm/types.ts'

// Mira, Sunday 2026-11-22, after a 6.6 h night (usual 7.9) with 8.5 h of sleep debt. busyWeek is her
// own crowded plan: Monday 5 points, Wednesday 8, exam Thursday 19:00, hand-in due Friday.
const busy = () => ({ session: startSession(busyWeek(generate().dataset)) })
type Ctx = ReturnType<typeof busy>
const day = (ctx: Ctx, name: string, args: Record<string, unknown> = {}) => {
  const o = callTool(DAY_TOOLS, { id: 'c', name, arguments: args }, ctx)
  assert.ok(o.ok, !o.ok ? o.error : '')
  return o.result as any
}

test('a day holds less after a short night (today, tomorrow) and with sleep debt (this week) — with reasons in plain words', () => {
  const s = startSession(generate().dataset)
  const at = (d: string) => capacityOn(s.dataset, s.plan, d)
  assert.equal(at('2026-11-23').factor.toFixed(4), (0.75 * 0.85).toFixed(4))
  assert.deepEqual(at('2026-11-23').why, ['last night was 6.6 h against the usual 7.9 h', '8.5 h of sleep debt this week'])
  assert.equal(at('2026-11-25').factor, 0.85)
  assert.equal(at('2026-11-29').factor, 1, 'a week on, the state no longer counts')
})

test('get_today: the morning view — last night, what the day can hold now, fixed things in order, what is due soon', () => {
  const ctx = busy()
  const today = day(ctx, 'get_today')
  assert.deepEqual(today.last_night, { hours: 6.6, usual_hours: 7.9, short: true })
  assert.deepEqual([today.usual_capacity, today.capacity_now], [1.5, 1])
  assert.deepEqual(today.done, ['Groceries', 'Call Mum'])

  const monday = day(ctx, 'get_today', { date: '2026-11-23' })
  assert.equal(monday.last_night, undefined, 'last night belongs to today only')
  assert.deepEqual([monday.points, monday.capacity_now, monday.load], [5, 3.8, 'heavy'])
  assert.deepEqual(
    monday.fixed.map((t: { time: string }) => t.time),
    ['10:00', '11:00'],
  )
  assert.deepEqual(
    monday.due_soon.map((t: { id: string; planned_for: string }) => [t.id, t.planned_for]),
    [
      ['t215', '2026-11-24'],
      ['t216', 'inbox'],
    ],
  )
  assert.ok(!callTool(DAY_TOOLS, { id: 'c', name: 'get_today', arguments: { date: '2026-11-21' } }, ctx).ok, 'no past days')
})

test('week_balance: too full against capacity now, big-event days to keep light, and only what can move', () => {
  const w = day(busy(), 'week_balance')
  assert.deepEqual(w.too_full, ['2026-11-23', '2026-11-25'])
  assert.deepEqual(w.keep_light, ['2026-11-26'])
  const d = (date: string) => w.days.find((x: { date: string }) => x.date === date)
  // Monday: the sync and the bank call have a time, the gym repeats — only the bike light can move
  assert.deepEqual(
    d('2026-11-23').could_move.map((t: { id: string }) => t.id),
    ['t223'],
  )
  assert.deepEqual(
    d('2026-11-26').could_move.map((t: { id: string }) => t.id),
    ['t218'],
  )
  assert.equal(d('2026-11-27').big_event, 'Hand in the client project (due that day)')
  // a normal week is not too full: the state alone makes these days heavy
  const plain = day({ session: startSession(generate().dataset) }, 'week_balance')
  assert.deepEqual(plain.too_full, [])
})

test('find_room: only days that keep every rule and still have room; honest when the week has none', () => {
  const ctx = busy()
  const fridge = day(ctx, 'find_room', { task_id: 't221' })
  assert.deepEqual(
    fridge.fits.map((f: { date: string }) => f.date),
    ['2026-11-29'],
  )
  assert.ok(fridge.fits.every((f: { room_left: number }) => f.room_left >= 0))
  assert.deepEqual(
    fridge.tight.map((f: { date: string }) => f.date),
    ['2026-11-24'],
  )
  const warned = Object.fromEntries(fridge.with_warnings.map((x: { date: string; warnings: string[] }) => [x.date, x.warnings.join(' | ')]))
  assert.match(warned['2026-11-26'], /^big day: .*Exam/)
  assert.match(warned['2026-11-27'], /^big day: .*Hand in the client project" due that day/)
  // today after a short night: it would fit, but leave nothing (Week 15; live run 4.12: the bike light)
  assert.match(warned['2026-11-22'], /^no room after a short night: 2026-11-22 would hold/)

  const passport = day(ctx, 'find_room', { task_id: 't219' })
  assert.deepEqual(passport.fits, [])
  assert.match(passport.hint, /look further \(within_days 14\)/)
  assert.equal(day(ctx, 'find_room', { task_id: 't219', within_days: 14 }).fits[0].date, '2026-11-30')

  // the gym can only be 18–20: Tuesday and Thursday are ruled out by the course evenings
  const gym = day(ctx, 'find_room', { task_id: 'b2' })
  assert.deepEqual([gym.ruled_out, gym.ruled_out_by], [2, ['Gym only in the evening, 18:00–20:00']])
  assert.equal(ctx.session.pending.length + ctx.session.journal.length, 0, 'looking changes nothing')
})

test('find_room agrees with move_task: a day it offers is taken without a warning', () => {
  const ctx = busy()
  const to = day(ctx, 'find_room', { task_id: 't223' }).fits[0].date
  const o = callTool(WRITE_TOOLS, { id: 'c', name: 'move_task', arguments: { task_id: 't223', to_date: to } }, ctx)
  const r = (o as { result: { status: string; warnings?: string[] } }).result
  assert.notEqual(r.status, 'rejected')
  assert.equal(r.warnings, undefined)
})

test('the overload warning uses what the day can hold now, and says why', () => {
  const o = callTool(WRITE_TOOLS, { id: 'c', name: 'add_task', arguments: { title: 'Tax forms', sphere: 'admin', size: 'normal', date: '2026-11-23' } }, busy())
  const r = (o as { result: { warnings: string[] } }).result
  assert.ok(
    r.warnings.some((w) => /^overload: 2026-11-23 holds 7 points, a workday ~3\.8 for now \(last night was 6\.6 h/.test(w)),
    JSON.stringify(r),
  )
})

test('the morning in two turns of one conversation: today is answered, the week is lightened through find_room', async () => {
  const rounds: Omit<ToolCall, 'id'>[][] = [
    [
      { name: 'get_today', arguments: {} },
      { name: 'track_request', arguments: { text: 'what do I have today' } },
    ],
    [
      { name: 'close_request', arguments: { request_id: 'r1', outcome: 'answered', why: 'Nothing left today; rest.' } },
      { name: 'finish', arguments: { reply: 'Nothing left for today — Groceries and Mum are done.' } },
    ],
    [
      { name: 'track_request', arguments: { text: 'make the week lighter' } },
      { name: 'week_balance', arguments: {} },
    ],
    [{ name: 'find_room', arguments: { task_id: 't223' } }],
    [{ name: 'move_task', arguments: { task_id: 't223', to_date: '2026-11-29', request_id: 'r2' } }],
    [{ name: 'finish', arguments: { reply: 'Moved the bike light to next Sunday.' } }],
    // nudged once: Wednesday is still too full, Thursday crowds the exam (Monday is fine without the bike light)
    [{ name: 'move_task', arguments: { task_id: 't219', to_date: '2026-11-30', request_id: 'r2' } }],
    // keeps the exam day crowded without naming it: asked once more (Week 15)
    [{ name: 'finish', arguments: { reply: 'Bike light to Sunday, passport to next Monday.' } }],
    [{ name: 'finish', arguments: { reply: 'Bike light to Sunday, passport to next Monday; Thursday, your exam day, stays as it is — the sync and the bank call are fixed.' } }],
  ]
  let i = 0
  const model: ModelClient = {
    model: 'scripted',
    async complete(): Promise<ModelReply> {
      const r = rounds[i++]
      return { text: null, toolCalls: r.map((c, k) => ({ ...c, id: `c${i}-${k}` })), usage: { inputTokens: 0, outputTokens: 0 }, finishReason: 'tool_calls' }
    },
  }
  const conv = startConversation(busyWeek(generate().dataset), 'test')
  const a = await runTurn(model, conv, TODAY)
  const b = await runTurn(model, conv, LIGHTER)
  assert.deepEqual([a.stop, b.stop], ['finished', 'finished'])
  assert.deepEqual(
    b.report.map((r) => [r.id, r.status]),
    [
      ['r1', 'answered'],
      ['r2', 'planned'],
    ],
  )
  // onto a weekend: the code asks, even though the move is small
  assert.equal(conv.calls.find((c) => c.name === 'move_task')!.status, 'waiting_for_confirmation')

  // the first finish after week_balance came back with the days still too full (pending counted in)
  const nudge = conv.calls.filter((c) => c.name === 'finish' && c.status === 'refused')
  assert.equal(nudge.length, 2)
  const tools = conv.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(String(m.content)))
  const said = tools.find((x) => x.still_too_full)
  assert.deepEqual(tools.find((x) => x.kept_without_a_word).kept_without_a_word, ['2026-11-26 Thursday'], 'Wednesday is no longer too full after the passport moved')
  assert.deepEqual(said.still_too_full, ['2026-11-25 Wednesday: 8 points, ~5.1 for now'])
  assert.deepEqual(said.still_crowding_a_big_day, ['2026-11-26 Thursday: 19:00 Exam: UX research course with 1 more'])
  // the second finish is accepted although the exam day stays as it is: the model said why
  assert.equal(b.reply, 'Bike light to Sunday, passport to next Monday; Thursday, your exam day, stays as it is — the sync and the bank call are fixed.')
  assert.equal(b.report[1].changes.length, 2)
})
