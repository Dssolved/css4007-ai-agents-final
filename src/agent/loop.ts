// Week 14: the agent loop. A conversation is a Session (plan, journal, checklist) plus the
// messages and the list of what the person asked for. The model works in rounds — read, propose,
// see what the code decided, re-plan — and the code keeps the list: the model cannot finish while
// a request has neither a change nor an honest word about why it stays open (live run 28.11: "gym
// twice" silently fell out of the plan).
//
// The person's "no" on the checklist is a turn too (`answerChecklist`): what they unticked opens
// its request again and the model re-plans it or says why it stays open.
//
// A turn stops at the first of:
//   finished    — `finish` accepted: every request planned, answered or left open with a reason
//   unfinished  — `finish` refused MAX_REFUSED times; the code's report shows what is still open
//   repeating   — the model retried a change it had already made or been refused, MAX_REPEATS times
//   no_finish   — the model stopped calling tools twice without `finish`; its text is the reply
//   round_limit — maxRounds model calls in this turn
import type { Dataset } from '../data/types.ts'
import type { ModelClient } from '../llm/client.ts'
import type { Message, ToolCall } from '../llm/types.ts'
import { callTool, specOf, toolMessage, type Tool, type ToolOutcome } from '../tools/registry.ts'
import { READ_TOOLS, type ReadCtx } from '../tools/read.ts'
import { WRITE_TOOLS, type WriteCtx } from '../tools/write.ts'
import { NOTE_TOOLS } from '../tools/notes.ts'
import { balanceOf, DAY_TOOLS } from '../tools/day.ts'
import { confirm, startSession, type Session } from './journal.ts'

export const MAX_REQUESTS = 12
export const MAX_REFUSED = 3
export const MAX_REPEATS = 3
const WRITES = new Set(WRITE_TOOLS.map((t) => t.name))

export interface Request {
  id: string
  /** The person's words */
  text: string
  /** How many changes it needs ("gym twice" → 2) */
  times: number
  /** Closed without (enough) changes, with the model's reason */
  closed?: { outcome: 'answered' | 'left_open'; why: string }
  /** Proposals the code refused for it, with the broken rule */
  refused: string[]
}

/** A change made for a request: a journal entry (done) or a checklist item (waiting) */
export interface Link {
  requestId: string | null
  /** journal id (j…) or proposal id (p…) */
  ref: string
  summary: string
  state: 'done' | 'waiting' | 'said_no'
  /** The call that made it — to catch the same change offered again */
  key: string
}

export interface CallLog {
  round: number
  name: string
  args: unknown
  ok: boolean
  status?: string
  error?: string
}

export interface Conversation {
  session: Session
  messages: Message[]
  requests: Request[]
  links: Link[]
  calls: CallLog[]
  /** Write calls already made: key → what happened */
  tried: Map<string, string>
  /** week_balance was looked at: finish nudges once while days stay too full (MORNING, Week 14) */
  balance?: 'looked' | 'nudged'
}

export type StopReason = 'finished' | 'unfinished' | 'repeating' | 'no_finish' | 'round_limit'

export interface TurnResult {
  stop: StopReason
  reply: string | null
  report: RequestReport[]
  rounds: number
}

type LoopCtx = ReadCtx & WriteCtx & { conv: Conversation; finish?: { reply: string } }

export function startConversation(ds: Dataset, system: string): Conversation {
  const session = startSession(ds)
  return { session, messages: [{ role: 'system', content: system }], requests: [], links: [], calls: [], tried: new Map() }
}

// ── the person's requests ───────────────────────────────────────────────────────────────────────

export interface RequestReport {
  id: string
  text: string
  status: 'planned' | 'answered' | 'left_open' | 'partly' | 'open'
  changes: { ref: string; summary: string; state: 'done' | 'waiting' }[]
  times: number
  why?: string
  refused: string[]
}

const live = (conv: Conversation, id: string) => conv.links.filter((l) => l.requestId === id && l.state !== 'said_no') as (Link & { state: 'done' | 'waiting' })[]

