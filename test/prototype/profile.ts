// The two profile experiments from the .NET test project. Neither is a shipped memory feature.
import { createHash } from 'node:crypto'
import { curatedMemory, graphMemory, validityOf, endOf, isValidAt } from '../../src/index.ts'
import type { CuratedEntry, CuratedStore, GraphNode, LocalGraph, Metadata } from '../../src/index.ts'

export type Field = { subject: string; field: string; scope?: string }
export type Authority = 'user' | 'hypothesis'
export type Claim = {
  claim: string; value: string; from: number; end?: number; source: string; handle: string; scope?: string
  auth: Authority; status: 'edited' | 'ended' | 'holding' | 'disabled'; revision: number; order: number
}
export type Read = { current?: Claim; rivals: Claim[]; outranked: Claim[]; edited: Claim[]; interrupted: string[] }
export const task = (subject: string) => 'profile:' + subject
export const summary = 'profile.summary'
const iso = (at: number) => new Date(at).toISOString().replace('.000Z', '.0000000+00:00')
const digest = (s: string, size = 8) => createHash('sha256').update(s).digest('hex').slice(0, size).toUpperCase()
export function identity(f: Field, value: string, at: number, src: string, auth: Authority = 'user') {
  return [f.field, new Date(at).toISOString().replace('.000Z', 'Z'), src, digest(value)].join('|') +
    (auth === 'hypothesis' ? '|h' : '') + (f.scope ? '|@' + f.scope : '')
}

function resolve(claims: Claim[]): Read {
  const [current, ...others] = claims.toSorted((a, b) =>
    Number(b.auth === 'user') - Number(a.auth === 'user') || b.from - a.from || b.order - a.order)
  return {
    current, rivals: others.filter(c => c.auth === current!.auth), outranked: others.filter(c => c.auth !== current!.auth),
    edited: [], interrupted: [],
  }
}

const checksum = (text: string, from: string, src: string, auth: string, scope = '') =>
  digest([text, from, src, auth, scope].join('\u001f'), 16)
export function metadata(f: Field, text: string, at: number, src: string, auth: Authority = 'user') {
  const from = iso(at)
  return { claim: identity(f, text, at, src, auth), from, src, auth, sum: checksum(text, from, src, auth, f.scope) }
}
function verified({ metadata: m, content, scope }: Pick<CuratedEntry, 'metadata' | 'content' | 'scope'>) {
  return !!m && m.claim !== undefined && m.from !== undefined && m.src !== undefined && m.auth !== undefined &&
    Number.isFinite(Date.parse(m.from)) && m.sum === checksum(content, m.from, m.src, m.auth, scope)
}
function claimOf(row: CuratedEntry): Claim {
  const { id, content, revision, metadata: m, enabled } = row
  const end = m?.ended ? Date.parse(m.ended) : undefined
  return {
    claim: m?.claim ?? 'unverified:' + id, value: content, from: m?.from ? Date.parse(m.from) : row.createdAt.getTime(),
    end, source: m?.src ?? '', handle: id + ':' + revision, scope: row.scope || undefined,
    auth: m?.auth === 'hypothesis' ? 'hypothesis' : 'user', revision, order: id,
    status: !verified(row) ? 'edited' : end !== undefined ? 'ended' : enabled ? 'holding' : 'disabled',
  }
}

