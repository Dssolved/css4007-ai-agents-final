import test from 'node:test'
import assert from 'node:assert/strict'
import { generate } from '../src/data/generate.ts'
import { callTool } from '../src/tools/registry.ts'
import { WRITE_TOOLS } from '../src/tools/write.ts'
import { checklist, markUntrusted, startSession } from '../src/agent/journal.ts'
import { answerChecklist, formatReport, runTurn, startConversation, MAX_REPEATS } from '../src/agent/loop.ts'
import type { ModelClient } from '../src/llm/client.ts'
import type { Message, ModelReply, ToolCall } from '../src/llm/types.ts'

// Mira, today Sunday 2026-11-22. Gym is only 18–20, and on Tue/Thu (course evenings) nothing is
// allowed after 18:00 — so this week the gym fits on Mon (already planned), Wed, Fri, weekend.
// Thursday 26th is her exam (19:00, big). "Fix the bike light" (t223) waits in the inbox.

type Call = Omit<ToolCall, 'id'>
const c = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args })

/** A scripted "model": replays rounds of tool calls (a string = plain text, no tools), then `final` text */
function scripted(rounds: (Call[] | string)[], final = 'Done.'): ModelClient & { seen: Message[][] } {
  let i = 0
  const seen: Message[][] = []
  return {
    model: 'scripted',
    seen,
    async complete(messages): Promise<ModelReply> {
      seen.push(structuredClone(messages))
      const r = rounds[i++] ?? final
      const usage = { inputTokens: 0, outputTokens: 0 }
      return typeof r === 'string'
        ? { text: r, toolCalls: [], usage, finishReason: 'stop' }
        : { text: null, toolCalls: r.map((x, k) => ({ ...x, id: `c${i}-${k}` })), usage, finishReason: 'tool_calls' }
    },
  }
}
const conv = () => startConversation(generate().dataset, 'test')
const lastTool = (m: Message[]) => [...m].reverse().find((x) => x.role === 'tool')!.content as string

