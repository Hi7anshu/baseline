// Weekly sets per muscle, and a request that lets Claude change next week in Hevy.
//
// Baseline only reads Hevy, and that stays true. But the connector Claude uses to read the log can
// also edit routines, so the loop can close somewhere he is already signed in: Baseline writes
// down where each muscle stands, Claude reads his routines, proposes changes, and applies them
// only when he replies "apply". The write happens in Claude, with his approval, never from here.
import { loadOfWorkouts, MUSCLE_NAME } from '../vendor/lib/muscles.js'

/** The muscles a programme is planned around. The rest of the map is support or stabilisers. */
export const KEY_MUSCLES = [
  'chest', 'upper-back', 'deltoids', 'biceps', 'triceps',
  'quadriceps', 'hamstring', 'gluteal', 'calves', 'abs',
]

// The range most hypertrophy guidance converges on: around 10 hard sets a week per muscle is
// where returns are clearly worth it, and past about 20 more sets stop paying for the recovery.
// A guide line, not a target — it is drawn as a band, and stated as the common range.
export const RANGE = [10, 20]

/**
 * Effective sets per week for each key muscle over the window.
 *
 * Same counting as the Volume lens: a set counts fully for its primary muscle and 0.4 for each
 * secondary, so a bench press adds 1 to chest and 0.4 to triceps and shoulders.
 */
export function weeklySets(S, days = 14) {
  const cutoff = Date.now() - days * 86400000
  const workouts = (S.workouts || []).filter(w => (w.start || new Date(w.d + 'T12:00:00').getTime()) > cutoff)
  const load = loadOfWorkouts(workouts)
  const weeks = days / 7
  return {
    sessions: workouts.length / weeks,
    rows: KEY_MUSCLES.map(slug => {
      const perWeek = (Number(load[slug]) || 0) / weeks
      return {
        slug,
        name: MUSCLE_NAME[slug],
        perWeek,
        state: perWeek < RANGE[0] ? 'low' : perWeek > RANGE[1] ? 'high' : 'in',
      }
    }),
  }
}

const daysSinceTrained = (S, slug) => {
  let last = null
  for (const w of S.workouts || []) {
    const load = loadOfWorkouts([w])
    if ((load[slug] || 0) >= 1 && (!last || w.d > last)) last = w.d
  }
  if (!last) return null
  return Math.floor((Date.now() - new Date(last + 'T12:00:00').getTime()) / 86400000)
}

/** The request. Everything Claude needs from Baseline is inside it; Hevy it reads itself. */
export function planPrompt(S, fatigue, days = 14) {
  const { sessions, rows } = weeklySets(S, days)
  const fmt = v => (Math.round(v * 10) / 10).toString()
  const lines = rows.map(r => {
    const note = r.state === 'low' ? `below ${RANGE[0]}` : r.state === 'high' ? `above ${RANGE[1]}` : 'in range'
    const f = fatigue?.[r.slug] != null ? `, fatigue now ${Math.round(fatigue[r.slug] * 100)}%` : ''
    const since = daysSinceTrained(S, r.slug)
    const gap = since != null && since >= 10 ? `, last trained ${since} days ago` : ''
    return `- ${r.name}: ${fmt(r.perWeek)} sets/week (${note})${f}${gap}`
  })
  const routines = {}
  const cutoff = Date.now() - days * 86400000
  for (const w of S.workouts || []) {
    if ((w.start || 0) > cutoff) routines[w.name] = (routines[w.name] || 0) + 1
  }
  const used = Object.entries(routines).map(([n, c]) => `${n} (${c}×)`).join(', ') || 'none in this window'

  return [
    'Use the Hevy connector. I want to adjust next week\'s training.',
    '',
    `Where I stand, from my Baseline app over the last ${days} days (effective sets: a set counts 1 for its main muscle and 0.4 for each supporting one):`,
    ...lines,
    `- Sessions: ${fmt(sessions)} a week. Workouts done: ${used}.`,
    '',
    '1. Call get_user_routines and read my current routines.',
    `2. Propose changes to those routines for next week so each muscle above lands roughly in ${RANGE[0]}–${RANGE[1]} sets a week, without adding a training day. Prefer adjusting sets or swapping in exercises I already do over new ones. Don't push anything that is heavily fatigued right now.`,
    '3. Show the changes per routine as a short before → after table with one line of reasoning each.',
    '4. Change nothing in Hevy until I reply "apply". Then call update_hevy_routine only for the routines I approved, and confirm what changed.',
  ].join('\n')
}
