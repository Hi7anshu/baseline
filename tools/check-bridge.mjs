// The Claude route end to end: a pasted reply -> state -> fatigue.
//
//   node tools/check-bridge.mjs [reply.txt]
//
// With a file, runs that reply (tools/real/ holds his actual history, gitignored). Without one,
// runs a small built-in reply. Either way it also checks the two merge rules that matter:
// pasting the same reply twice changes nothing, and a day already on file from a CSV import is
// replaced rather than doubled.
import fs from 'node:fs'
import { parseBridge, mergeBridge, bridgePrompt, sinceFor } from '../src/lib/bridge.js'
import { emptyState } from '../src/lib/store.js'
import { fatigueOf } from '../src/vendor/lib/recovery.js'
import { EXIDX } from '../src/vendor/lib/exercises.js'
import { MUSCLE_NAME } from '../src/vendor/lib/muscles.js'

const SAMPLE = 'Sure:\n```json\n' + JSON.stringify({
  baseline: 1,
  workouts: [{
    id: 'w1', title: 'Upper', start_time: '2026-11-29T12:53:07+00:00', end_time: '2026-11-29T13:37:40+00:00',
    exercises: [
      { title: 'Bench Press (Barbell)', exercise_template_id: '79D0BB3A', sets: [{ type: 'normal', weight_kg: 50, reps: 6 }] },
      { title: 'Seated Cable Row - V Grip (Cable)', exercise_template_id: '0393F233', sets: [{ type: 'normal', weight_kg: 35, reps: 12 }] },
      { title: 'Mystery Machine', exercise_template_id: 'ZZZ', sets: [{ type: 'normal', weight_kg: 10, reps: 10 }] },
    ],
  }],
}) + '\n```'

const text = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : SAMPLE
let fail = 0
const check = (ok, what) => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`) }

const { workouts, error } = parseBridge(text)
check(!error && workouts.length > 0, `parsed ${workouts.length} workouts${error ? ` (${error})` : ''}`)

const { state, stats } = mergeBridge(emptyState(), workouts)
check(stats.total === workouts.length, `merged into empty state: ${stats.total} on file`)

const entries = state.workouts.flatMap(w => w.entries)
const names = new Map()
for (const w of workouts) for (const e of w.exercises) names.set(e.title, true)
const unresolved = state.customEx.map(c => c.n)
console.log(`      ${names.size} distinct exercises, ${unresolved.length} unresolved${unresolved.length ? ': ' + unresolved.join(', ') : ''}`)
check(entries.every(e => EXIDX[e.id] || state.customEx.some(c => c.id === e.id)), 'every entry points at a known exercise')

const again = mergeBridge(state, workouts)
check(again.state.workouts.length === state.workouts.length && again.stats.added === 0,
  `pasting the same reply again adds nothing (${again.stats.refreshed} refreshed)`)

// A CSV-era copy of the newest day, without a Hevy id, must be replaced, not doubled.
const newest = state.workouts[state.workouts.length - 1]
const csvEra = { ...emptyState(), workouts: [{ ...newest, id: 'csv-1', hevyId: undefined }] }
const fromCsv = mergeBridge(csvEra, workouts)
check(fromCsv.state.workouts.filter(w => w.d === newest.d).length === state.workouts.filter(w => w.d === newest.d).length,
  'a day imported earlier from CSV is replaced, not doubled')

const since = sinceFor(state)
check(/^\d{4}-\d{2}-\d{2}$/.test(since) && bridgePrompt(since).includes(since), `next request starts ${since}`)
check(bridgePrompt(null).includes('page_count'), 'an empty app asks for the whole history')

const last = new Date(newest.end).getTime()
const f = fatigueOf(state.workouts, last + 3600e3, { bodyweightKg: 75 })
const top = Object.entries(f).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 8)
console.log('      an hour after the last session: ' + top.map(([s, v]) => `${MUSCLE_NAME[s]} ${Math.round(v * 100)}%`).join(', '))

console.log(fail ? `\n${fail} FAILED` : '\nPASS')
process.exit(fail ? 1 : 0)
