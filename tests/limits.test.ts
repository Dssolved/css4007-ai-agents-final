import test from 'node:test'
import assert from 'node:assert/strict'
import { generate } from '../src/data/generate.ts'
import { AGENT_TOOLS, resumeTurn, runTurn, startConversation } from '../src/agent/loop.ts'
import { costOf, priceFromEnv } from '../src/agent/limits.ts'
import { formatTrace } from '../src/agent/trace.ts'
import type { ModelClient } from '../src/llm/client.ts'
import { ModelError, type Message, type ModelReply, type ToolCall } from '../src/llm/types.ts'

// Week 15: limits, failure handling and the execution trace of the agent loop. Mira, today Sunday
// 2026-11-22; "Fix the bike light" (t223) waits in the inbox; Thursday evening is a course evening.

type Call = Omit<ToolCall, 'id'>
const c = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args })

/** Replays rounds; an Error in the script is thrown instead of a reply (the provider is down) */
function scripted(rounds: (Call[] | string | Error)[], tokens = { inputTokens: 0, outputTokens: 0 }): ModelClient & { seen: Message[][] } {
  let i = 0
  const seen: Message[][] = []
  return {
    model: 'scripted',
    seen,
    async complete(messages): Promise<ModelReply> {
      seen.push(structuredClone(messages))
      const r = rounds[i++] ?? 'Done.'
      if (r instanceof Error) throw r
      return typeof r === 'string'
        ? { text: r, toolCalls: [], usage: tokens, finishReason: 'stop' }
        : { text: null, toolCalls: r.map((x, k) => ({ ...x, id: `c${i}-${k}` })), usage: tokens, finishReason: 'tool_calls' }
    },
  }
}
const conv = () => startConversation(generate().dataset, 'test')

/** Every tool call of the model has its answer, in order — or the next request to the provider fails */
function answered(messages: Message[]) {
  for (const [i, m] of messages.entries()) {
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue
    const next = messages.slice(i + 1, i + 1 + m.toolCalls.length)
    assert.deepEqual(next.map((x) => (x.role === 'tool' ? x.toolCallId : x.role)), m.toolCalls.map((x) => x.id))
  }
}

test('the token budget stops the turn before a call that would go over it', async () => {
  const model = scripted(Array(10).fill([c('get_rhythm')]), { inputTokens: 1000, outputTokens: 50 })
  const t = await runTurn(model, conv(), '…', { maxTokens: 3000 })
  // 2 calls = 2100 tokens; the third needs ~1000 more
  assert.deepEqual([t.stop, t.rounds, model.seen.length], ['budget', 2, 2])
  assert.match(t.detail!, /tokens: 2100 used, the next call needs ~1000 more, the limit is 3000/)
  assert.deepEqual(t.spent, { inputTokens: 2000, outputTokens: 100, modelCalls: 2, toolCalls: 2 })
})

test('the dollar budget, when the price is known; without a price only tokens are counted', async () => {
  const price = { inPerM: 0.1, outPerM: 0.4 }
  const t = await runTurn(scripted(Array(10).fill([c('get_rhythm')]), { inputTokens: 100_000, outputTokens: 1000 }), conv(), '…', { price, maxCostUsd: 0.025, maxTokens: 10_000_000 })
  assert.equal(t.stop, 'budget')
  assert.match(t.detail!, /cost: ~\$0\.03\d+ with the next call, the limit is \$0\.025/)
  assert.equal(costOf(t.spent), null)
  assert.equal(costOf(t.spent, price), 0.0208)
  assert.deepEqual(priceFromEnv({ LLM_PRICE_IN: '0.1', LLM_PRICE_OUT: '0.4' }), price)
  assert.equal(priceFromEnv({ LLM_PRICE_IN: '0.1' }), undefined)
})

test('tool calls: at most N in one reply (the rest answered "not run"), at most M in a turn', async () => {
  const cv = conv()
  const many = await runTurn(scripted([Array(10).fill(c('get_rhythm')), [c('track_request', { text: 'x' })], [c('close_request', { request_id: 'r1', outcome: 'answered', why: 'ok' }), c('finish', { reply: 'ok' })]]), cv, '…', { maxCallsPerRound: 8 })
  assert.equal(many.stop, 'finished')
  const first = cv.calls.filter((x) => x.round === 1)
  assert.equal(first.length, 10)
  assert.deepEqual(first.slice(8).map((x) => x.error), Array(2).fill('not run: at most 8 tool calls in one reply'))
  assert.equal(many.spent.toolCalls, 11, 'calls that were not run are not counted')
  answered(cv.messages)

  const busy = await runTurn(scripted(Array(10).fill(Array(3).fill(c('get_rhythm')))), conv(), '…', { maxCalls: 5 })
  assert.deepEqual([busy.stop, busy.rounds, busy.spent.toolCalls, busy.detail], ['call_limit', 2, 5, '5 tool calls'])
})