/** What happened to each request — computed by code from the journal and checklist, not from the model's words */
export function requestReport(conv: Conversation): RequestReport[] {
  return conv.requests.map((r) => {
    const changes = live(conv, r.id).map(({ ref, summary, state }) => ({ ref, summary, state }))
    const status = changes.length >= r.times ? 'planned' : r.closed ? r.closed.outcome : changes.length ? 'partly' : 'open'
    return { id: r.id, text: r.text, status, changes, times: r.times, ...(r.closed && status !== 'planned' ? { why: r.closed.why } : {}), refused: r.refused }
  })
}

/** The per-request list the person sees under the reply */
export function formatReport(report: RequestReport[]): string {
  if (!report.length) return '(no requests were tracked)'
  const STATE = { done: 'done', waiting: 'waits for your OK' }
  return report
    .map((r) => {
      const head = `${r.id} "${r.text}"`
      const changes = r.changes.map((c) => `\n    - ${c.summary} (${STATE[c.state]}, ${c.ref})`).join('')
      const count = r.times > 1 ? ` ${r.changes.length} of ${r.times}` : ''
      switch (r.status) {
        case 'planned':
          return `✓ ${head} — planned${count}${changes}`
        case 'answered':
          return `✓ ${head} — answered in the reply${r.why ? `: ${r.why}` : ''}`
        case 'left_open':
          return `○ ${head} — left open${count ? `,${count} planned` : ''}: ${r.why}${changes}`
        default:
          return `✗ ${head} — nothing yet${count ? `,${count} planned` : ''}${changes}`
      }
    })
    .join('\n')
}

const unresolved = (conv: Conversation) => requestReport(conv).filter((r) => r.status === 'open' || r.status === 'partly')

// ── tools of the loop itself ────────────────────────────────────────────────────────────────────

const trackRequest: Tool<LoopCtx, { text: string; times?: number }> = {
  name: 'track_request',
  description:
    'Write down ONE separate thing the person asked for, in their words, before planning. Call it once per request (a brain dump has several). "times" when they want it more than once ("gym twice" → 2). Returns the request_id to pass to add_task / move_task / schedule_reminder.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', maxLength: 120, description: 'The request in the person’s words' },
      times: { type: 'integer', minimum: 1, maximum: 7, description: 'How many times this week (default 1)' },
    },
    required: ['text'],
    additionalProperties: false,
  },
  permission: 'read',
  check: (a, { conv }) => (conv.requests.length >= MAX_REQUESTS && !conv.requests.some((r) => r.text === a.text) ? `at most ${MAX_REQUESTS} requests` : null),
  run: (a, { conv }) => {
    const same = conv.requests.find((r) => r.text.toLowerCase() === a.text.toLowerCase())
    if (same) return { request_id: same.id, note: 'Already tracked.' }
    const r: Request = { id: `r${conv.requests.length + 1}`, text: a.text, times: a.times ?? 1, refused: [] }
    conv.requests.push(r)
    return { request_id: r.id, times: r.times }
  },
}

const closeRequest: Tool<LoopCtx, { request_id: string; outcome: 'answered' | 'left_open'; why: string }> = {
  name: 'close_request',
  description:
    'Close a request that gets no (more) changes: "answered" — it needed only words in your reply (a worry, a question); "left_open" — it cannot fit this week or the person should decide; say why in one sentence they will read.',
  parameters: {
    type: 'object',
    properties: {
      request_id: { type: 'string', maxLength: 10, description: 'Id from track_request' },
      outcome: { type: 'string', enum: ['answered', 'left_open'] },
      why: { type: 'string', maxLength: 200, description: 'One sentence for the person' },
    },
    required: ['request_id', 'outcome', 'why'],
    additionalProperties: false,
  },
  permission: 'read',
  check: (a, { conv }) => (conv.requests.some((r) => r.id === a.request_id) ? null : `there is no request "${a.request_id}"; ids: ${conv.requests.map((r) => r.id).join(', ') || 'none yet'}`),
  run: (a, { conv }) => {
    const r = conv.requests.find((x) => x.id === a.request_id)!
    r.closed = { outcome: a.outcome, why: a.why }
    return { request_id: r.id, status: requestReport(conv).find((x) => x.id === r.id)!.status }
  },
}

