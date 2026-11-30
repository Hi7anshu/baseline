// Encrypted backup to a private GitHub repo you own. A backend with nothing to keep running.
//
// Training is safe already — Hevy holds it. What is not safe is everything logged only here:
// the sleep diary, check-ins, food, measurements, profile and the exercise identifications you
// made by hand. Until now those lived in this browser's storage and in whatever backup file you
// remembered to export, and iOS is allowed to clear a web app's storage.
//
// So this writes them, encrypted, to one file in a private repo:
//
//   - **No server.** `api.github.com` answers browsers directly (Access-Control-Allow-Origin: *,
//     Authorization and PUT allowed — checked 2026-11-30), so nothing sits in between.
//   - **No key in the app.** The token is one you create, scoped to that one repo, pasted on your
//     device like the Hevy key. It ships to nobody.
//   - **GitHub sees ciphertext only.** AES-GCM-256 under a key derived from your passphrase with
//     PBKDF2-SHA-256 (600k iterations, OWASP's 2023 figure). The passphrase is never stored; the
//     derived key is kept on this device as a non-extractable CryptoKey, so saves need no prompt.
//   - **History for free.** Every save is a commit, so any earlier day can be restored.
//
// Two devices can both write. Merging is three-way against the last version this device synced,
// per record (one per date for diary-style data, one per key for maps), so an edit on one phone
// and a different edit on the laptop both survive, and a deletion propagates instead of being
// resurrected by the other side's copy. When both sides changed the same record, this device's
// version wins — it is the one being edited right now.
import { get, set, del } from 'idb-keyval'

// Swappable so the checks can run in Node, which has WebCrypto and fetch but no IndexedDB.
let storage = { get, set, del }
export const useStorage = impl => { storage = impl }
/** Tests only: forget the in-memory session so the next load() reads the swapped storage. */
export const _resetForTests = () => { meta = null; loaded = false; clearTimeout(timer); timer = null }

const META_KEY = 'baseline-cloud'
export const FILE = 'baseline-data.enc.json'
const API = 'https://api.github.com'
const ITERATIONS = 600000

/** What gets saved. Workouts are left out on purpose — Hevy is their backup, and they are the
 *  bulk of the state: a year of them encrypted and re-committed several times a day would bloat
 *  the repo, while everything below stays in the tens of kilobytes. */
export const KEYED = ['measurements', 'nutrition', 'sleep', 'checkins', 'bodyweight']
export const MAPS = ['profile', 'overrides', 'foods']

export const pick = S => Object.fromEntries([
  ...KEYED.map(k => [k, Array.isArray(S?.[k]) ? S[k] : []]),
  ...MAPS.map(k => [k, S?.[k] && typeof S[k] === 'object' ? S[k] : {}]),
])

/* ------------------------------------------------------------------ crypto -- */

const enc = new TextEncoder()
const dec = new TextDecoder()

const toB64 = bytes => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromB64 = b64 => Uint8Array.from(atob(String(b64).replace(/\s/g, '')), c => c.charCodeAt(0))

export async function deriveKey(passphrase, salt, iterations = ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}

export const newSalt = () => crypto.getRandomValues(new Uint8Array(16))

/** Seal a payload. The envelope carries everything except the passphrase needed to open it. */
export async function seal(data, key, salt, iterations = ITERATIONS) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data))))
  return {
    app: 'baseline', v: 1, savedAt: new Date().toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toB64(salt) },
    cipher: 'AES-GCM', iv: toB64(iv), ct: toB64(ct),
  }
}

export class WrongPassphrase extends Error {
  constructor() { super('That passphrase does not open the backup in this repo.'); this.name = 'WrongPassphrase' }
}

export async function unseal(envelope, key) {
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(envelope.iv) }, key, fromB64(envelope.ct))
    return JSON.parse(dec.decode(plain))
  } catch {
    // AES-GCM authenticates: a wrong key fails here rather than producing garbage.
    throw new WrongPassphrase()
  }
}

/* ------------------------------------------------------------------- merge -- */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// One record's outcome given the version last synced, ours and theirs. `undefined` is "absent",
// which is how a deletion on either side is expressed.
function pick3(b, l, r) {
  if (same(l, r)) return l
  if (same(l, b)) return r      // only they changed it
  if (same(r, b)) return l      // only we changed it
  return l                      // both did: the device being edited now wins
}

function mergeKeyed(base = [], local = [], remote = []) {
  const idx = arr => new Map(arr.filter(x => x && x.d).map(x => [x.d, x]))
  const B = idx(base), L = idx(local), R = idx(remote)
  const out = []
  for (const d of new Set([...L.keys(), ...R.keys(), ...B.keys()])) {
    const v = pick3(B.get(d), L.get(d), R.get(d))
    if (v !== undefined) out.push(v)
  }
  return out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))
}

function mergeMap(base = {}, local = {}, remote = {}) {
  const out = {}
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)])) {
    const v = pick3(base[k], local[k], remote[k])
    if (v !== undefined) out[k] = v
  }
  return out
}

