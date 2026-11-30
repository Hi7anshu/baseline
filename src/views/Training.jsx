import { useMemo, useState } from 'react'
import BodyMap from '../vendor/components/BodyMap.jsx'
import MuscleList from '../components/MuscleList.jsx'
import { loadOfWorkouts } from '../vendor/lib/muscles.js'
import { groupValues, SUM } from '../lib/groups.js'
import { deltVolume, HEADS } from '../lib/delts.js'
import Strength from './Strength.jsx'
import Sessions from './Sessions.jsx'
import { weeklySets, planPrompt, RANGE } from '../lib/plan.js'
import { claudeLink } from '../lib/bridge.js'
import {
  hasEffort, displayScale, scaleName, toScale, isHardSet,
  effortSummary, effortHistogram, effortWeeks, MIN_RATED,
} from '../vendor/lib/effort.js'

const LENSES = [
  { id: 'volume', label: 'Volume' },
  { id: 'strength', label: 'Strength' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'effort', label: 'Effort' },
]

const WINDOWS = [
  { id: 7, label: '7d' },
  { id: 14, label: '14d' },
  { id: 30, label: '30d' },
  { id: 90, label: '90d' },
]

/** How much work went in, and how hard it was — the two halves of a training block. */
export default function Training({ S, fatigue }) {
  const [lens, setLens] = useState('volume')

  // Effort is optional in Hevy and off by default. A permanently empty lens is worse than no
  // lens, so it only appears once there is rated work to switch to — and reappears by itself if
  // RPE is ever turned on. Volume and Strength always apply.
  const rated = useMemo(() => hasEffort(S), [S])
  const lenses = rated ? LENSES : LENSES.filter(l => l.id !== 'effort')
  const showing = lenses.some(l => l.id === lens) ? lens : 'volume'

  return (
    <>
      <div className="seg">
        {lenses.map(l => (
          <button key={l.id} className={'seg-b' + (showing === l.id ? ' on' : '')} onClick={() => setLens(l.id)}>
            {l.label}
          </button>
        ))}
      </div>
      {showing === 'volume' && <Volume S={S} fatigue={fatigue} />}
      {showing === 'strength' && <Strength S={S} />}
      {showing === 'sessions' && <Sessions S={S} />}
      {showing === 'effort' && <Effort S={S} />}
    </>
  )
}

/* ----------------------------------------------------------------- volume -- */

