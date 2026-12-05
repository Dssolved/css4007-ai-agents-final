// Week 14: where the person's "usual" ends. A norm taken over a window that a change in life falls
// into mixes the old life and the new one and blurs the very difference being asked about (Mira:
// two heavy weeks from 2026-11-09; a 30-day "usual" already holds them). So the code looks for the
// day a metric moved, and the agent compares "lately" with the days BEFORE that day.
//
// Method — simple on purpose: over the last `daysBack` days, every split with at least
// MIN_BEFORE days of data before and MIN_AFTER after is scored by how far the median after it sits
// from the median before it, in units of the usual spread before it. The best split counts as a
// change when the score reaches STRONG. Several metrics moving around the same days is a change in
// life — `commonChange` takes the middle of their dates.
import { addDays, daysBetween, type LogicalDate } from '../data/time.ts'
import type { Dataset } from '../data/types.ts'
import { METRICS, fmtOf } from '../tools/read.ts'

export const MIN_BEFORE = 10
export const MIN_AFTER = 7
/** The median after the split is at least this many usual spreads away from the median before */
export const STRONG = 1.5
/** Smallest spread per unit, so a metric that is nearly always the same (0 min of late screens) still compares */
const MIN_SPREAD = { time: 10, hours: 0.25, level: 0.05, minutes: 10, count: 500, points: 1 } as const

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b)
function quantile(s: number[], q: number) {
  const i = (s.length - 1) * q
  const lo = Math.floor(i)
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo)
}

export interface Change {
  metric: string
  /** First day of the new level */
  from: LogicalDate
  /** How many usual spreads the median moved (sign = direction) */
  score: number
  strong: boolean
  before: { from: LogicalDate; to: LogicalDate; days: number; median: string | number | null; usual_range: (string | number | null)[] }
  after: { from: LogicalDate; to: LogicalDate; days: number; median: string | number | null }
}

export function changeOf(ds: Dataset, metric: string, daysBack = 60): Change | null {
  const m = METRICS[metric]
  const start = addDays(ds.today, -(daysBack - 1))
  const series = ds.days
    .filter((d) => d.date >= start && d.date <= ds.today)
    .map((d) => [d.date, m.of(d, ds)] as const)
    .filter((x): x is readonly [string, number] => x[1] !== null && Number.isFinite(x[1]))
  let best: { i: number; score: number } | null = null
  for (let i = MIN_BEFORE; i <= series.length - MIN_AFTER; i++) {
    const b = sorted(series.slice(0, i).map((x) => x[1]))
    const a = sorted(series.slice(i).map((x) => x[1]))
    const spread = Math.max(quantile(b, 0.75) - quantile(b, 0.25), MIN_SPREAD[m.unit])
    const score = (quantile(a, 0.5) - quantile(b, 0.5)) / spread
    if (!best || Math.abs(score) > Math.abs(best.score)) best = { i, score }
  }
  if (!best) return null
  const fmt = fmtOf(metric)
  const b = sorted(series.slice(0, best.i).map((x) => x[1]))
  const a = sorted(series.slice(best.i).map((x) => x[1]))
  const from = series[best.i][0]
  return {
    metric,
    from,
    score: Math.round(best.score * 10) / 10,
    strong: Math.abs(best.score) >= STRONG,
    before: { from: series[0][0], to: addDays(from, -1), days: b.length, median: fmt(quantile(b, 0.5)), usual_range: [fmt(quantile(b, 0.25)), fmt(quantile(b, 0.75))] },
    after: { from, to: ds.today, days: a.length, median: fmt(quantile(a, 0.5)) },
  }
}

/** A change in life: the middle of the dates where at least `minMetrics` metrics moved strongly */
export function commonChange(ds: Dataset, daysBack = 60, minMetrics = 3): { from: LogicalDate; metrics: string[]; spread_days: number } | null {
  const strong = Object.keys(METRICS)
    .map((k) => changeOf(ds, k, daysBack))
    .filter((c): c is Change => !!c?.strong)
    .sort((x, y) => x.from.localeCompare(y.from))
  if (strong.length < minMetrics) return null
  const mid = strong[Math.floor((strong.length - 1) / 2)].from
  // metrics whose change is within a week of the middle — the rest moved for their own reasons
  const near = strong.filter((c) => Math.abs(daysBetween(mid, c.from)) <= 7)
  if (near.length < minMetrics) return null
  const dates = near.map((c) => c.from)
  return { from: mid, metrics: near.map((c) => c.metric), spread_days: daysBetween(dates[0], dates[dates.length - 1]) }
}
