// Week 15: the execution trace. One step per thing that happened in a turn, in order: what the
// model was asked and answered (tokens, time, which tools it called), what each tool call did and
// what the code decided about it, what the app said to the model on its own, errors, and why the
// turn stopped. The model's reply is one line of it; the trace is what to read when a run goes wrong.
import { tokensOf, type Spent } from './limits.ts'

export type TraceStep =
  | { t: 'turn'; turn: number; message: string }
  | { t: 'model'; turn: number; round: number; ms: number; tokensIn: number; tokensOut: number; finish: string; text: string | null; calls: string[] }
  | { t: 'tool'; turn: number; round: number; name: string; args: unknown; ms: number; ok: boolean; decided: string }
  | { t: 'app'; turn: number; round: number; note: string }
  | { t: 'error'; turn: number; round: number; kind: string; message: string }
  | { t: 'stop'; turn: number; round: number; stop: string; detail?: string; spent: Spent; cost: number | null }

const clip = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const json = (x: unknown) => clip(JSON.stringify(x) ?? '', 120)

/** What the code decided about one tool outcome, in one line */
export function decisionOf(ok: boolean, result: unknown, error?: string): string {
  if (!ok) return error ?? 'failed'
  const r = (result ?? {}) as { status?: string; journal_id?: string; proposal_id?: string; broken?: string[]; why?: string[]; warnings?: string[]; open?: { request_id: string }[]; still_too_full?: string[] }
  switch (r.status) {
    case 'done':
      return `done by itself (${r.journal_id})`
    case 'waiting_for_confirmation':
      return `waits for the person (${r.proposal_id})${r.why?.length ? ': ' + r.why.join(', ') : ''}`
    case 'rejected':
      return `rejected: ${r.broken!.join('; ')}`
    case 'refused':
      return `finish refused${r.open ? ': open ' + r.open.map((o) => o.request_id).join(', ') : r.still_too_full ? ': days still too full' : ''}`
    case 'finished':
      return 'finish accepted'
    default:
      return 'ran'
  }
}

export function formatTrace(trace: TraceStep[]): string {
  return trace
    .map((s) => {
      switch (s.t) {
        case 'turn':
          return `turn ${s.turn} — "${clip(s.message, 100)}"`
        case 'model':
          return `  r${s.round} model ${s.ms} ms · ${s.tokensIn} in / ${s.tokensOut} out · ${s.finish}${s.calls.length ? ' → ' + s.calls.join(', ') : ''}${s.text ? ` · "${clip(s.text, 80)}"` : ''}`
        case 'tool':
          return `  r${s.round}   ${s.ok ? '✓' : '✗'} ${s.name}${json(s.args)} → ${clip(s.decided)}`
        case 'app':
          return `  r${s.round}   app → model: ${clip(s.note)}`
        case 'error':
          return `  r${s.round}   ! ${s.kind}: ${clip(s.message)}`
        case 'stop': {
          const cost = s.cost
          return `  stop: ${s.stop}${s.detail ? ` (${s.detail})` : ''} · so far ${s.spent.modelCalls} model calls, ${s.spent.toolCalls} tool calls, ${tokensOf(s.spent)} tokens${cost !== null ? `, $${cost.toFixed(4)}` : ''}`
        }
      }
    })
    .join('\n')
}