function Volume({ S, fatigue }) {
  const [days, setDays] = useState(30)
  const [hardOnly, setHardOnly] = useState(false)
  const rated = useMemo(() => hasEffort(S), [S])

  const workouts = useMemo(() => {
    const cutoff = Date.now() - days * 86400000
    return S.workouts.filter(w => (w.start || new Date(w.d).getTime()) > cutoff)
  }, [S.workouts, days])

  const load = useMemo(
    () => loadOfWorkouts(workouts, hardOnly ? isHardSet : undefined),
    [workouts, hardOnly],
  )

  const delts = useMemo(() => deltVolume(workouts, hardOnly ? isHardSet : undefined), [workouts, hardOnly])

  // Sets add up across a group's muscles — unlike fatigue, the total is the meaningful number.
  // Shoulders is the exception: the dataset models one deltoid, so its breakdown is inferred
  // from exercise names instead (see lib/delts.js) and swapped in here.
  const groups = useMemo(() => {
    const base = groupValues(load, SUM)
    return base
      .map(g => g.id !== 'shoulders' ? g : {
        ...g,
        muscles: HEADS
          .map(h => ({ slug: h.id, name: h.name, value: delts[h.id] }))
          .sort((a, b) => b.value - a.value),
      })
      .sort((a, b) => b.value - a.value)
  }, [load, delts])
  const total = groups.reduce((a, g) => a + g.value, 0)
  const untouched = Object.values(load).filter(v => !(v > 0)).length

  return (
    <>
      <section className="card">
        <div className="seg">
          {WINDOWS.map(w => (
            <button key={w.id} className={'seg-b' + (days === w.id ? ' on' : '')} onClick={() => setDays(w.id)}>
              {w.label}
            </button>
          ))}
        </div>

        <div className="verdict">
          <div className="v-col"><span className="v-n">{workouts.length}</span><span className="v-l">sessions</span></div>
          <div className="v-col"><span className="v-n">{Math.round(total)}</span><span className="v-l">effective sets</span></div>
          <div className="v-col"><span className="v-n">{untouched}</span><span className="v-l">untouched</span></div>
        </div>

        <BodyMap className="heat-volume" load={load} />

        {rated && (
          <label className="check">
            <input type="checkbox" checked={hardOnly} onChange={e => setHardOnly(e.target.checked)} />
            <span>Hard sets only (RPE 7+)</span>
          </label>
        )}
      </section>

      <section className="card">
        <h2 className="c-h">Sets by muscle group</h2>
        <MuscleList
          groups={groups}
          format={v => (v > 0 ? round(v) : '—')}
          stateOf={() => 'vol'}
          emptyNote="No completed work sets in this window."
        />
        <p className="foot">
          An exercise counts toward every muscle it lists as a primary or secondary target, so
          these are effective sets rather than a plain per-exercise count. Tap a group to see
          which muscles inside it are carrying the work — and which are being missed.
          {delts.total > 0 && (
            <>
              {' '}Shoulders is split by exercise name rather than by the dataset, which models a
              single deltoid
              {delts.unclassified > 0.05
                ? ` — ${Math.round((delts.unclassified / delts.total) * 100)}% of your shoulder work names no head and is spread evenly across the three.`
                : '.'}
            </>
          )}
        </p>
      </section>

      <PerWeek S={S} />
      <PlanWithClaude S={S} fatigue={fatigue} />
    </>
  )
}

const round = n => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10)

/**
 * Sets per week for the muscles a programme is built around, against the common 10–20 band.
 *
 * Fixed at two weeks rather than following the window above: "per week" over 90 days would
 * average away the block he is in now, and over 7 days one missed session reads as a crisis.
 */
function PerWeek({ S }) {
  const { rows, sessions } = useMemo(() => weeklySets(S, 14), [S.workouts])
  const max = Math.max(RANGE[1] * 1.25, ...rows.map(r => r.perWeek))
  const at = v => `${(v / max) * 100}%`
  return (
    <section className="card">
      <h2 className="c-h">Sets per week</h2>
      <p className="p" style={{ marginBottom: 12 }}>
        Last 14 days, {round(sessions)} session{round(sessions) === 1 ? '' : 's'} a week. The band is {RANGE[0]}–{RANGE[1]} sets — where
        most hypertrophy guidance lands.
      </p>
      <ul className="pw">
        {rows.map(r => (
          <li key={r.slug}>
            <span className="pw-n">{r.name}</span>
            <span className="pw-bar">
              <span className="pw-band" style={{ left: at(RANGE[0]), width: at(RANGE[1] - RANGE[0]) }} />
              <span className={'pw-fill ' + r.state} style={{ width: at(Math.max(0.3, r.perWeek)) }} />
            </span>
            <span className={'pw-v ' + r.state}>{round(r.perWeek)}</span>
          </li>
        ))}
      </ul>
      <p className="foot">
        Effective sets, counted the same way as above: 1 for the main muscle, 0.4 for each
        supporting one. Below the band is the stronger signal — above it is only worth acting on
        if recovery says so too.
      </p>
    </section>
  )
}