test('a tool that keeps failing is closed for the rest of the turn; the model is told and finishes without it', async () => {
  const plan = AGENT_TOOLS.find((t) => t.name === 'get_plan')!
  const run = plan.run
  plan.run = () => {
    throw new Error('the plan store is not answering')
  }
  try {
    const cv = conv()
    const model = scripted([
      [c('track_request', { text: 'what is on Wednesday?' })],
      [c('get_plan', { from: '2026-11-25', to: '2026-11-25' })],
      [c('get_plan', { from: '2026-11-25', to: '2026-11-25' })],
      [c('get_plan', { from: '2026-11-24', to: '2026-11-26' })],
      [c('get_plan', { from: '2026-11-25', to: '2026-11-25' })],
      [c('close_request', { request_id: 'r1', outcome: 'left_open', why: 'I could not read your plan right now.' }), c('finish', { reply: 'Sorry — I could not open your plan.' })],
    ])
    const t = await runTurn(model, cv, 'What is on Wednesday?')
    assert.equal(t.stop, 'finished')
    assert.deepEqual(
      cv.calls.filter((x) => x.name === 'get_plan').map((x) => x.error!.slice(0, 40)),
      [...Array(3).fill('Tool failed: the plan store is not answe'), 'not run: get_plan failed 3 times in this']
    )
    assert.match(JSON.parse((model.seen[5].at(-1) as { content: string }).content).error, /closed until the next one\. Do without it, or finish/)
    assert.equal(t.report[0].status, 'left_open')
    assert.equal(t.spent.toolCalls, 6)

    // the next turn opens it again
    plan.run = run
    const next = await runTurn(scripted([[c('get_plan', { from: '2026-11-25', to: '2026-11-25' })], [c('finish', { reply: 'ok' })]]), cv, 'And now?')
    assert.equal(cv.calls.at(-2)!.ok, true)
    assert.equal(next.stop, 'finished')
  } finally {
    plan.run = run
  }
})

test('the model fails mid-turn: the turn stops, nothing done is lost, and resuming finishes it', async () => {
  const cv = conv()
  const down = scripted([
    [c('track_request', { text: 'fix the bike light' })],
    [c('move_task', { task_id: 't223', to_date: '2026-11-25', request_id: 'r1' })],
    new ModelError('server', 'HTTP 503: overloaded', 503),
  ])
  const t = await runTurn(down, cv, 'Fix the bike light this week.')
  assert.deepEqual([t.stop, t.rounds, t.detail], ['model_error', 3, 'server: HTTP 503: overloaded'])
  assert.equal(t.report[0].status, 'planned', 'the proposal made before the failure is kept')
  assert.equal(cv.session.pending.length, 1)
  answered(cv.messages)

  const back = scripted([[c('finish', { reply: 'The bike light is on Wednesday — waiting for your OK.' })]])
  const r = await resumeTurn(back, cv)
  assert.equal(r.stop, 'finished')
  assert.equal(back.seen[0].filter((m) => m.role === 'user').length, 1, 'no new message from the person')
  assert.equal(cv.session.pending.length, 1, 'the same proposal, not a second one')

  const lines = formatTrace(cv.trace)
  assert.match(lines, /! server: HTTP 503: overloaded\n {2}stop: model_error/)
  assert.match(lines, /app → model: turn resumed/)

  // not an outage but a bug in our code: it is not swallowed
  await assert.rejects(runTurn(scripted([new TypeError('x is undefined')]), conv(), '…'), TypeError)
})

test('the trace shows what the model did and what the code decided, step by step', async () => {
  const cv = conv()
  const model = scripted(
    [
      [c('track_request', { text: 'gym twice', times: 2 })],
      [c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-25', request_id: 'r1' }), c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-26', request_id: 'r1' })],
      [c('finish', { reply: 'Done!' })],
      'Gym on Wednesday and Friday.',
      [c('add_task', { title: 'Gym', sphere: 'health', size: 'normal', date: '2026-11-27', request_id: 'r1' }), c('finish', { reply: 'Gym on Wednesday and Friday.' })],
    ],
    { inputTokens: 500, outputTokens: 20 }
  )
  const t = await runTurn(model, cv, 'Gym twice this week.', { price: { inPerM: 0.1, outPerM: 0.4 } })
  assert.equal(t.stop, 'finished')
  const lines = formatTrace(cv.trace).split('\n')
  assert.equal(lines[0], 'turn 1 — "Gym twice this week."')
  assert.match(lines[1], /^ {2}r1 model \d+ ms · 500 in \/ 20 out · tool_calls → track_request$/)
  const text = lines.join('\n')
  assert.match(text, /✓ add_task\{.*"2026-11-25".*\} → waits for the person \(p1\): new task/)
  assert.match(text, /✓ add_task\{.*"2026-11-26".*\} → rejected: Gym only in the evening, 18:00–20:00/)
  assert.match(text, /✓ finish\{"reply":"Done!"\} → finish refused: open r1/)
  assert.match(text, /r4 model .* · stop · "Gym on Wednesday and Friday\."\n {2}r4 {3}app → model: Call finish with your reply\./)
  assert.match(lines.at(-1)!, /^ {2}stop: finished · so far 5 model calls, 6 tool calls, 2600 tokens, \$0\.0003$/)
})
