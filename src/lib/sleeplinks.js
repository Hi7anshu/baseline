// Sleep set against the day before it, using what is already known rather than what was ticked.
//
// The diary's tags ("trained late", "late meal") depend on remembering to tick them. Two of those
// facts are already in the app with a clock time attached: Hevy records when each session ended,
// and the food log can carry the time of the last meal. So the evening before each night is
// reconstructed from those, and the nights are split on it.
//
// Splits, not correlations, because they read in the units the complaint is in — "you took 34
// minutes to fall asleep after late sessions and 19 after the rest" — and because a split needs
// fewer nights to say something than an r does. Each side needs MIN_SPLIT nights or the split is
// not shown, and the wording everywhere is "moved with", never "caused": one person's month of
// diary cannot separate a late session from the stressful day that made it late.
import { derive, TAGS } from './sleep.js'

export const MIN_SPLIT = 3
/** A session or meal ending within this long of bed counts as late. */
export const LATE_SESSION_MIN = 3 * 60
export const LATE_MEAL_MIN = 2 * 60

const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
const dayBefore = d => { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() - 1); return iso(x) }
const clock = ms => { const t = new Date(ms); return t.getHours() * 60 + t.getMinutes() }
// Bedtimes after midnight belong to the evening before, so they sit after 24:00 on one line.
const evening = mins => (mins < 12 * 60 ? mins + 24 * 60 : mins)
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

/**
 * Each logged night with the evening before it reconstructed.
 *
 * A night is indexed to the morning it ended (`d`), so its evening is the day before.
 */
export function nightsWithEvening(S) {
  const sessionsEnd = new Map()
  for (const w of S.workouts || []) {
    const end = w.end || w.start
    if (!end) continue
    const prev = sessionsEnd.get(w.d)
    if (!prev || end > prev) sessionsEnd.set(w.d, end)
  }
  const meals = new Map((S.nutrition || []).filter(n => n.lastMeal).map(n => [n.d, n.lastMeal]))

  return (S.sleep || []).map(n => {
    const x = derive(n)
    if (x.asleep == null) return null
    const eve = dayBefore(n.d)
    const bed = evening(x.bedMin)
    const end = sessionsEnd.get(eve)
    const meal = meals.get(eve)
    const mealMin = meal ? Number(meal.slice(0, 2)) * 60 + Number(meal.slice(3, 5)) : null
    return {
      d: n.d,
      latency: x.latency,
      efficiency: x.efficiency,
      tags: n.tags || [],
      trained: end != null,
      sessionGap: end != null ? bed - clock(end) : null,          // minutes from session end to bed
      mealGap: mealMin != null ? bed - mealMin : null,           // minutes from last meal to bed
    }
  }).filter(Boolean)
}

function compare(rows, test) {
  const yes = rows.filter(r => test(r) === true)
  const no = rows.filter(r => test(r) === false)
  if (yes.length < MIN_SPLIT || no.length < MIN_SPLIT) return { ready: false, n: [yes.length, no.length] }
  const pick = (rs, k) => mean(rs.map(r => r[k]).filter(v => v != null))
  return {
    ready: true,
    n: [yes.length, no.length],
    latency: [pick(yes, 'latency'), pick(no, 'latency')],
    efficiency: [pick(yes, 'efficiency'), pick(no, 'efficiency')],
  }
}

/** Every split worth showing, in the order worth reading. */
export function splits(S, days = 60) {
  const cutoff = Date.now() - days * 86400000
  const rows = nightsWithEvening(S).filter(r => new Date(r.d + 'T12:00:00').getTime() > cutoff)
  const out = [
    { id: 'trained', label: 'After a training day', other: 'after a rest day', auto: true, ...compare(rows, r => r.trained) },
    {
      id: 'late-session', label: `Session ended under ${LATE_SESSION_MIN / 60} h before bed`, other: 'earlier sessions', auto: true,
      ...compare(rows, r => (r.sessionGap == null ? null : r.sessionGap < LATE_SESSION_MIN)),
    },
    {
      id: 'late-meal', label: `Last meal under ${LATE_MEAL_MIN / 60} h before bed`, other: 'earlier last meals', auto: true,
      ...compare(rows, r => (r.mealGap == null ? null : r.mealGap < LATE_MEAL_MIN)),
    },
    ...TAGS.filter(t => t.id !== 'training').map(t => ({
      id: 'tag-' + t.id, label: t.label, other: 'nights without', auto: false,
      ...compare(rows, r => r.tags.includes(t.id)),
    })),
  ]
  return { rows: rows.length, splits: out }
}

/* ------------------------------------------------------------- sleep window -- */

export const WINDOW_MIN_NIGHTS = 7
const FLOOR = 5.5 * 60          // the usual lower bound — never prescribe less time in bed than this
const round15 = m => Math.ceil(m / 15) * 15
const hhmm = m => { const x = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}` }

/**
 * What the standard first step of CBT-I would set, from the last two weeks of diary.
 *
 * Sleep restriction: time in bed is cut to roughly the time actually slept (never under 5.5 h),
 * anchored to a fixed wake time, then widened by 15 minutes a week while efficiency stays at
 * or above 90%. The wake time anchor is the median of the logged ones — the time already being
 * kept, not an ideal one. This returns the numbers; the screen that shows them says plainly that
 * it is the textbook method, not a prescription, and who should not do it alone.
 *
 * @returns {null | { n, asleep, inBed, efficiency, wake, bed, window, step: 'narrow'|'hold'|'widen' }}
 */
export function sleepWindow(S, days = 14) {
  const cutoff = Date.now() - days * 86400000
  const rows = (S.sleep || [])
    .filter(n => new Date(n.d + 'T12:00:00').getTime() > cutoff)
    .map(derive).filter(x => x.asleep != null)
  if (rows.length < WINDOW_MIN_NIGHTS) return { n: rows.length, ready: false }

  const asleep = mean(rows.map(r => r.asleep))
  const inBed = mean(rows.map(r => r.inBed))
  const efficiency = asleep / inBed
  const wakes = rows.map(r => r.wakeMin).sort((a, b) => a - b)
  const wake = wakes[Math.floor(wakes.length / 2)]

  let window, step
  if (efficiency < 0.85) { window = Math.max(FLOOR, round15(asleep)); step = 'narrow' }
  else if (efficiency >= 0.9) { window = round15(inBed) + 15; step = 'widen' }
  else { window = round15(inBed); step = 'hold' }

  return {
    ready: true, n: rows.length, asleep, inBed, efficiency, window, step,
    wake: hhmm(wake), bed: hhmm(wake - window),
  }
}