/** Hand the plan to Claude, which can read and — on his say-so — edit his Hevy routines. */
function PlanWithClaude({ S, fatigue }) {
  const [copied, setCopied] = useState(false)
  const prompt = useMemo(() => planPrompt(S, fatigue), [S.workouts, fatigue])
  async function copy() {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); setTimeout(() => setCopied(false), 2200) } catch { /* the link still works */ }
  }
  return (
    <section className="card">
      <h2 className="c-h">Plan next week with Claude</h2>
      <p className="p">
        Sends these numbers to Claude, which reads your Hevy routines, proposes changes, and only
        edits them in Hevy after you reply <strong>apply</strong>. Baseline itself still never
        writes to Hevy.
      </p>
      <div className="btn-row">
        <a className="btn primary" href={claudeLink(prompt)} target="_blank" rel="noreferrer">Open Claude ↗</a>
        <button className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy request'}</button>
      </div>
      <details className="why">
        <summary>What gets sent</summary>
        <pre className="prompt" style={{ marginTop: 10 }}>{prompt}</pre>
      </details>
    </section>
  )
}

/* ----------------------------------------------------------------- effort -- */

function Effort({ S }) {
  const [days, setDays] = useState(90)

  const any = useMemo(() => hasEffort(S), [S])
  const scale = useMemo(() => displayScale(S), [S])
  const summary = useMemo(() => effortSummary(S, days), [S, days])
  const histogram = useMemo(() => effortHistogram(S, days), [S, days])
  const weeks = useMemo(() => effortWeeks(S, days), [S, days])

  if (!any) {
    return (
      <section className="card empty">
        <h2>No RPE logged</h2>
        <p>
          Turn on RPE in Hevy (Settings → Workout → RPE) and rate a few sets. Once they sync,
          this shows how close to failure you train and how that moves week to week.
        </p>
      </section>
    )
  }

  const peak = Math.max(1, ...histogram.map(b => b.n))

  return (
    <>
      <section className="card">
        <div className="seg">
          {[30, 90, 0].map(d => (
            <button key={d} className={'seg-b' + (days === d ? ' on' : '')} onClick={() => setDays(d)}>
              {d ? `${d}d` : 'All'}
            </button>
          ))}
        </div>

        <div className="verdict">
          <div className="v-col">
            <span className="v-n">{summary.avg == null ? '—' : toScale(scale, summary.avg)}</span>
            <span className="v-l">avg {scaleName(scale)}</span>
          </div>
          <div className="v-col">
            <span className="v-n">{summary.hardPct == null ? '—' : Math.round(summary.hardPct * 100) + '%'}</span>
            <span className="v-l">hard sets</span>
          </div>
          <div className="v-col">
            <span className="v-n">{summary.rated}<small>/{summary.done}</small></span>
            <span className="v-l">rated</span>
          </div>
        </div>

        {summary.rated < MIN_RATED && (
          <p className="foot">
            Fewer than {MIN_RATED} rated sets here — averages are hidden rather than shown off a
            handful of taps.
          </p>
        )}
      </section>

      <section className="card">
        <h2 className="c-h">Spread</h2>
        <div className="hist">
          {histogram.map(b => (
            <div key={b.rir} className="hist-b">
              <div className="hist-bar" style={{ height: `${(b.n / peak) * 100}%` }} />
              <span className="hist-n">{b.n}</span>
              <span className="hist-l">{b.tail ? `${b.rir}+` : b.rir}</span>
            </div>
          ))}
        </div>
        <p className="foot">
          Reps in reserve per set. An average alone hides both failure-chasing and sandbagging —
          half your sets at 0 and half at 4 average to a healthy-looking 2.
        </p>
      </section>

      {weeks.length > 1 && (
        <section className="card">
          <h2 className="c-h">By week</h2>
          <ul className="rows">
            {weeks.slice(-10).reverse().map(w => (
              <li key={w.t} className="row">
                <span className="r-name">
                  {new Date(w.t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                </span>
                <span className="bar">
                  <i className="fill vol" style={{ width: `${Math.min(100, (w.sets / 60) * 100)}%` }} />
                </span>
                <span className="r-eta">{toScale(scale, w.rir)} · {w.sets} sets</span>
              </li>
            ))}
          </ul>
          <p className="foot">
            Volume up with effort up is fatigue accumulating. Volume up with effort flat is the
            adaptation you were training for.
          </p>
        </section>
      )}
    </>
  )
}
