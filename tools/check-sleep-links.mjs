// Sleep splits, the sleep window, and the weekly-sets plan, on a made-up month.
//
//   node tools/check-sleep-links.mjs
//
// Training days are fixed in the fixture so the "after a training day" split has a known answer:
// nights after training are logged at 40 minutes to fall asleep, rest nights at 20.
import { splits, sleepWindow, nightsWithEvening } from '../src/lib/sleeplinks.js'
import { weeklySets, planPrompt } from '../src/lib/plan.js'
import { emptyState } from '../src/lib/store.js'

let fail = 0
const check = (ok, what) => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`) }

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const day = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return d }

const workouts = []
const sleep = []
const nutrition = []
for (let n = 20; n >= 1; n--) {
  const evening = day(n)
  const trained = n % 2 === 0
  if (trained) {
    const end = new Date(evening); end.setHours(n % 4 === 0 ? 21 : 18, 30, 0, 0)  // half end late
    workouts.push({
      id: 'w' + n, d: iso(evening), start: end.getTime() - 3600e3, end: end.getTime(), name: n % 4 ? 'Upper' : 'Legs',
      entries: [{ id: '0025', sets: Array.from({ length: 4 }, () => ({ w: 50, r: 8, done: true })) }],
    })
  }
  nutrition.push({ d: iso(evening), kcal: 2200, lastMeal: n % 3 === 0 ? '22:30' : '19:00' })
  sleep.push({
    d: iso(day(n - 1)), bed: '23:30', wake: '07:00',
    latency: trained ? 40 : 20, waso: 40, wakings: 2, quality: 3,
    tags: n % 5 === 0 ? ['screen'] : [],
  })
}
const S = { ...emptyState(), workouts, sleep, nutrition }

const rows = nightsWithEvening(S)
check(rows.length === 20, `${rows.length} nights reconstructed with their evenings`)
check(rows.filter(r => r.trained).length === 10, 'training evenings come from Hevy session times')

const { splits: all } = splits(S)
const t = all.find(x => x.id === 'trained')
check(t.ready && Math.round(t.latency[0]) === 40 && Math.round(t.latency[1]) === 20, `after training ${t.latency?.[0]} min vs rest ${t.latency?.[1]} min`)
const late = all.find(x => x.id === 'late-session')
check(late.ready && late.n[0] + late.n[1] === 10, `late-session split covers only training nights (${late.n})`)
const meal = all.find(x => x.id === 'late-meal')
check(meal.ready, `last-meal split built from Fuel times (${meal.n})`)
check(all.find(x => x.id === 'tag-screen').ready, 'tag split works from diary tags')
check(!all.find(x => x.id === 'tag-alcohol').ready, 'a split with no nights on one side is held back')

// 7.5 h in bed, 20–40 min onset + 40 min awake: efficiency ~85% or under -> narrow.
const w = sleepWindow(S)
check(w.ready && w.step === 'narrow' && w.wake === '07:00', `window ${w.bed}–${w.wake} (${w.step}, ${Math.round(w.efficiency * 100)}%)`)
check(w.window >= 330 && w.window % 15 === 0, `window ${w.window} min: 15-min steps, never under 5h30`)
const good = { ...S, sleep: S.sleep.map(n => ({ ...n, latency: 5, waso: 5 })) }
check(sleepWindow(good).step === 'widen', 'at 90%+ efficiency the window widens')
check(!sleepWindow({ ...S, sleep: S.sleep.slice(0, 4) }).ready, 'fewer than 7 nights: no window')

const ws = weeklySets(S, 14)
const chest = ws.rows.find(r => r.slug === 'chest')
check(chest.perWeek > 0, `chest ${chest.perWeek.toFixed(1)} sets/week from the bench sessions`)
const prompt = planPrompt(S, { chest: 0.4 })
check(prompt.includes('get_user_routines') && prompt.includes('"apply"') && prompt.includes('fatigue now 40%'),
  'plan request reads routines, waits for "apply", carries fatigue')
check(/Upper \(\d×\)/.test(prompt), 'plan request names the workouts done')

console.log(fail ? `\n${fail} FAILED` : '\nPASS')
process.exit(fail ? 1 : 0)
