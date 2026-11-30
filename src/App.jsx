import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as cloud from './lib/cloud.js'
import { fatigueOf, strengthOf } from './vendor/lib/recovery.js'
import { registerCustom } from './vendor/lib/exercises.js'
import { loadState, saveState, loadSettings, saveSettings, emptyState } from './lib/store.js'
import { reresolveCustoms } from './lib/match.js'
import { applyTheme, watchSystem } from './lib/theme.js'
import { dataAge, agoLabel } from './lib/freshness.js'
import Recovery from './views/Recovery.jsx'
import Training from './views/Training.jsx'
import Body from './views/Body.jsx'
import Sleep from './views/Sleep.jsx'
import Fuel from './views/Fuel.jsx'
import Data from './views/Data.jsx'

// Drawn rather than typed: the Unicode glyphs these replaced came from whatever font each phone
// fell back to, so the strip looked different on every device.
const ICON = {
  recovery: 'M3 12h4l2.5-6 4 12 2.5-6H21',
  training: 'M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11',
  sleep: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  body: 'M12 7a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM5 9.5l7 1.5 7-1.5M12 11v4m0 0-3 7m3-7 3 7',
  fuel: 'M12 21c3.9 0 6.5-2.6 6.5-6.3 0-3.6-2.7-6-4.2-8.7-.4 2.2-1.6 3.4-2.8 4C11.3 7 9.9 4.8 8 3c.3 3.4-2.5 6.1-2.5 11.2C5.5 18.2 8.1 21 12 21Z',
  data: 'M4 9h13l-3.5-3.5M20 15H7l3.5 3.5',
}

const Icon = ({ id }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={ICON[id]} />
  </svg>
)

const TABS = [
  { id: 'recovery', label: 'Recovery' },
  { id: 'training', label: 'Training' },
  { id: 'sleep', label: 'Sleep' },
  { id: 'body', label: 'Body' },
  { id: 'fuel', label: 'Fuel' },
  { id: 'data', label: 'Data' },
]

// Training is a read-only view of the imported log, so it has nothing to show until something is
// imported. Recovery now leads with a readiness score built mostly from things logged here, so it
// works from empty too — as do Sleep, Body and Fuel.
const NEEDS_TRAINING = new Set(['training'])