test('"gym twice" cannot silently fall out: finish is refused until every request has an outcome (live run 28.11)', async () => {
  const cv = conv()
  const model = scripted([
    [c('track_request', { text: 'gym twice this week', times: 2 }), c('track_request', { text: 'the bike light is STILL not fixed' })],
    [c('move_task', { task_id: 't223', to_date: '2026-11-25', request_id: 'r2' }), c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-25', request_id: 'r1' })],
    [c('finish', { reply: 'All set!' })],
    // re-plan: the second gym on Thursday — the code refuses (course evening closes the window)
    [c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-26', request_id: 'r1' })],
    [c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-27', request_id: 'r1' })],
    [c('finish', { reply: 'Gym on Wednesday and Friday, the bike light on Wednesday too.' })],
  ])
  const t = await runTurn(model, cv, 'Gym twice and the bike light, please.')
  assert.equal(t.stop, 'finished')
  assert.equal(t.reply, 'Gym on Wednesday and Friday, the bike light on Wednesday too.')

  const refusal = JSON.parse(lastTool(model.seen[3]))
  assert.equal(refusal.status, 'refused')
  assert.deepEqual(refusal.open.map((o: { request_id: string; planned: string }) => [o.request_id, o.planned]), [['r1', '1 of 2']])

  const [gym, light] = t.report
  assert.equal(gym.status, 'planned')
  assert.equal(gym.changes.length, 2)
  assert.equal(gym.refused.length, 1)
  assert.match(gym.refused[0], /Gym only in the evening.*closes that window/)
  assert.equal(light.status, 'planned')
  assert.match(formatReport(t.report), /✓ r1 "gym twice this week" — planned 2 of 2/)
})

test('a request that cannot fit is closed with a reason the person reads; a worry is "answered"', async () => {
  const cv = conv()
  const model = scripted([
    [c('track_request', { text: 'gym twice', times: 2 }), c('track_request', { text: "Friday's hand-in scares me" })],
    [c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-25', request_id: 'r1' })],
    [
      c('close_request', { request_id: 'r1', outcome: 'left_open', why: 'Friday evening belongs to the hand-in; one more gym would crowd it.' }),
      c('close_request', { request_id: 'r2', outcome: 'answered', why: 'Talked it through in the reply' }),
      c('finish', { reply: 'One gym on Wednesday…' }),
    ],
  ])
  const t = await runTurn(model, cv, '…')
  assert.equal(t.stop, 'finished')
  assert.deepEqual(t.report.map((r) => r.status), ['left_open', 'answered'])
  const text = formatReport(t.report)
  assert.match(text, /○ r1 "gym twice" — left open, 1 of 2 planned: Friday evening belongs to the hand-in/)
  assert.match(text, /✓ r2 .* — answered in the reply/)
})

test('the person says no on the checklist: the model hears it, cannot offer the same again, re-plans', async () => {
  const cv = conv()
  const model = scripted([
    [c('track_request', { text: 'fix the bike light' })],
    [c('move_task', { task_id: 't223', to_date: '2026-11-24', request_id: 'r1' })],
    [c('finish', { reply: 'Bike light on Tuesday.' })],
    // after the "no"
    [c('move_task', { task_id: 't223', to_date: '2026-11-24', request_id: 'r1' })],
    [c('move_task', { task_id: 't223', to_date: '2026-11-25', request_id: 'r1' })],
    [c('finish', { reply: 'Wednesday then.' })],
  ])
  const first = await runTurn(model, cv, 'Fix the bike light this week.')
  assert.equal(first.stop, 'finished')
  assert.equal(first.report[0].changes[0].state, 'waiting')

  const r = await answerChecklist(model, cv, [], 'Not Tuesday, the doctor already eats that day.')
  assert.deepEqual(r.dropped, ['p1'])
  const heard = model.seen[3].at(-1)!
  assert.equal(heard.role, 'user')
  assert.match(heard.content as string, /Not this: p1 Move "Fix the bike light": inbox → 2026-11-24 \(for r1\)/)
  assert.match(heard.content as string, /The person says: "Not Tuesday/)
  assert.match(lastTool(model.seen[4]), /already made exactly this call \(the person said no\)/)

  assert.equal(r.turn.stop, 'finished')
  assert.equal(r.turn.report[0].status, 'planned')
  assert.deepEqual(r.turn.report[0].changes.map((x) => x.summary), ['Move "Fix the bike light": inbox → 2026-11-25'])
  assert.equal(cv.session.dataset.tasks.find((x) => x.id === 't223')!.date, undefined, 'nothing applied until the next tick')
})

test('ticked items become done in the report; a change made without a request still lands on the checklist', async () => {
  const cv = conv()
  const model = scripted([
    [c('track_request', { text: 'bank call' })],
    [c('add_task', { title: 'Call the bank about my card', sphere: 'admin', size: 'small', date: '2026-11-23', time: '11:00', request_id: 'r1' }), c('move_task', { task_id: 't221', to_date: '2026-11-25' })],
    [c('finish', { reply: 'ok' })],
  ])
  await runTurn(model, cv, '…')
  const r = await answerChecklist(scripted([[c('finish', { reply: 'Great.' })]]), cv, ['p1', 'p2'])
  assert.equal(r.applied.length, 2)
  assert.equal(r.turn.report[0].changes[0].state, 'done')
  assert.match(r.turn.report[0].changes[0].ref, /^j\d+$/)
})

test('stop conditions: repeating a refused change, talking without finish, the round limit, endless refusals', async () => {
  const gymThu = c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-26', request_id: 'r1' })
  const rep = await runTurn(scripted([[c('track_request', { text: 'gym' })], [gymThu], ...Array(MAX_REPEATS).fill([gymThu])]), conv(), '…')
  assert.equal(rep.stop, 'repeating')

  const talk = scripted(['Sure, I will plan it.', 'Here is your week: …'])
  const quiet = await runTurn(talk, conv(), '…')
  assert.equal(quiet.stop, 'no_finish')
  assert.equal(quiet.reply, 'Here is your week: …')
  assert.match(talk.seen[1].at(-1)!.content as string, /from the app.*Call finish.*track_request/)

  const busy = await runTurn(scripted(Array(20).fill([c('get_rhythm')])), conv(), '…', 3)
  assert.deepEqual([busy.stop, busy.rounds, busy.reply], ['round_limit', 3, null])

  const stubborn = await runTurn(scripted([[c('track_request', { text: 'x' })], ...Array(5).fill([c('finish', { reply: 'done' })])]), conv(), '…')
  assert.equal(stubborn.stop, 'unfinished')
  assert.equal(stubborn.report[0].status, 'open')
})

test('a write with a request id that was never tracked does not run', async () => {
  const cv = conv()
  await runTurn(scripted([[c('move_task', { task_id: 't223', to_date: '2026-11-25', request_id: 'r9' })]]), cv, '…', 2)
  assert.equal(cv.session.pending.length, 0)
  assert.match(cv.calls[0].error!, /no request "r9".*track_request first/)
})

test('"untrusted text was read" is said once on top of the checklist, not on every line (live run 28.11)', () => {
  const ctx = { session: startSession(generate().dataset) }
  markUntrusted(ctx.session)
  for (const [id, to] of [['t213', '2026-11-25'], ['t223', '2026-11-24']]) callTool(WRITE_TOOLS, { id: 'c', name: 'move_task', arguments: { task_id: id, to_date: to } }, ctx)
  const list = checklist(ctx.session)
  assert.equal(list.match(/untrusted text .* was read/gi)?.length, 1)
  assert.match(list.split('\n')[1], /^\(Untrusted text/)
  assert.match(list, /\[x\] p1 {2}Move "Laundry": 2026-11-28 → 2026-11-25\n/, 'an item whose only reason was the notes has no reason left')
})

test('anything the agent adds to the day of a fixed big event is a warning (live run 28.11: bike light on exam day)', () => {
  const ctx = { session: startSession(generate().dataset) }
  const o = callTool(WRITE_TOOLS, { id: 'c', name: 'move_task', arguments: { task_id: 't213', to_date: '2026-11-26' } }, ctx)
  const r = (o as { result: { status: string; warnings?: string[] } }).result
  assert.equal(r.status, 'waiting_for_confirmation', 'a warning takes away "by itself"')
  assert.ok(r.warnings!.some((w) => /^big day: "Laundry" shares 2026-11-26 with "Exam: UX research course" at 19:00/.test(w)), JSON.stringify(r))
  // the next proposal, on another day, does not inherit that warning (live run 3.12)
  const next = callTool(WRITE_TOOLS, { id: 'c', name: 'move_task', arguments: { task_id: 't223', to_date: '2026-11-23' } }, ctx)
  const n = (next as { result: { status: string; warnings?: string[]; why?: string[] } }).result
  assert.ok(!(n.warnings ?? []).some((w) => /big day/.test(w)), JSON.stringify(n))
  assert.ok(!n.why!.includes('big day'))
  // its own warning is fair, though: tomorrow after a short night would be full (Week 15)
  assert.match(n.warnings![0], /^no room after a short night: 2026-11-23 would hold 4 points of ~3.8/)
})