const finish: Tool<LoopCtx, { reply: string }> = {
  name: 'finish',
  description:
    'End your turn with the reply to the person. Refused while a request has neither enough changes nor close_request. The person also sees a list per request made by the code, so do not repeat that list.',
  parameters: {
    type: 'object',
    properties: { reply: { type: 'string', maxLength: 2000, description: 'Your reply: what you planned and why, the warnings, one question' } },
    required: ['reply'],
    additionalProperties: false,
  },
  permission: 'read',
  run: (a, ctx) => {
    const { conv } = ctx
    if (!conv.requests.length)
      return { status: 'refused', note: 'Track the person’s requests first (track_request, one per thing asked), then plan or close each.' }
    const open = unresolved(conv)
    if (open.length)
      return {
        status: 'refused',
        open: open.map((r) => ({ request_id: r.id, text: r.text, planned: `${r.changes.length} of ${r.times}`, refused_so_far: r.refused })),
        note: 'Each of these needs a change that is done or waiting, or close_request with an honest reason. A rejected proposal does not count.',
      }
    // Asked to lighten the week: once, the days still too full come back — move something or say why
    if (conv.balance === 'looked') {
      const b = balanceOf(conv.session)
      if (b.too_full.length || b.keep_light.length) {
        conv.balance = 'nudged'
        return {
          status: 'refused',
          still_too_full: b.days.filter((d) => b.too_full.includes(d.date)).map((d) => `${d.date} ${d.weekday}: ${d.points} points, ~${d.capacity_now} for now`),
          still_crowding_a_big_day: b.days.filter((d) => b.keep_light.includes(d.date)).map((d) => `${d.date} ${d.weekday}: ${d.big_event} with ${d.tasks.length - 1} more`),
          note: 'Move something off these days (find_room, within_days 14 if the week has no room, then move_task) — or keep them and say why in your reply. Next time finish is accepted either way.',
        }
      }
    }
    ctx.finish = { reply: a.reply }
    return { status: 'finished' }
  },
}

export const LOOP_TOOLS = [trackRequest, closeRequest, finish] as Tool<LoopCtx>[]
export const AGENT_TOOLS = [...READ_TOOLS, ...DAY_TOOLS, ...WRITE_TOOLS, ...NOTE_TOOLS, ...LOOP_TOOLS] as Tool<LoopCtx>[]

// ── the loop ────────────────────────────────────────────────────────────────────────────────────

/** Same tool, same arguments (request_id aside) — the same change */
const keyOf = (c: ToolCall) => {
  const { request_id: _, ...rest } = (c.arguments ?? {}) as Record<string, unknown>
  return `${c.name}(${JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]))})`
}

/** Before a write runs: a request id that does not exist, or a change already made / refused */
function preflight(conv: Conversation, call: ToolCall): string | null {
  if (!WRITES.has(call.name)) return null
  const rid = (call.arguments as { request_id?: unknown } | null)?.request_id
  if (typeof rid === 'string' && !conv.requests.some((r) => r.id === rid)) return `there is no request "${rid}"; ids: ${conv.requests.map((r) => r.id).join(', ') || 'none — call track_request first'}`
  const before = conv.tried.get(keyOf(call))
  return before ? `you already made exactly this call (${before}). Do something different, or close the request with the reason.` : null
}

/** After a write ran: remember it, link it to its request */
function afterWrite(conv: Conversation, call: ToolCall, o: ToolOutcome) {
  const key = keyOf(call)
  const rid = ((call.arguments as { request_id?: string }).request_id ?? null) as string | null
  if (!o.ok) {
    conv.tried.set(key, `error: ${o.error}`)
    return
  }
  const r = o.result as { status: string; summary: string; journal_id?: string; proposal_id?: string; broken?: string[] }
  if (r.status === 'rejected') {
    conv.tried.set(key, `rejected: ${r.broken!.join('; ')}`)
    const req = conv.requests.find((x) => x.id === rid)
    if (req) req.refused.push(`${r.summary} — ${r.broken!.join('; ')}`)
    return
  }
  const ref = r.journal_id ?? r.proposal_id!
  conv.tried.set(key, `${r.status}, ${ref}`)
  conv.links.push({ requestId: rid, ref, summary: r.summary, state: r.status === 'done' ? 'done' : 'waiting', key })
}

/**
 * One turn: the person's message, then rounds until a stop condition. `log` gets one line per
 * tool call (the demos print it; tests pass a no-op).
 */
