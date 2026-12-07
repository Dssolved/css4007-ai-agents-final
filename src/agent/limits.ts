// Week 15: execution limits of the agent loop. All of them are enforced by code; the model only
// hears that it hit one. Per turn: model calls (rounds), tool calls, tool calls in one reply,
// failures of one tool. Per conversation (the whole history is sent on every call, so this is what
// grows): tokens, and the cost in dollars when the model's price is known.
import type { Usage } from '../llm/types.ts'

export interface Price {
  /** USD per 1M input tokens */
  inPerM: number
  /** USD per 1M output tokens */
  outPerM: number
}

export interface Limits {
  /** Model calls in one turn */
  maxRounds: number
  /** Tool calls in one turn */
  maxCalls: number
  /** Tool calls in one model reply; the rest are answered "not run" */
  maxCallsPerRound: number
  /** Failures of one tool in a turn before it is closed for the rest of the turn */
  maxToolFailures: number
  /** Input + output tokens over the whole conversation */
  maxTokens: number
  /** Dollars over the whole conversation; checked only when `price` is known */
  maxCostUsd: number
  price?: Price
}

export const DEFAULT_LIMITS: Limits = {
  maxRounds: 12,
  maxCalls: 40,
  maxCallsPerRound: 16,
  maxToolFailures: 3,
  maxTokens: 400_000,
  maxCostUsd: 0.05,
}

/** A number is the old `maxRounds` argument */
export const limitsOf = (l: number | Partial<Limits> = {}): Limits => ({ ...DEFAULT_LIMITS, ...(typeof l === 'number' ? { maxRounds: l } : l) })

export interface Spent {
  inputTokens: number
  outputTokens: number
  modelCalls: number
  toolCalls: number
}

export const nothingSpent = (): Spent => ({ inputTokens: 0, outputTokens: 0, modelCalls: 0, toolCalls: 0 })

export function addUsage(s: Spent, u: Usage) {
  s.inputTokens += u.inputTokens
  s.outputTokens += u.outputTokens
  s.modelCalls++
}

export const tokensOf = (s: Spent) => s.inputTokens + s.outputTokens

/** Dollars, or null when the price is unknown */
export const costOf = (s: Spent, price?: Price) => (price ? (s.inputTokens * price.inPerM + s.outputTokens * price.outPerM) / 1e6 : null)

/**
 * Before the next model call: would it go over the budget? Every call re-sends the whole history,
 * so the next one costs at least the input of the last one.
 */
export function overBudget(s: Spent, lastInput: number, l: Limits): string | null {
  const next = tokensOf(s) + lastInput
  if (next > l.maxTokens) return `tokens: ${tokensOf(s)} used, the next call needs ~${lastInput} more, the limit is ${l.maxTokens}`
  const cost = costOf({ ...s, inputTokens: s.inputTokens + lastInput }, l.price)
  if (cost !== null && cost > l.maxCostUsd) return `cost: ~$${cost.toFixed(4)} with the next call, the limit is $${l.maxCostUsd}`
  return null
}

/** The model's price from LLM_PRICE_IN / LLM_PRICE_OUT (USD per 1M tokens), if both are set */
export function priceFromEnv(env: NodeJS.ProcessEnv = process.env): Price | undefined {
  const inPerM = Number(env.LLM_PRICE_IN)
  const outPerM = Number(env.LLM_PRICE_OUT)
  return env.LLM_PRICE_IN && env.LLM_PRICE_OUT && inPerM >= 0 && outPerM >= 0 ? { inPerM, outPerM } : undefined
}