const byId = (a: CuratedEntry, b: CuratedEntry) => a.id - b.id
const byTime = (a: Claim, b: Claim) => a.from - b.from || a.order - b.order
function collapse(rows: CuratedEntry[]) {
  const seen = new Set<string>()
  return rows.toSorted(byId).filter(r => {
    if (!verified(r)) return true
    const k = r.metadata!.claim!
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
const holds = (c: Claim, at: number) => (c.status === 'holding' || c.status === 'ended') && c.from <= at && (c.end === undefined || at < c.end)
function readFrom(entries: CuratedEntry[], at: number) {
  const rows = collapse(entries), claims = rows.map(claimOf)
  const written = new Set(rows.map(r => r.metadata?.claim))
  const interrupted = new Set<string>()
  for (const r of rows) {
    const m = r.metadata
    if (verified(r) && m?.by && !written.has(m.by) && Date.parse(m.ended!) <= at) interrupted.add(m.by)
  }
  const holding = claims.filter(c => holds(c, at))
  const read = resolve(interrupted.size ? [] : holding)
  if (interrupted.size) read.outranked = holding
  read.edited = claims.filter(c => c.status === 'edited')
  read.interrupted = [...interrupted].sort()
  return read
}
const guard = (field: string) => { if (field === summary) throw new Error('Reserved summary cache') }
export function overCurated(store: CuratedStore) {
  const engine = curatedMemory('profile/curated', store, { kind: null })
  const list = (subject: string, kind?: string, scope?: string) => store.list({ taskKey: task(subject), kind, scope, enabledOnly: false })
  const slot = async (f: Field) => (await list(f.subject, f.field, f.scope)).filter(row => (row.scope || undefined) === f.scope)
  const find = async (f: Field, id: string) => collapse(await slot(f)).find(r => r.metadata?.claim === id)
  async function add(f: Field, content: string, enabled: boolean, metadata: Metadata) {
    const id = await store.add({ taskKey: task(f.subject), scope: f.scope, kind: f.field, content, enabled, metadata })
    const copies = (await slot(f)).filter(r => r.metadata?.claim === metadata.claim).sort(byId)
    for (const extra of copies.slice(1)) await store.remove(extra.id)
    return copies[0] ?? (await store.get(id))!
  }
  async function snapshot(subject: string, now: number, scopes: string[] = []) {
    const taskKey = task(subject)
    const slots = new Map<string, CuratedEntry[]>()
    for (const r of await store.forComposition(taskKey, scopes, false)) {
      if (r.taskKey !== taskKey || r.kind === summary) continue
      const k = r.kind + '\0' + (r.scope ?? '')
      if (!slots.has(k)) slots.set(k, [])
      slots.get(k)!.push(r)
    }
    const fields = [...slots.keys()].sort().map(k => {
      const rows = slots.get(k)!
      return { subject, field: rows[0]!.kind, scope: rows[0]!.scope || undefined, read: readFrom(rows, now) }
    })
    const version = digest(fields.map(({ field, scope, read }) =>
      [field, scope, read.current?.claim, read.interrupted.join(','), read.edited.map(c => c.claim).join(',')].join('|')).join('\n'))
    return { subject, version, fields, find: (field: string, scope?: string) => fields.find(v => v.field === field && v.scope === scope) }
  }
  return {
    snapshot,
    async set(f: Field, value: string, at: number, source: string, auth: Authority = 'user') {
      guard(f.field)
      const m = metadata(f, value, at, source, auth)
      return claimOf(await find(f, m.claim) ?? await add(f, value, true, m))
    },
    async read(f: Field, now: number) { return readFrom(await slot(f), now) },
    async correct(f: Field, value: string, from: number, source: string, basedOn: string, auth: Authority = 'user') {
      guard(f.field)
      const m = metadata(f, value, from, source, auth)
      if (await find(f, m.claim)) return 'applied'
      const [id, revision] = basedOn.split(':').map(Number)
      const row = await store.get(id!)
      if (!row || row.kind !== f.field || row.taskKey !== task(f.subject) || (row.scope || undefined) !== f.scope) return 'missing'
      if (row.metadata?.by !== m.claim) {
        if (!verified(row)) return 'edited'
        const old = claimOf(row)
        if (auth === 'hypothesis' && old.auth === 'user') return 'outranked'
        if (from < old.from) throw new Error('Correction predates claim')
        const gate = await store.update(row.id, { enabled: false, metadata: { ...row.metadata, ended: iso(from), by: m.claim } }, revision)
        if (gate === 'not-found') return 'missing'
        if (gate !== 'updated' && (await store.get(row.id))?.metadata?.by !== m.claim) return await find(f, m.claim) ? 'applied' : 'stale'
      }
      await add(f, value, true, m)
      return 'applied'
    },
    async history(f: Field) { return collapse(await slot(f)).map(claimOf).sort(byTime) },
    async asOf(f: Field, at: number) { return resolve((await this.history(f)).filter(c => holds(c, at))).current },
    async forget(subject: string) { for (const row of await list(subject)) await store.remove(row.id) },
    async export(subject: string) {
      const lines: string[] = []
      await engine.export(task(subject), undefined, line => { if (JSON.parse(line).kind !== summary) lines.push(line) })
      return lines
    },
    async import(subject: string, lines: string[]) {
      let imported = 0, present = 0, rejected = 0
      for (const line of lines) {
        if (!line.trim()) continue
        const body = JSON.parse(line)
        if (body.record !== 'curated' || typeof body.kind !== 'string' || typeof body.content !== 'string') throw new Error('Invalid record')
        const f: Field = { subject, field: body.kind, scope: body.scope || undefined }
        if (body.kind === summary || !verified(body)) { rejected++; continue }
        if (await find(f, body.metadata.claim)) { present++; continue }
        await add(f, body.content, body.enabled === true, body.metadata)
        imported++
      }
      return { imported, present, rejected }
    },
    async rename(subject: string, from: string, to: string) {
      guard(to)
      let moved = 0
      for (const row of await list(subject, from)) {
        if (await store.update(row.id, { kind: to }) === 'updated') moved++
        else if (row.metadata?.claim && await find({ subject, field: to, scope: row.scope }, row.metadata.claim) && await store.remove(row.id)) moved++
      }
      return moved
    },
    async prune(_subject: string) { return 0 },
    async fingerprint(subject: string) {
      return JSON.stringify((await list(subject)).sort(byId).map(r => [r.id, r.revision, r.enabled, r.kind, r.updatedAt]))
    },
    async putSummary(subject: string, content: string, now: number) {
      const metadata = { cache: 'true', version: (await snapshot(subject, now)).version }
      const [row] = await list(subject, summary)
      if (row) await store.update(row.id, { content, metadata })
      else await store.add({ taskKey: task(subject), kind: summary, content, metadata })
    },
    async getSummary(subject: string, now: number) {
      const [row] = await list(subject, summary)
      if (row) return { text: row.content, fresh: row.metadata?.version === (await snapshot(subject, now)).version }
    },
  }
}

export function ledger(store: LocalGraph, now: number, compensate = true) {
  const name = 'profile/ledger'
  const engine = graphMemory(name, store, {}, { now: () => new Date(now) })
  const scan = (subject: string, field?: string) => store.seed(name, task(subject), field, undefined, 2_147_483_647)
  const write = (f: Field, value: string, from: number, source: string) => ({
    taskKey: task(f.subject), scope: f.field, content: JSON.stringify({ C: identity(f, value, from, source), V: value }),
    grade: 'authoritative' as const, metadata: { src: source }, validFrom: new Date(from),
  })
  function toClaim(node: GraphNode): Claim {
    const { C, V } = JSON.parse(node.content)
    return {
      claim: C, value: V, from: node.validFrom!.getTime(), end: endOf(validityOf(node)!)?.getTime(),
      source: node.metadata!.src!, handle: String(node.id), order: node.id, auth: 'user', revision: 0, status: 'holding',
    }
  }
  const read = async (f: Field, at: number) =>
    resolve(scan(f.subject, f.field).filter(n => isValidAt(validityOf(n)!, new Date(at))).map(toClaim))
  return {
    read,
    async set(f: Field, value: string, from: number, source: string) {
      const written = await engine.remember(write(f, value, from, source))
      return toClaim(store.get(name, Number(written.reference.id))!)
    },
    async correct(f: Field, value: string, from: number, source: string, basedOn: string) {
      const predecessor = Number(basedOn)
      if (!store.get(name, predecessor)) return 'missing'
      const next = write(f, value, from, source)
      try {
        await engine.remember({ ...next, supersedes: [{ engine: name, id: basedOn }] })
        return 'applied'
      } catch (error) {
        const winner = store.get(name, predecessor)?.supersededBy
        if (!winner) throw error
        if (compensate) {
          const orphan = scan(f.subject, f.field).find(n => n.content === next.content)
          if (orphan && !orphan.supersededAt && winner !== orphan.id) {
            store.supersede(name, [{ superseded: orphan.id, by: winner, at: orphan.validFrom! }])
          }
        }
        return 'stale'
      }
    },
    async history(f: Field) { return scan(f.subject, f.field).map(toClaim).sort(byTime) },
    async asOf(f: Field, at: number) { return (await read(f, at)).current },
    async forget(subject: string) { await engine.forget(task(subject)) },
    async export(subject: string) {
      const lines: string[] = []
      await engine.export(task(subject), undefined, line => { lines.push(line) })
      return lines
    },
    async import(subject: string, lines: string[]) { return engine.import(task(subject), undefined, lines) },
    async rename(subject: string, from: string, to: string) {
      const lines: string[] = []
      const { exported } = await engine.export(task(subject), from, line => { lines.push(line) })
      if (!exported) return 0
      const { imported, alreadyPresent } = await engine.import(task(subject), to, lines)
      if (imported + alreadyPresent === exported) await engine.forget(task(subject), from)
      return imported + alreadyPresent
    },
    async prune(subject: string) { return engine.prune(task(subject), { minRetrievability: 1 }) },
    async fingerprint(subject: string) {
      return JSON.stringify(scan(subject).sort((a, b) => a.id - b.id).map(n => [n.id, n.scope, n.recallCount, n.stability, n.age, n.supersededAt, n.supersededBy]))
    },
  }
}
