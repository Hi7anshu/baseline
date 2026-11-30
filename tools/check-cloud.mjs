// Cloud backup against a fake GitHub: encryption, the three-way merge, and two devices.
//
//   node tools/check-cloud.mjs
//
// The fake answers the three endpoints cloud.js uses the way GitHub does — including a 409 when
// a write names a stale sha — so the conflict path is exercised, not just the happy one. What
// it cannot prove is the real network; that was checked separately with a CORS preflight.
import * as cloud from '../src/lib/cloud.js'
import { emptyState } from '../src/lib/store.js'

let fail = 0
const check = (ok, what) => { if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`) }

/* --------------------------------------------------------------- fake github -- */
const repo = { private: true, file: null, commits: 0 }
const json = (status, body) => ({ status, ok: status < 300, json: async () => body })
const gh = async (url, init = {}) => {
  const path = url.replace('https://api.github.com', '')
  if (!/^Bearer good$/.test(init.headers?.Authorization || '')) return json(401, {})
  if (path === '/repos/me/baseline-data') return json(200, { private: repo.private })
  if (path === `/repos/me/baseline-data/contents/${cloud.FILE}`) {
    if (init.method === 'GET') return repo.file ? json(200, { sha: repo.file.sha, content: repo.file.content }) : json(404, {})
    const body = JSON.parse(init.body)
    if ((repo.file?.sha || undefined) !== body.sha) return json(409, { message: 'sha mismatch' })
    repo.file = { sha: 'sha' + ++repo.commits, content: body.content }
    return json(200, { content: { sha: repo.file.sha }, commit: { sha: 'c' + repo.commits } })
  }
  return json(404, {})
}

// Each device has its own storage, so two "phones" can run in one process.
const device = () => { const m = new Map(); return { get: async k => m.get(k), set: async (k, v) => m.set(k, v), del: async k => m.delete(k) } }
const phone = device(), laptop = device()
const as = async (dev) => { cloud.useStorage(dev); cloud._resetForTests(); await cloud.load() }

/* -------------------------------------------------------------------- crypto -- */
{
  const salt = cloud.newSalt()
  const key = await cloud.deriveKey('correct horse', salt, 1000)
  const env = await cloud.seal({ hello: 'world' }, key, salt, 1000)
  check(!JSON.stringify(env).includes('world'), 'sealed envelope does not contain the plaintext')
  check((await cloud.unseal(env, key)).hello === 'world', 'round trip with the right passphrase')
  const wrong = await cloud.deriveKey('wrong horse', salt, 1000)
  let threw = null
  try { await cloud.unseal(env, wrong) } catch (e) { threw = e }
  check(threw instanceof cloud.WrongPassphrase, 'a wrong passphrase is refused, not decoded into garbage')
}

/* --------------------------------------------------------------------- merge -- */
{
  const base = { sleep: [{ d: '2026-11-01', q: 3 }, { d: '2026-11-02', q: 3 }], overrides: { a: 1 } }
  const local = { sleep: [{ d: '2026-11-01', q: 5 }], overrides: { a: 1, b: 2 } }               // edited 01, deleted 02, added b
  const remote = { sleep: [{ d: '2026-11-01', q: 3 }, { d: '2026-11-02', q: 3 }, { d: '2026-11-03', q: 4 }], overrides: { a: 9 } }
  const m = cloud.merge3(base, cloud.pick(local), cloud.pick(remote))
  check(m.sleep.find(r => r.d === '2026-11-01')?.q === 5, 'an edit on this device survives')
  check(!m.sleep.some(r => r.d === '2026-11-02'), 'a deletion on this device is not resurrected by the other copy')
  check(m.sleep.some(r => r.d === '2026-11-03'), "the other device's new night arrives")
  check(m.overrides.a === 9 && m.overrides.b === 2, 'map keys merge independently')
  const both = cloud.merge3({ sleep: [{ d: 'x', q: 1 }] }, { sleep: [{ d: 'x', q: 2 }] }, { sleep: [{ d: 'x', q: 3 }] })
  check(both.sleep[0].q === 2, 'when both changed the same night, this device wins')
}

/* ---------------------------------------------------------------- two devices -- */
const S1 = { ...emptyState(), workouts: [{ id: 'w', d: '2026-11-30' }], sleep: [{ d: '2026-11-29', bed: '23:30' }], profile: { heightCm: 178 } }

await as(phone)
let refused = null
try { await cloud.connect({ repo: 'me/baseline-data', token: 'bad', passphrase: 'longenough' }, S1, gh) } catch (e) { refused = e }
check(refused?.status === 401, 'a bad token is reported as such')

repo.private = false
refused = null
try { await cloud.connect({ repo: 'me/baseline-data', token: 'good', passphrase: 'longenough' }, S1, gh) } catch (e) { refused = e }
check(/public/.test(refused?.message || ''), 'a public repo is refused')
repo.private = true

const first = await cloud.connect({ repo: 'https://github.com/me/baseline-data', token: 'good', passphrase: 'longenough' }, S1, gh)
check(first.created && repo.commits === 1, 'first connect creates the encrypted file (1 commit)')
check(!repo.file.content.includes('23:30') && !Buffer.from(repo.file.content, 'base64').toString().includes('23:30'), 'GitHub holds no plaintext')
check(!Buffer.from(repo.file.content, 'base64').toString().includes('"workouts"'), 'workouts are not uploaded — Hevy holds them')

await cloud.push(S1, { fetchImpl: gh })
check(repo.commits === 1, 'saving unchanged data makes no commit')

// The laptop connects with the same passphrase and gets the phone's data.
await as(laptop)
let wrongPass = null
try { await cloud.connect({ repo: 'me/baseline-data', token: 'good', passphrase: 'not the one' }, emptyState(), gh) } catch (e) { wrongPass = e }
check(wrongPass instanceof cloud.WrongPassphrase, 'the wrong passphrase on a second device is refused')
const L = await cloud.connect({ repo: 'me/baseline-data', token: 'good', passphrase: 'longenough' }, emptyState(), gh)
check(!L.created && L.fields.sleep[0]?.bed === '23:30' && L.fields.profile.heightCm === 178, 'second device opens the same backup')
let laptopS = { ...emptyState(), ...L.fields, nutrition: [{ d: '2026-11-30', kcal: 2400 }] }
await cloud.push(laptopS, { fetchImpl: gh })
check(repo.commits === 2, 'laptop saves its food log')

// Meanwhile the phone, still on the old sha, logs a night: a conflict that must merge, not clobber.
await as(phone)
await cloud.load()
const phoneS = { ...S1, sleep: [...S1.sleep, { d: '2026-11-30', bed: '00:10' }] }
const adopted = await cloud.push(phoneS, { fetchImpl: gh })
check(repo.commits === 3, 'phone save after a conflict lands (409, merge, retry)')
check(adopted?.nutrition?.[0]?.kcal === 2400 && adopted.sleep.length === 2, "phone adopts the laptop's food and keeps its own new night")

await as(laptop)
await cloud.load()
const pulled = await cloud.pull(laptopS, { fetchImpl: gh })
check(pulled?.sleep?.some(r => r.d === '2026-11-30'), "laptop pulls the phone's new night")
check(cloud.status().connected && !cloud.status().error, 'no error left on the status line')

// The app applies what it pulled; do the same here.
laptopS = { ...laptopS, ...pulled }

// Someone deletes the file on GitHub: the next pull notices and the next save recreates it.
repo.file = null
await cloud.pull(laptopS, { fetchImpl: gh })
await cloud.push(laptopS, { fetchImpl: gh })
check(!!repo.file, 'a backup file deleted on GitHub is written again on the next save')

// "Clear local copy" with a backup connected: forgetting the sync point first means the empty
// state is read as new, not as "everything deleted", and the logs come straight back.
await cloud.forgetBase()
const restored = await cloud.pull(emptyState(), { fetchImpl: gh })
check(restored?.sleep?.length === 2 && restored.nutrition.length === 1, 'clearing the local copy restores logs from the backup')
const before = repo.commits
await cloud.push({ ...emptyState(), ...restored }, { fetchImpl: gh })
check(repo.commits === before, 'and nothing is deleted from the backup by it')

// A save scheduled before a pull must send what is current when it fires, not the old snapshot.
// schedule/flush use the global fetch, as in the app; point it at the fake.
globalThis.fetch = gh
let current = { ...emptyState(), ...restored }
cloud.schedule(() => current, () => {})
current = { ...current, checkins: [{ d: '2026-11-30', mood: 4 }] }
await cloud.flush(current)
await new Promise(r => setTimeout(r, 50))
const final = await cloud.unseal(JSON.parse(Buffer.from(repo.file.content, 'base64').toString()), (await (async () => {
  const env = JSON.parse(Buffer.from(repo.file.content, 'base64').toString())
  return cloud.deriveKey('longenough', Uint8Array.from(Buffer.from(env.kdf.salt, 'base64')), env.kdf.iterations)
})()))
check(final.checkins.length === 1 && final.sleep.length === 2, 'a scheduled save sends the latest state')

console.log(fail ? `\n${fail} FAILED` : '\nPASS')
process.exit(fail ? 1 : 0)
