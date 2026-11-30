// Hevy -> Claude -> Baseline. The sync route for an account without Hevy Pro.
//
// The developer API needs Pro; the CSV export needs a trip through Hevy's settings and a file
// picker every time. Claude's Hevy connector reads the same workouts the API would return —
// same ids, same template ids, same set fields — on a free account, from the Claude app he
// already has open on his phone. So Baseline writes the request, Claude runs it against Hevy and
// replies with the workouts as JSON, and the reply is pasted back here.
//
// Nothing about the no-server, no-key design changes: Baseline still makes no network call and
// holds no credential. The connector's sign-in lives in his Claude account, and the data moves
// only when he pastes it.
//
// The reply is the API's own workout shape, so it goes through `normalizeWorkouts` — the same
// code the Pro sync uses — and arrives with Hevy ids, which makes a re-sync replace rather than
// duplicate.
import { normalizeWorkouts } from './hevy.js'
import { reresolveCustoms } from './match.js'

/** How far back an incremental request reaches before the newest workout on file. */
export const OVERLAP_DAYS = 7

const dayBefore = (iso, days) => {
  const d = new Date(iso + 'T00:00:00')
  d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Where an incremental request should start, or null for the whole history.
 *
 * A week behind the newest workout rather than the day after it: sets added to a session after
 * it was saved, or a session logged a day late, are the normal way a log changes, and a request
 * that started at "tomorrow" would never see them.
 */
export function sinceFor(S) {
  const days = (S?.workouts || []).map(w => w.d).filter(Boolean).sort()
  return days.length ? dayBefore(days[days.length - 1], OVERLAP_DAYS) : null
}

/**
 * The request Claude receives.
 *
 * Asking for the tool's own field names, copied rather than rewritten, is deliberate: anything
 * Claude has to convert is somewhere a transcription slip can land, and a value copied verbatim
 * is checkable against Hevy. Nulls are dropped only because they are most of the payload.
 */
export function bridgePrompt(since) {
  const range = since
    ? `every workout that started on or after ${since}. Pages come newest first, so stop at the first page whose oldest workout is before ${since}`
    : 'every workout I have. Keep requesting pages until page_count is reached'
  return [
    'Use the Hevy connector to export my workouts for my Baseline app.',
    '',
    `Call get_user_workouts with pageSize 10, starting at page 1, and collect ${range}.`,
    '',
    'Reply with exactly one ```json code block and nothing else, in this shape:',
    '{"baseline":1,"workouts":[{"id":"","title":"","start_time":"","end_time":"","exercises":[{"title":"","exercise_template_id":"","sets":[{"type":"","weight_kg":0,"reps":0,"distance_meters":0,"duration_seconds":0,"rpe":0}]}]}]}',
    '',
    'Copy every value exactly as the tool returned it: no unit conversion, no rounding, no',
    'renaming exercises, no merging or skipping sets. Leave out any field whose value is null,',
    'and leave out media, notes, description and routine_id.',
  ].join('\n')
}

/** A link that opens Claude with the request already typed. */
export const claudeLink = prompt => `https://claude.ai/new?q=${encodeURIComponent(prompt)}`

const looksLikeWorkout = w =>
  w && typeof w === 'object' && typeof w.start_time === 'string' && Array.isArray(w.exercises)

function collect(value, out) {
  if (Array.isArray(value)) {
    for (const v of value) {
      if (looksLikeWorkout(v)) out.push(v)
      else collect(v, out)
    }
  } else if (value && typeof value === 'object') {
    if (looksLikeWorkout(value)) out.push(value)
    else if (Array.isArray(value.workouts)) collect(value.workouts, out)
    else if (value.workout) collect([value.workout], out)
  }
}

/**
 * Pull workouts out of whatever was pasted.
 *
 * Built for the reply as it actually arrives: inside a code fence, sometimes with a sentence
 * around it, sometimes as several blocks (one per page) when Claude decides that is tidier, and
 * occasionally as the raw tool output pasted by hand. All of those carry the same objects.
 *
 * @param {string} text The pasted reply.
 * @returns {{ workouts: Array<object>, error?: string }}
 */
export function parseBridge(text) {
  const src = String(text || '').trim()
  if (!src) return { workouts: [], error: 'Nothing was pasted.' }

  const blocks = []
  const fence = /```(?:json)?\s*([\s\S]*?)```/g
  let m
  while ((m = fence.exec(src))) blocks.push(m[1])
  if (!blocks.length) {
    const first = src.search(/[[{]/)
    const last = Math.max(src.lastIndexOf('}'), src.lastIndexOf(']'))
    if (first >= 0 && last > first) blocks.push(src.slice(first, last + 1))
  }

  const found = []
  let broken = 0
  for (const b of blocks) {
    try { collect(JSON.parse(b), found) } catch { broken++ }
  }

  // The same workout can appear twice when pages overlap or a block is repeated.
  const byId = new Map()
  for (const w of found) byId.set(w.id || `${w.start_time}|${w.title}`, w)
  const workouts = [...byId.values()]

  if (!workouts.length) {
    return {
      workouts,
      error: broken
        ? 'The reply was cut off or is not valid JSON. If Claude stopped part-way, ask it to continue, then paste the whole thing.'
        : 'No workouts found in that. Paste Claude\'s whole reply, including the ```json block.',
    }
  }
  return { workouts }
}

/**
 * Fold pasted workouts into state.
 *
 * Each incoming day is authoritative, the same rule the CSV import follows: whatever is on file
 * for a date the reply covers is dropped first, whichever route it came by. That is what stops a
 * day imported earlier from a CSV (no Hevy id) sitting beside its own copy from here, and it is
 * what lets an edit made in Hevy replace the stale version.
 *
 * @returns {{ state: object, stats: { added: number, refreshed: number, total: number, unplaced: string[] } }}
 */
export function mergeBridge(S, raw) {
  const { workouts, customEx } = normalizeWorkouts(raw, new Map(), S.overrides)

  const days = new Set(workouts.map(w => w.d))
  const ids = new Set(workouts.map(w => w.hevyId))
  const kept = (S.workouts || []).filter(w => !days.has(w.d) && !ids.has(w.hevyId))
  const refreshed = (S.workouts || []).length - kept.length

  const merged = [...kept, ...workouts].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.start - b.start))

  // Without the template list there are no muscles to borrow from Hevy, so an exercise nothing
  // can place is left placed nowhere and listed in Unidentified — never guessed onto a body part.
  const customById = new Map((S.customEx || []).map(c => [c.id, c]))
  for (const c of customEx) {
    if (!customById.has(c.id)) customById.set(c.id, c.tg ? c : { ...c, bp: '', unplaced: true })
  }

  const state = reresolveCustoms({ ...S, workouts: merged, customEx: [...customById.values()] })
  return {
    state,
    stats: {
      added: workouts.length - Math.min(refreshed, workouts.length),
      refreshed: Math.min(refreshed, workouts.length),
      total: merged.length,
      unplaced: customEx.filter(c => !c.tg).map(c => c.n),
    },
  }
}
