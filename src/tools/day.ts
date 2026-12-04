// Week 14: the morning and the week by state. Three read tools over the session:
//   get_today    — "what do I have today": fixed things, the rest, what is due soon or slipped,
//                  and how much the day can hold NOW (a short night or sleep debt ease it)
//   week_balance — the next seven days against that eased capacity: which days are too full,
//                  which hold a fixed big event, and what on them could move
//   find_room    — for one task, the days it fits without breaking anything (same plan check as
//                  the write tools), so re-balancing is not trial and error against rejections
// They change nothing: moving stays with move_task and its tiers.
import { addDays, weekday, type LogicalDate } from '../data/time.ts'
import type { Task } from '../data/types.ts'
import { dayLoad, rhythm } from '../analytics/rhythm.ts'
import { bigEvent, capacityOn, shortNight } from '../agent/check.ts'
import { withPending, type Session } from '../agent/journal.ts'
import type { Dataset } from '../data/types.ts'
import { checkChange, type WriteCtx } from './write.ts'
import type { Tool } from './registry.ts'

const open = (t: Task) => !t.doneAt && !t.droppedAt
const brief = (t: Task) => ({ id: t.id, title: t.title, size: t.size, sphere: t.sphere, ...(t.time ? { time: t.time } : {}), ...(t.deadline ? { deadline: t.deadline } : {}) })
const date = (description: string) => ({ type: 'string' as const, format: 'date' as const, description })

/** A day's load against what it can hold now */
function dayState(s: Session, day: LogicalDate, ds: Dataset = s.dataset) {
  const state = capacityOn(ds, s.plan, day)
  const usual = dayLoad(ds, day, s.plan.capacity)
  const now = dayLoad(ds, day, s.plan.capacity, state.factor)
  return { points: now.points, usual_capacity: usual.cap, capacity_now: now.cap, load: now.load, ...(state.why.length ? { eased_because: state.why } : {}) }
}

/** Could move to another day: no fixed time, not a repeating habit */
const movable = (t: Task) => open(t) && !t.time && !t.repeatEvery

const getToday: Tool<WriteCtx, { date?: string }> = {
  name: 'get_today',
  description:
    'The morning view of one day (default today): fixed-time things, the rest of the plan, what is due within two days, what slipped from the last week, usual meals and energy peak/dip, and how much the day can hold NOW — after a short night or with sleep debt it holds less than usual. Use it for "what do I have today".',
  parameters: { type: 'object', properties: { date: date('Day, YYYY-MM-DD (default today, at most 7 days ahead)') }, additionalProperties: false },
  permission: 'read',
  check: (a, { session }) => (a.date && (a.date < session.dataset.today || a.date > addDays(session.dataset.today, 7)) ? '"date" must be today or within 7 days' : null),
  run: (a, { session: s }) => {
    const ds = s.dataset
    const day = a.date ?? ds.today
    const r = rhythm(ds)
    const tasks = ds.tasks.filter((t) => t.date === day)
    const pc = s.plan
    return {
      date: day,
      weekday: weekday(day),
      ...(day === ds.today ? { last_night: { hours: pc.lastNightHours === null ? null : Math.round(pc.lastNightHours * 10) / 10, usual_hours: pc.usualSleepHours, short: shortNight(pc) } } : {}),
      sleep_debt_hours_last_7: pc.sleepDebtHours,
      ...dayState(s, day),
      fixed: tasks
        .filter((t) => open(t) && t.time)
        .sort((x, y) => x.time!.localeCompare(y.time!))
        .map(brief),
      to_do: tasks.filter((t) => open(t) && !t.time).map(brief),
      done: tasks.filter((t) => t.doneAt).map((t) => t.title),
      due_soon: ds.tasks.filter((t) => open(t) && t.deadline && t.deadline >= day && t.deadline <= addDays(day, 2) && t.date !== day).map((t) => ({ ...brief(t), planned_for: t.date ?? 'inbox' })),
      slipped: ds.tasks.filter((t) => open(t) && t.date && t.date < ds.today && t.date >= addDays(ds.today, -7)).map((t) => ({ ...brief(t), was_planned: t.date })),
      usual: { lunch: r.usual_times.lunch, dinner: r.usual_times.dinner, energy_peak: r.energy_peak, energy_dip: r.energy_dip },
    }
  },
}

