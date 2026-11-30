import { useEffect, useState } from 'react'
import * as cloud from '../lib/cloud.js'
import { agoLabel } from '../lib/freshness.js'

const since = iso => {
  if (!iso) return 'not yet'
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} h ago`
  return agoLabel(Math.round(hours / 24))
}

/**
 * Cloud backup: an encrypted copy of what only this device holds, in a private GitHub repo.
 *
 * Set up once per device. After that it saves by itself a few seconds after anything is logged
 * and picks up another device's saves when the app is opened — this card is just status.
 */
export default function Cloud({ S, adopt }) {
  const [st, setSt] = useState(cloud.status())
  const [form, setForm] = useState({ repo: '', token: '', pass: '', again: '' })
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState(null)
  const [msg, setMsg] = useState(null)

  useEffect(() => cloud.onStatus(setSt), [])

  const field = k => e => setForm(f => ({ ...f, [k]: e.target.value }))

  async function onConnect() {
    setErr(null); setMsg(null)
    if (form.pass !== form.again) return setErr('The two passphrases do not match.')
    setBusy('Checking the repo and deriving the key…')
    try {
      const { fields, created } = await cloud.connect({ repo: form.repo, token: form.token, passphrase: form.pass }, S)
      await adopt(fields)
      setForm({ repo: '', token: '', pass: '', again: '' })
      setMsg(created
        ? 'Connected. The first encrypted copy is saved — from now on it saves by itself.'
        : 'Connected, and the backup already in the repo has been merged into this device.')
    } catch (ex) {
      setErr(ex.message || 'Could not connect.')
    } finally {
      setBusy(null)
    }
  }

  async function onSaveNow() {
    setErr(null); setMsg(null)
    const fields = await cloud.pull(S)
    if (fields) await adopt(fields)
    await adopt(await cloud.push({ ...S, ...(fields || {}) }))
    if (!cloud.status().error) setMsg('Up to date with the repo.')
  }

  async function onNewToken() {
    setErr(null); setMsg(null)
    try {
      await cloud.setToken(form.token)
      setForm(f => ({ ...f, token: '' }))
      await onSaveNow()
    } catch (ex) {
      setErr(ex.message || 'GitHub did not accept that token.')
    }
  }

  async function onDisconnect() {
    if (!confirm('Disconnect this device? The backup stays in the repo — connecting again with the same passphrase brings it back.')) return
    await cloud.disconnect()
    setMsg('Disconnected. Nothing was deleted from GitHub.')
  }

  if (st.connected) {
    return (
      <section className="card">
        <div className="hub-head">
          <div>
            <h2 className="c-h" style={{ margin: 0 }}>Cloud backup</h2>
            <p className={'hub-s' + (st.error ? ' stale' : '')}>
              {st.error ? 'Not syncing' : st.busy ? 'Saving…' : `Saved ${since(st.savedAt)}`} · {st.repo}
            </p>
          </div>
          <span className={'dot-state' + (st.error ? ' stale' : '')} aria-hidden="true" />
        </div>
        {st.error && <div className="note err" style={{ marginBottom: 12 }}>{st.error}</div>}
        {st.error && /token/i.test(st.error) && (
          <div style={{ marginBottom: 14 }}>
            <input className="input" type="password" placeholder="New GitHub token" value={form.token}
              onChange={field('token')} autoComplete="off" spellCheck={false} />
            <button className="btn primary" disabled={!form.token.trim()} onClick={onNewToken}>Use this token</button>
          </div>
        )}
        {err && <div className="note err" style={{ marginBottom: 12 }}>{err}</div>}
        <p className="p">
          Sleep, check-ins, food, measurements, profile and your exercise fixes are encrypted on
          this device and saved to your repo a few seconds after each change. Training comes back
          from Hevy.
        </p>
        <div className="btn-row">
          <button className="btn" onClick={onSaveNow}>Save now</button>
          <a className="btn" href={`https://github.com/${st.repo}/commits`} target="_blank" rel="noreferrer">History ↗</a>
        </div>
        <button className="btn danger" style={{ marginTop: 8 }} onClick={onDisconnect}>Disconnect this device</button>
        {msg && <div className="note ok" style={{ marginTop: 12 }}>{msg}</div>}
      </section>
    )
  }

  return (
    <section className="card">
      <h2 className="c-h">Cloud backup</h2>
      <p className="p">
        Everything except training lives only on this phone. Connect a private GitHub repo and it
        is saved there automatically, encrypted with a passphrase only you know, with every
        version kept.
      </p>
      <details className="why" style={{ marginTop: 0, marginBottom: 14 }}>
        <summary>Set it up (about two minutes)</summary>
        <ol className="setup">
          <li>
            <a href="https://github.com/new" target="_blank" rel="noreferrer">Create a repo</a> called
            {' '}<strong>baseline-data</strong>, set to <strong>Private</strong>.
          </li>
          <li>
            <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Create a token</a>:
            {' '}Repository access → <strong>Only select repositories</strong> → baseline-data;
            Permissions → <strong>Contents: Read and write</strong>. Pick the longest expiry you
            are comfortable with — when it lapses, this card says so and you paste a new one.
          </li>
          <li>
            Choose a passphrase you will remember. It is never stored or sent: lose it and the
            copy on GitHub cannot be opened, by you or anyone. Keep exporting a backup file now
            and then as well.
          </li>
          <li>On a second device, enter the same three things — it opens the same backup.</li>
        </ol>
      </details>
      <div className="form">
        <input className="input" placeholder="owner/baseline-data" value={form.repo} onChange={field('repo')}
          autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        <input className="input" type="password" placeholder="GitHub token" value={form.token} onChange={field('token')}
          autoComplete="off" spellCheck={false} />
        <input className="input" type="password" placeholder="Passphrase (8+ characters)" value={form.pass} onChange={field('pass')}
          autoComplete="new-password" />
        <input className="input" type="password" placeholder="Passphrase again" value={form.again} onChange={field('again')}
          autoComplete="new-password" />
      </div>
      <button className="btn primary" disabled={!!busy} onClick={onConnect} style={{ marginTop: 4 }}>Connect</button>
      {busy && <div className="note busy" style={{ marginTop: 12 }}>{busy}</div>}
      {err && <div className="note err" style={{ marginTop: 12 }}>{err}</div>}
      {msg && <div className="note ok" style={{ marginTop: 12 }}>{msg}</div>}
      <p className="foot">
        The token stays on this device, is left out of backup files, and goes nowhere but GitHub.
        Baseline still has no server: the browser talks to GitHub directly.
      </p>
    </section>
  )
}