/**
 * Three-way merge of the synced fields.
 *
 * @param {object|null} base   What this device last saw in the cloud, or null on first connect —
 *                             then nothing counts as deleted and both sides are unioned.
 * @param {object} local       Picked from current state.
 * @param {object} remote      Decrypted cloud copy.
 */
export function merge3(base, local, remote) {
  const b = base || {}
  return Object.fromEntries([
    ...KEYED.map(k => [k, mergeKeyed(b[k], local[k], remote[k])]),
    ...MAPS.map(k => [k, mergeMap(b[k], local[k], remote[k])]),
  ])
}

/* ------------------------------------------------------------------ github -- */

export class CloudError extends Error {
  constructor(message, status) { super(message); this.name = 'CloudError'; this.status = status }
}

export function parseRepo(input) {
  const s = String(input || '').trim()
    .replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
  return /^[\w.-]+\/[\w.-]+$/.test(s) ? s : null
}

/** A tiny client. `fetchImpl` is injectable so the checks can run against a fake GitHub. */
export function github(repo, token, fetchImpl = (...a) => fetch(...a)) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  async function call(method, path, body, opts = {}) {
    const res = await fetchImpl(API + path, {
      method, headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined, keepalive: !!opts.keepalive,
    })
    if (res.status === 401) throw new CloudError('GitHub rejected the token — it has expired or was not copied whole. Paste a new one.', 401)
    if (res.status === 403) throw new CloudError('The token cannot write to that repo. It needs Contents: Read and write on it.', 403)
    return res
  }
  return {
    async check() {
      const res = await call('GET', `/repos/${repo}`)
      if (res.status === 404) throw new CloudError(`No repo ${repo} that this token can see.`, 404)
      if (!res.ok) throw new CloudError(`GitHub returned ${res.status}.`, res.status)
      const info = await res.json()
      if (!info.private) throw new CloudError(`${repo} is public. Use a private repo — the file is encrypted, but its history should not be on show.`, 0)
      return info
    },
    /** The current file, or null if there is none yet. */
    async read() {
      const res = await call('GET', `/repos/${repo}/contents/${FILE}`)
      if (res.status === 404) return null
      if (!res.ok) throw new CloudError(`GitHub returned ${res.status} reading the backup.`, res.status)
      const file = await res.json()
      return { sha: file.sha, envelope: JSON.parse(dec.decode(fromB64(file.content))) }
    },
    /** Write; `sha` is the version being replaced. A stale one comes back as a 409/422 conflict. */
    async write(envelope, sha, opts) {
      const res = await call('PUT', `/repos/${repo}/contents/${FILE}`, {
        message: `Baseline save ${envelope.savedAt.slice(0, 16).replace('T', ' ')}`,
        content: toB64(enc.encode(JSON.stringify(envelope))),
        ...(sha ? { sha } : {}),
      }, opts)
      if (res.status === 409 || res.status === 422) return { conflict: true }
      if (!res.ok) throw new CloudError(`GitHub returned ${res.status} saving the backup.`, res.status)
      const out = await res.json()
      return { sha: out.content.sha, commit: out.commit?.sha }
    },
  }
}

/* ----------------------------------------------------------------- session -- */

// Everything this device remembers about the connection. Kept apart from settings on purpose:
// settings go into the backup file, and the token must not.
//   { repo, token, key: CryptoKey, salt, iterations, sha, base, savedAt, error }
const listeners = new Set()
let meta = null
let loaded = false
let chain = Promise.resolve()
let timer = null
let pending = null

const emit = () => listeners.forEach(fn => fn(status()))
const persist = async () => { if (meta) await storage.set(META_KEY, meta); emit() }
const queue = job => (chain = chain.then(job, job))

export function status() {
  if (!meta) return { connected: false }
  return { connected: true, repo: meta.repo, savedAt: meta.savedAt, error: meta.error || null, busy: !!pending || !!timer }
}

export function onStatus(fn) { listeners.add(fn); fn(status()); return () => listeners.delete(fn) }

export async function load() {
  if (!loaded) { meta = (await storage.get(META_KEY)) || null; loaded = true; emit() }
  return status()
}

/**
 * Connect this device. Verifies the repo, then either opens the existing backup with the
 * passphrase (a second device, or a reinstall) or starts a new one.
 *
 * @returns {{ fields: object, created: boolean }} The synced fields with the cloud copy merged
 *   in — apply them over the latest state, never over a copy taken before the await.
 */