export default function App() {
  const [S, setS] = useState(emptyState)
  const [settings, setSettings] = useState(null)
  const [tab, setTab] = useState('recovery')
  const [ready, setReady] = useState(false)

  // `now` is read once per render pass rather than per call so every panel on screen agrees on
  // what time it is — fatigue, the ETA and the body map must not disagree by a few milliseconds.
  const [now, setNow] = useState(() => Date.now())

  // The newest state, for callbacks that outlive the render they were made in: a cloud save that
  // returns another device's edits must land on today's state, not on the copy it started from.
  const latest = useRef(S)
  latest.current = S

  // Fields from the cloud are applied over whatever is current, saved locally, and not sent back
  // up — they came from there.
  const adopt = useCallback(async fields => {
    if (!fields) return
    const next = reresolveCustoms({ ...latest.current, ...fields })
    latest.current = next
    setS(next)
    await saveState(next)
  }, [])

  // Pull, then send anything this device has not saved yet. The second half is what makes a lost
  // save recoverable: iOS freezes a hidden page within moments, often before the save started on
  // the way out reaches GitHub, and the timer that would have retried it dies with the page. A
  // push with nothing new is a comparison, not a request, so doing this on every open is free.
  const sync = useCallback(async () => {
    if (!cloud.status().connected) return
    await adopt(await cloud.pull(latest.current))
    await adopt(await cloud.push(latest.current))
  }, [adopt])

  useEffect(() => {
    Promise.all([loadState(), loadSettings(), cloud.load()]).then(([state, s, c]) => {
      // Re-run identification on load. An exercise the matcher could not place last time may be
      // placeable now — improving the matcher then repairs existing history by itself, with no
      // re-import. Returns the same object when nothing changed, so this is free in the normal case.
      const repaired = reresolveCustoms(state)
      if (repaired !== state) saveState(repaired)
      latest.current = repaired
      setS(repaired)
      setSettings(s)
      setReady(true)
      // Pick up anything another device saved. The app is usable before this answers.
      if (c.connected) sync()
    })
  }, [sync])

  // Hidden is the last moment this page is sure to run, so a pending save goes out then; coming
  // back is the likeliest moment another device has saved.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') cloud.flush(latest.current)
      else sync()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [sync])

  // Theme follows the saved preference, and — while that preference is "system" — keeps
  // following the phone as it flips at dusk rather than only at launch.
  useEffect(() => {
    if (!settings) return
    applyTheme(settings.theme)
    return watchSystem(() => applyTheme(settings.theme))
  }, [settings?.theme])

  // Fatigue moves while the app sits open on the gym floor. A minute is finer than the readout.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60000)
    const wake = () => setNow(Date.now())
    document.addEventListener('visibilitychange', wake)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', wake) }
  }, [])

  const commitState = useCallback(async next => {
    latest.current = next
    setS(next)
    await saveState(next)
    cloud.schedule(() => latest.current, adopt)
  }, [adopt])

  const commitSettings = useCallback(async next => {
    setSettings(next)
    await saveSettings(next)
  }, [])

  const customKey = useMemo(() => {
    const list = S.customEx || []
    registerCustom(list)
    // The key has to cover the muscle weights, not just the ids. Assigning muscles to an
    // unidentified exercise changes what it trains while its id stays the same, and keying on
    // ids alone left the derived fatigue on a stale cached value — visibly 0% for a muscle the
    // detail panel was simultaneously reporting as trained.
    return list.map(c => `${c.id}:${Object.entries(c.muscleWeights || {}).flat().join('-')}`).join(',')
  }, [S.customEx])

  // The two expensive passes. Both scan the whole history, so they are memoised on the inputs
  // that actually move them rather than recomputed per tab switch.
  const bodyweightKg = useMemo(
    () => S.bodyweight?.length ? S.bodyweight[S.bodyweight.length - 1].w : null,
    [S.bodyweight],
  )
  const opts = useMemo(() => ({ bodyweightKg, unit: 'kg' }), [bodyweightKg])
  const fatigue = useMemo(() => fatigueOf(S.workouts, now, opts), [S.workouts, now, opts, customKey])
  const strength = useMemo(() => strengthOf(S.workouts, now, opts), [S.workouts, now, opts, customKey])

  // Shown on every screen but Data: each one reads differently when the import is a week old.
  const age = dataAge(S, now)

  if (!ready) return <div className="boot">Loading…</div>

  const blocked = !S.workouts.length && NEEDS_TRAINING.has(tab)
  const shared = { S, settings, now, opts, fatigue, strength, commitState, commitSettings, adopt, goTo: setTab }

  return (
    <div className="app">
      <header className="top">
        <h1>{TABS.find(t => t.id === tab).label}</h1>
        {S.workouts.length > 0 && tab !== 'data' && (
          <button className={'fresh' + (age.stale ? ' stale' : '')} onClick={() => setTab('data')}>
            <span className={'dot-state' + (age.stale ? ' stale' : '')} aria-hidden="true" />
            Hevy · {agoLabel(age.days)}
          </button>
        )}
      </header>

      <main className="body">
        {blocked ? (
          <Onboard onGo={() => setTab('data')} />
        ) : (
          <>
            {tab === 'recovery' && <Recovery {...shared} />}
            {tab === 'training' && <Training {...shared} />}
            {tab === 'sleep' && <Sleep {...shared} />}
            {tab === 'body' && <Body {...shared} />}
            {tab === 'fuel' && <Fuel {...shared} />}
            {tab === 'data' && <Data {...shared} />}
          </>
        )}
      </main>

      <nav className="tabs">
        {TABS.map(t => (
          <button
            key={t.id}
            className={'tab' + (tab === t.id ? ' on' : '')}
            onClick={() => setTab(t.id)}
          >
            <span className="tab-i" aria-hidden="true"><Icon id={t.id} /></span>
            <span className="tab-l">{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

function Onboard({ onGo }) {
  return (
    <div className="card empty">
      <h2>No training loaded yet</h2>
      <p>
        Baseline reads your Hevy log and works out per-muscle fatigue, recovery and detraining.
        It never writes back — keep logging in Hevy exactly as you do now.
      </p>
      <button className="btn primary" onClick={onGo}>Connect Hevy</button>
    </div>
  )
}
