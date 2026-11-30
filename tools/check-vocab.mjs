// Does every exercise he actually logs land on the muscle it trains?
//
// The other checks run against plausible spellings. This one runs against the real thing:
// `hevy-vocab.json` is every exercise title in his Hevy history, pulled through the Hevy
// connector, with the muscle each one must load first. A name that resolves but lands its
// biggest weight somewhere else is a failure here — that is the silent kind.
//
//   node tools/check-vocab.mjs          # exits 1 on any miss or mismatch
//   node tools/check-vocab.mjs -v       # print every mapping, not just the failures
import fs from 'node:fs'
import { resolveName } from '../src/lib/match.js'
import { EXIDX } from '../src/vendor/lib/exercises.js'
import { musclesOf } from '../src/vendor/lib/muscles.js'

const verbose = process.argv.includes('-v')
const { exercises } = JSON.parse(fs.readFileSync(new URL('./hevy-vocab.json', import.meta.url)))

// Each muscle slug the catalogue uses, under the names a lifter would write for it.
// openGym draws one deltoid and one upper back, so the heads and the lats collapse onto those.
const SAME = {
  quadriceps: ['quadriceps'], hamstrings: ['hamstring'], glutes: ['gluteal'],
  calves: ['calves'], abs: ['abs'], obliques: ['obliques', 'abs'], 'lower back': ['lower-back'],
  chest: ['chest'], 'front delts': ['deltoids'], 'side delts': ['deltoids'],
  'rear delts': ['deltoids'], delts: ['deltoids'], shoulders: ['deltoids'],
  lats: ['upper-back'], 'upper back': ['upper-back'], traps: ['trapezius'],
  biceps: ['biceps'], forearms: ['forearm'], triceps: ['triceps'],
}

// Right muscle is not enough when the variant is wrong: a V-grip row filed as a wide-grip one,
// or a bodyweight calf raise filed as a barbell one (which then carries no load at all, because
// he logs no weight on it). Where the exact entry matters, it is pinned here.
const EXACT = {
  'Standing Calf Raise': '1373',            // bodyweight standing calf raise
  'Seated Cable Row - V Grip (Cable)': '0861',
  'Shoulder Press (Machine Plates)': '0603',
  'Squat (Smith Machine)': '0770',
  'Back Extension (Hyperextension)': '0489',
  'Heel Taps': '0006',
  'Running': '0684',
}

let bad = 0
for (const [name, , expect] of exercises) {
  const id = resolveName(name)
  if (EXACT[name] && id !== EXACT[name]) {
    bad++
    console.log(`FAIL  ${name}\n        -> ${id ? `${id} ${EXIDX[id].n}` : '(unmatched)'}   (wanted ${EXACT[name]} ${EXIDX[EXACT[name]]?.n})`)
    continue
  }
  if (expect === 'cardio') {
    const ok = !id || EXIDX[id]?.bp === 'cardio'
    if (!ok) bad++
    if (!ok || verbose) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name} -> ${id ? EXIDX[id].n : '(unmatched)'}`)
    continue
  }
  if (!id) { bad++; console.log(`MISS  ${name}`); continue }
  const ex = EXIDX[id]
  const ranked = Object.entries(musclesOf(ex)).sort((a, b) => b[1] - a[1])
  const top = ranked[0]?.[0]
  const allowed = expect.split('|').flatMap(m => SAME[m] || [m])
  const ok = allowed.includes(top)
  if (!ok) bad++
  if (!ok || verbose) {
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}\n        -> ${id} ${ex.n} [${ex.bp}/${ex.eq}]`)
    console.log(`        ${ranked.map(([s, w]) => `${s} ${w}`).join(', ')}${ok ? '' : `   (wanted ${expect})`}`)
  }
}
console.log(`\n${exercises.length - bad}/${exercises.length} of his exercises land where they should`)
process.exit(bad ? 1 : 0)