export async function connect({ repo: repoInput, token, passphrase }, S, fetchImpl) {
  const repo = parseRepo(repoInput)
  if (!repo) throw new CloudError('Write the repo as owner/name, e.g. hi7anshu/baseline-data.', 0)
  if (!token?.trim()) throw new CloudError('Paste the token.', 0)
  if (!passphrase || passphrase.length < 8) throw new CloudError('Use a passphrase of at least 8 characters.', 0)

  const gh = github(repo, token.trim(), fetchImpl)
  await gh.check()
  const existing = await gh.read()

  let salt, iterations, key, merged = pick(S), sha = null, base = null
  if (existing) {
    salt = fromB64(existing.envelope.kdf.salt)
    iterations = existing.envelope.kdf.iterations
    key = await deriveKey(passphrase, salt, iterations)
    const remote = await unseal(existing.envelope, key)
    merged = merge3(null, pick(S), remote)
    sha = existing.sha
    base = remote
  } else {
    salt = newSalt()
    iterations = ITERATIONS
    key = await deriveKey(passphrase, salt, iterations)
  }

  meta = { repo, token: token.trim(), key, salt, iterations, sha, base, savedAt: null, error: null }
  await persist()
  await push({ ...S, ...merged }, { fetchImpl })
  return { fields: merged, created: !existing }
}

/** Swap in a new token after the old one expired. The key and history are untouched. */
export async function setToken(token, fetchImpl) {
  if (!meta) return
  await github(meta.repo, token.trim(), fetchImpl).check()
  meta.token = token.trim()
  meta.error = null
  await persist()
}

/**
 * Treat the cloud copy as new to this device. Used when the local copy is cleared on purpose:
 * without this, the merge would read "everything deleted here" and propagate that to GitHub.
 * With it, the next pull is a plain union and the logs come back.
 */
export async function forgetBase() {
  if (!meta) return
  Object.assign(meta, { sha: null, base: null })
  await persist()
}

export async function disconnect() {
  clearTimeout(timer); timer = null
  meta = null
  await storage.del(META_KEY)
  emit()
}

/**
 * Bring this device up to date with the cloud copy.
 *
 * @returns {object|null} Merged synced fields when the cloud had something this device lacked.
 */
export function pull(S, { fetchImpl } = {}) {
  return queue(async () => {
    if (!meta) return null
    try {
      const gh = github(meta.repo, meta.token, fetchImpl)
      const remoteFile = await gh.read()
      // The file is gone (deleted on GitHub, or the repo was reset): forget the version this
      // device thought it had, so the next save writes a fresh copy instead of skipping.
      if (!remoteFile) { Object.assign(meta, { sha: null, base: null, error: null }); await persist(); return null }
      if (remoteFile.sha === meta.sha) { meta.error = null; await persist(); return null }
      const remote = await unseal(remoteFile.envelope, meta.key)
      const local = pick(S)
      const merged = merge3(meta.base, local, remote)
      meta.sha = remoteFile.sha
      meta.base = remote
      meta.error = null
      await persist()
      return same(merged, local) ? null : merged
    } catch (ex) {
      meta.error = ex.message
      await persist()
      return null
    }
  })
}

/**
 * Save now. Skips the write when nothing synced has changed, and on a conflict (another device
 * saved in between) merges their copy in and tries once more.
 *
 * @returns {object|null} Synced fields with another device's changes merged in, when there were any.
 */
export function push(S, { fetchImpl, keepalive } = {}) {
  return queue(async () => {
    if (!meta) return null
    const gh = github(meta.repo, meta.token, fetchImpl)
    let data = pick(S)
    let adopted = null
    pending = true
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (meta.sha && same(data, meta.base)) { meta.error = null; return adopted }
        const envelope = await seal(data, meta.key, meta.salt, meta.iterations)
        const res = await gh.write(envelope, meta.sha, { keepalive })
        if (!res.conflict) {
          Object.assign(meta, { sha: res.sha, base: data, savedAt: envelope.savedAt, error: null })
          return adopted
        }
        const remoteFile = await gh.read()
        const remote = remoteFile ? await unseal(remoteFile.envelope, meta.key) : null
        data = remote ? merge3(meta.base, data, remote) : data
        meta.sha = remoteFile?.sha || null
        meta.base = remote
        adopted = data
      }
      throw new CloudError('Another device kept saving at the same moment. Try Save now.', 409)
    } catch (ex) {
      meta.error = ex.message
      return adopted
    } finally {
      pending = null
      await persist()
    }
  })
}

/**
 * Called on every state change: save a little later, so a burst of edits is one commit.
 *
 * Takes a getter, not a state: by the time the timer fires, a pull may have merged another
 * device's edits in, and saving the snapshot from when the timer was set would delete them.
 */
export const DEBOUNCE_MS = 20000
export function schedule(getState, onAdopt) {
  if (!meta) return
  clearTimeout(timer)
  timer = setTimeout(async () => {
    timer = null
    const adopted = await push(getState())
    if (adopted) onAdopt?.(adopted)
  }, DEBOUNCE_MS)
  emit()
}

/** Called when the app is hidden: a scheduled save goes out now rather than never. */
export function flush(S) {
  if (!meta || !timer) return
  clearTimeout(timer); timer = null
  push(S, { keepalive: true })
}