export async function runTurn(client: ModelClient, conv: Conversation, userMessage: string, maxRounds = 12, log: (line: string) => void = () => {}): Promise<TurnResult> {
  conv.messages.push({ role: 'user', content: userMessage })
  const tools = AGENT_TOOLS.map(specOf)
  let refused = 0
  let repeats = 0
  let silent = 0
  const end = (stop: StopReason, reply: string | null, rounds: number): TurnResult => ({ stop, reply, report: requestReport(conv), rounds })

  for (let round = 1; round <= maxRounds; round++) {
    const reply = await client.complete(conv.messages, tools)
    conv.messages.push({ role: 'assistant', content: reply.text, toolCalls: reply.toolCalls })

    if (!reply.toolCalls.length) {
      // Talking without finish: once it is a nudge, twice it is the end of the turn
      if (++silent >= 2) return end('no_finish', reply.text, round)
      const open = unresolved(conv)
      conv.messages.push({
        role: 'user',
        content: `(from the app, not the person) Call finish with your reply.${open.length ? ` Still without an outcome: ${open.map((r) => `${r.id} "${r.text}"`).join(', ')} — plan or close them first.` : ''}${conv.requests.length ? '' : ' Track the requests first (track_request).'}`,
      })
      continue
    }

    const ctx: LoopCtx = { dataset: conv.session.dataset, session: conv.session, conv }
    for (const call of reply.toolCalls) {
      const problem = preflight(conv, call)
      const o: ToolOutcome = problem ? { ok: false, name: call.name, args: call.arguments, kind: 'invalid_args', error: problem } : callTool(AGENT_TOOLS, call, ctx)
      if (call.name === 'week_balance' && !conv.balance) conv.balance = 'looked'
      if (problem?.startsWith('you already made')) repeats++
      else if (WRITES.has(call.name)) afterWrite(conv, call, o)
      const status = o.ok ? (o.result as { status?: string }).status : undefined
      if (call.name === 'finish' && status === 'refused') refused++
      conv.calls.push({ round, name: call.name, args: call.arguments, ok: o.ok, ...(status ? { status } : {}), ...(!o.ok ? { error: o.error } : {}) })
      log(`  ${round}. ${o.ok ? '✓' : '✗'} ${call.name}(${JSON.stringify(call.arguments)})${status ? ' → ' + status : ''}${o.ok ? '' : ' → ' + o.error}`)
      conv.messages.push({ role: 'tool', toolCallId: call.id, content: toolMessage(o) })
    }
    if (ctx.finish) return end('finished', ctx.finish.reply, round)
    if (refused >= MAX_REFUSED) return end('unfinished', reply.text, round)
    if (repeats >= MAX_REPEATS) return end('repeating', reply.text, round)
  }
  return end('round_limit', null, maxRounds)
}

/**
 * The person answers the checklist: ticked items are applied, unticked ones are a "no". The model
 * hears what happened (and the person's words, if any) and re-plans what was refused.
 */
export async function answerChecklist(client: ModelClient, conv: Conversation, ticked: string[], words = '', maxRounds = 12, log?: (line: string) => void) {
  const { applied, skipped, dropped } = confirm(conv.session, ticked)
  for (const e of applied) {
    const l = conv.links.find((x) => x.ref === e.proposal)
    if (l) Object.assign(l, { ref: e.id, state: 'done' })
  }
  const no = conv.links.filter((l) => l.state === 'waiting' && (dropped.includes(l.ref) || skipped.some((s) => s.id === l.ref)))
  for (const l of no) {
    l.state = 'said_no'
    conv.tried.set(l.key, 'the person said no')
  }
  const line = (l: Link) => `${l.ref} ${l.summary}${l.requestId ? ` (for ${l.requestId})` : ''}`
  const message = [
    '(checklist answer)',
    applied.length ? `Applied: ${applied.map((e) => e.summary).join('; ')}.` : 'Nothing applied.',
    no.length ? `Not this: ${no.map(line).join('; ')}.` : '',
    skipped.length ? `Could not apply: ${skipped.map((s) => `${s.summary} — ${s.why}`).join('; ')}.` : '',
    words ? `The person says: "${words}"` : '',
    no.length ? 'Re-plan what was refused in another way, or close its request with the reason. Do not offer the same change again.' : '',
  ]
    .filter(Boolean)
    .join('\n')
  return { applied, dropped, skipped, turn: await runTurn(client, conv, message, maxRounds, log) }
}