const weekBalance: Tool<WriteCtx, Record<string, never>> = {
  name: 'week_balance',
  description:
    'Today and the next six days (with everything already waiting for the person counted in) against how much each can hold NOW (eased after a short night or with sleep debt). Marks days that are too full and days with a fixed big event (an exam), and lists what on them could move (no fixed time, not a repeating habit). Use it to make the week lighter; then find_room for each task you want to move.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  permission: 'read',
  run: (_a, { session: s }) => balanceOf(s),
}

/** The week as it would be with everything waiting for the person ticked */
export function balanceOf(s: Session) {
  const ds = withPending(s)
  const days = Array.from({ length: 7 }, (_, i) => addDays(ds.today, i)).map((day) => {
    const tasks = ds.tasks.filter((t) => t.date === day && open(t))
    const st = dayState(s, day, ds)
    const big = tasks.find((t) => bigEvent(t, day))
    const tooFull = st.load === 'heavy'
    const others = big ? tasks.filter((t) => t !== big) : []
    return {
      date: day,
      weekday: weekday(day),
      ...st,
      tasks: tasks.map((t) => `${t.time ? t.time + ' ' : ''}${t.title} (${t.size})`),
      ...(big ? { big_event: big.time ? `${big.time} ${big.title}` : `${big.title} (due that day)` } : {}),
      ...(tooFull || others.length ? { could_move: (tooFull ? tasks : others).filter(movable).map(brief) } : {}),
    }
  })
  return {
    days,
    too_full: days.filter((d) => d.load === 'heavy').map((d) => d.date),
    keep_light: days.filter((d) => d.big_event && d.tasks.length > 1).map((d) => d.date),
    note: 'Counts everything already waiting for the person. points: small = 1, normal = 2, big = 4. A day is too full above 1.25 × capacity_now.',
  }
}

const findRoom: Tool<WriteCtx, { task_id: string; within_days?: number }> = {
  name: 'find_room',
  description:
    'For one open task: the days from today on where moving it breaks no rule, gets no warning and still leaves room (fits, most room first); days where it would be tight (more than the day can hold now, not yet too full); days where it would get a warning (and which); and how many days are ruled out. Checked exactly like move_task, with everything already waiting for the person counted in.',
  parameters: {
    type: 'object',
    properties: {
      task_id: { type: 'string', maxLength: 40, description: 'Task id from get_plan / get_today / week_balance' },
      within_days: { type: 'integer', minimum: 1, maximum: 14, description: 'How far ahead to look (default 7)' },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  permission: 'read',
  check: (a, { session }) => {
    const t = session.dataset.tasks.find((x) => x.id === a.task_id)
    if (!t) return `there is no task "${a.task_id}"`
    if (!open(t)) return `"${t.title}" is already closed`
    return null
  },
  run: (a, { session: s }) => {
    const ds = s.dataset
    const t = ds.tasks.find((x) => x.id === a.task_id)!
    const fits: { date: string; weekday: string; room_left: number }[] = []
    const tight: { date: string; weekday: string; room_left: number }[] = []
    const warned: { date: string; weekday: string; warnings: string[] }[] = []
    const ruledOut: { date: string; why: string }[] = []
    for (let i = 0; i <= (a.within_days ?? 7); i++) {
      const day = addDays(ds.today, i)
      if (day === t.date) continue
      const { hard, soft, dataset } = checkChange(s, { kind: 'move_task', taskId: t.id, to: day })
      if (hard.length) ruledOut.push({ date: day, why: hard[0].rule })
      else if (soft.length) warned.push({ date: day, weekday: weekday(day), warnings: soft.map((f) => `${f.rule}: ${f.message}`) })
      else {
        const after = dayLoad(dataset, day, s.plan.capacity, capacityOn(ds, s.plan, day).factor)
        const room = Math.round((after.cap - after.points) * 10) / 10
        ;(room >= 0 ? fits : tight).push({ date: day, weekday: weekday(day), room_left: room })
      }
    }
    return {
      task: { ...brief(t), now_on: t.date ?? 'inbox' },
      fits: fits.sort((x, y) => y.room_left - x.room_left),
      tight: tight.sort((x, y) => y.room_left - x.room_left),
      with_warnings: warned,
      ruled_out: ruledOut.length,
      ...(ruledOut.length ? { ruled_out_by: [...new Set(ruledOut.map((r) => r.why))] } : {}),
      ...(fits.length
        ? {}
        : {
            hint:
              (a.within_days ?? 7) < 14
                ? 'No day with room in this range: look further (within_days 14), or leave it where it is and say so.'
                : 'No day with room in two weeks: leave it where it is and say so honestly.',
          }),
    }
  },
}

export const DAY_TOOLS = [getToday, weekBalance, findRoom] as Tool<WriteCtx>[]
