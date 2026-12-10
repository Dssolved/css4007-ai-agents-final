// Week 15: stricter validation, from the live runs of Weeks 14–15. Mira, today Sunday 2026-11-22;
// the gym (t207, a habit) is planned on Monday 23rd; "Fix the bike light" (t223) waits in the inbox.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generate } from '../src/data/generate.ts'
import { formatReport, namesDate, runTurn, startConversation } from '../src/agent/loop.ts'
import type { ModelClient } from '../src/llm/client.ts'
import type { ModelReply, ToolCall } from '../src/llm/types.ts'

type Call = Omit<ToolCall, 'id'>
const c = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args })
function scripted(rounds: (Call[] | string)[]): ModelClient {
  let i = 0
  return {
    model: 'scripted',
    async complete(): Promise<ModelReply> {
      const r = rounds[i++] ?? 'Done.'
      const usage = { inputTokens: 0, outputTokens: 0 }
      return typeof r === 'string' ? { text: r, toolCalls: [], usage, finishReason: 'stop' } : { text: null, toolCalls: r.map((x, k) => ({ ...x, id: `c${i}-${k}` })), usage, finishReason: 'tool_calls' }
    },
  }
}
const conv = () => startConversation(generate().dataset, 'test')

test('one waiting change per task: a second move of the same task is refused (live run 7.12: the gym to Wed, Fri and Sat at once)', async () => {
  const cv = conv()
  await runTurn(
    scripted([
      [c('track_request', { text: 'gym twice', times: 2 })],
      [c('move_task', { task_id: 't207', to_date: '2026-11-25', request_id: 'r1' }), c('move_task', { task_id: 't207', to_date: '2026-11-27', request_id: 'r1' })],
    ]),
    cv,
    '…',
    3,
  )
  assert.equal(cv.calls[1].status, 'waiting_for_confirmation')
  assert.match(cv.calls[2].error!, /"Gym" already has a change waiting for the person \(p1: Move "Gym": 2026-11-23 → 2026-11-25\)\. One change per task; for a habit wanted more often, add_task another session/)
  assert.equal(cv.session.pending.length, 1)
})

test('a change filed under the wrong request is refused with the right id (live run 7.12: the bike light as "gym twice")', async () => {
  const cv = conv()
  await runTurn(
    scripted([
      [c('track_request', { text: 'gym twice this week', times: 2 }), c('track_request', { text: 'the bike light is STILL not fixed' }), c('track_request', { text: 'sort my week please' })],
      [
        c('move_task', { task_id: 't223', to_date: '2026-11-25', request_id: 'r1' }),
        c('move_task', { task_id: 't223', to_date: '2026-11-25', request_id: 'r2' }),
        // a request that names nothing in particular takes any change
        c('add_task', { title: 'Call the bank about my card', sphere: 'admin', size: 'small', date: '2026-11-24', request_id: 'r3' }),
        // like no request, but "gym twice" is about the gym (live run 8.12: laundry as one of the two)
        c('move_task', { task_id: 't213', to_date: '2026-11-25', request_id: 'r1' }),
        c('move_task', { task_id: 't213', to_date: '2026-11-25' }),
      ],
    ]),
    cv,
    '…',
    3,
  )
  const [, , , wrong, right, any, laundry, free] = cv.calls
  assert.equal(wrong.error, '"Fix the bike light" looks like r2 "the bike light is STILL not fixed", not r1 "gym twice this week" — pass request_id r2')
  assert.equal(right.status, 'waiting_for_confirmation')
  assert.equal(any.status, 'waiting_for_confirmation')
  assert.equal(laundry.error, '"Laundry" is not what r1 "gym twice this week" is about. File it under the request it serves, or without request_id if it serves none')
  assert.equal(free.status, 'done', 'without a request it runs as usual')
})

test('a request to lighten the week takes any task, even when it names the exam (eval run 10.12)', async () => {
  const cv = conv()
  await runTurn(
    scripted([
      [c('track_request', { text: 'Make the week ahead lighter, it feels like too much with the exam and the hand-in' })],
      [c('move_task', { task_id: 't213', to_date: '2026-11-25', request_id: 'r1' })],
    ]),
    cv,
    '…',
    3,
  )
  assert.ok(cv.calls[1].ok, cv.calls[1].error)
})

test('count_existing: the gym already planned counts for "gym twice"; nothing changes (open question of Week 14)', async () => {
  const cv = conv()
  const t = await runTurn(
    scripted([
      [c('track_request', { text: 'gym twice this week', times: 2 }), c('track_request', { text: 'fix the bike light' })],
      [
        c('count_existing', { task_id: 't207', request_id: 'r1' }),
        c('count_existing', { task_id: 't207', request_id: 'r1' }), // twice the same
        c('count_existing', { task_id: 't223', request_id: 'r2' }), // no day yet
        c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-25', request_id: 'r1' }),
      ],
      [c('close_request', { request_id: 'r2', outcome: 'left_open', why: 'later' }), c('finish', { reply: 'Monday stays, Wednesday is new.' })],
    ]),
    cv,
    'Gym twice this week.',
  )
  assert.equal(t.stop, 'finished')
  const [, , kept, twice, noDay] = cv.calls
  assert.equal(kept.ok, true)
  assert.match(twice.error!, /already counts for a request/)
  assert.match(noDay.error!, /"Fix the bike light" is not planned between today and a week ahead/)
  assert.equal(t.report[0].status, 'planned')
  assert.match(formatReport(t.report), /✓ r1 "gym twice this week" — planned 2 of 2\n {4}- "Gym" on 2026-11-23 \(already in your plan, t207\)\n {4}- .*Gym.*2026-11-25 \(waits for your OK, p1\)/)
  assert.equal(cv.session.dataset.tasks.find((x) => x.id === 't207')!.date, '2026-11-23', 'counting changes nothing')
})

test('namesDate: a reply names a day by its date, weekday or day of the month', () => {
  for (const s of ['Wednesday stays full', 'I kept Wed as it is', 'on 2026-11-25', 'November 25 is busy', 'the 25th stays']) assert.ok(namesDate(s, '2026-11-25'), s)
  for (const s of ['the exam day stays', 'mid-week is busy', 'on the 2nd']) assert.ok(!namesDate(s, '2026-11-25'), s)
})
