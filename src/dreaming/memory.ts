// Dreams kept in the memory they are about, so that by day an ordinary search finds what was said through them. The journal's
// planner reads, asks and checks. Here is what a memory has read of itself, and what becomes of the findings.

import { randomUUID } from 'node:crypto'
import { ArgumentError } from '../core/errors.ts'
import type { Ask, Cancel } from '../core/models.ts'
import { whenOf } from '../entries.ts'
import { onlyKnown, type Names } from '../known.ts'
import type { Changes, Memory } from '../memory.ts'
import type { MemoryItem, Where } from '../types.ts'
import { plan } from './planner.ts'
import { displayText, dreamPresets, dreamRecipes, keyOf, planOptions, type DreamCall, type DreamChange, type DreamCheck, type DreamOptions, type DreamRebuild, type DreamSource, type PlanOptions } from './records.ts'
import type { Ground } from './windows.ts'

export interface DreamSettings extends Omit<DreamOptions, 'check' | 'deleteOriginals'> {
  /** Send both messages to your model and return its reply as text. It gets a JSON Schema for the reply, and `maxTokens`. */
  ask: Ask
  /** Model for checks and reviews of earlier hunches. Defaults to `ask`. */
  checkedBy?: Ask
  /**
   * How hard each finding is checked against its sources. The default `'soft'` refuses contradictions and misattributions. `'hard'`
   * (also `'strict'`) audits every claim, and a merge has to keep all it merges. With false nothing is checked, and no hunch is
   * marked or reviewed.
   */
  check?: DreamCheck | 'strict'
  /** Another name for `windowSize`. */
  entries?: number
  /** Most characters of the records in a prompt, in place of `maxPromptBytes`. The instructions aren't counted. */
  characters?: number
  /**
   * Begin with the oldest of what is unread, the default, or with the newest, or take turns, beginning with the newest. The last two
   * need the switch `nearestOnly`, which the default recipe has. `'both'` is the same as the switch `bothEnds`.
   */
  end?: 'oldest' | 'newest' | 'both'
}

/** Options for one dream or night. Settings here take the place of those of `dreaming`. */
export interface DreamingOptions extends Partial<DreamSettings> {
  taskKey: string
  scope?: string
  /** Name for reading progress of its own within a task. Defaults to `'default'`. */
  direction?: string
  /** What this direction is for and what it leaves out, added to the instructions. */
  wants?: string
  /** Select the current originals to consider. By default isolated kinds are skipped. A filter of your own replaces that. */
  where?: Where
  /** Delete the sources once a checked summary is accepted. Irreversible, even with `undo`. Defaults to false. */
  fold?: boolean
}

/** A proposed entry, a link or a verdict on a hunch. Remove what you don't want before you accept. */
export type Finding =
  | {
    /** A reusable rule, a summary of a topic, or a merge of what was said twice. */
    what: 'entry'
    form: 'rule' | 'topic' | 'merge'
    text: string
    /** IDs of the originals it rests on. */
    from: number[]
    /** IDs of earlier dream entries it cites. */
    builtOn?: number[]
    /** Reason the originals give, if any. */
    reason?: string
    /** The model holds this rule to be general. */
    general?: true
    /** Something in it isn't stated by the originals. Say so wherever you show it. */
    hunch?: true
    /** Earlier dream entry it takes the place of. A hunch keeps its reason out of the history. */
    revises?: number
    /** Dream entry it was made anew for, since that one lost what it was built on. */
    rebuilds?: number
  }
  /** A connection, `'reminds-of'` both ways by default. Set `kind` for another one. The text can end with a suggestion of the dream. */
  | { what: 'link'; text: string; from: number[]; kind?: string }
  /** Something new confirms or corrects an earlier hunch. You can add a reason to a correction. */
  | { what: 'verdict'; of: number; outcome: 'confirmed' | 'corrected'; from: number[]; reason?: string }

/** A proposal that became no finding, as the model wrote it. It wasn't checked. */
export interface Dropped {
  proposal: unknown
  /**
   * `'form'` isn't what was asked for or cites a number that wasn't shown. `'evidence'` breaks a rule for its kind, for example by
   * citing one source. `'there'` repeats the exact text of an entry, of an earlier dream of this direction or of another proposal.
   */
  why: 'form' | 'evidence' | 'there'
}

/** What a dream found, to look through. The reading position moves only when you accept it. */
export interface Dream {
  key: string
  taskKey: string
  direction: string
  fold?: true
  found: Finding[]
  /** Findings the check refused or didn't judge. */
  refused: Finding[]
  /** Proposals set aside before the check. */
  dropped: Dropped[]
  /**
   * Every call and how it went. After an error or an unusable reply its `status` is `'failed'` or `'invalid-response'` with the reason
   * in `issue`, and what was read for it stays unread. Empty if there was nothing to ask.
   */
  calls: DreamCall[]
  /** IDs that count as read once you accept. */
  read: number[]
  /** Dream entries that hold no longer and whose originals were read once more. */
  anew: number[]
  /** Revisions of what was shown. Findings that rest on an entry changed since then are skipped on acceptance. */
  seen: Record<number, number>
  /** Number of entries that are still unread. */
  unread: number
  /** What the next dream has to know of this one. Hand it back unchanged. */
  left: Pick<DreamRecord, 'newest' | 'oldestNext' | 'deferred'>
}

/** Result of accepting one dream. */
export interface Accepted {
  /** Pass it to `undo` with the task key. */
  id: number
  /** IDs of the entries that were written, for `judge`. */
  entries: number[]
  /** Findings that were skipped: an entry changed meanwhile, a link is there already, or folding would delete what is authoritative. */
  left: Finding[]
}

/** What the memory keeps of an accepted dream: numbers alone, so that nothing of what was forgotten stays here. */
interface DreamRecord {
  id: number
  key?: string
  direction: string
  read: number[]
  wrote: number[]
  /** The originals of each entry it wrote. They are read again once that is gone because one of them was forgotten. */
  made?: Record<string, number[]>
  tied: [from: number, to: number, kind: string][]
  confirmed?: number[]
  corrected?: number[]
  /** It was taken back. Its number stays its own, or taking it back once more could hit another. */
  undone?: true
  /** Highest ID it knew. What has a higher one is new, and what isn't read of the others was left. */
  newest?: number
  /** With `end: 'both'`, whose turn it is. */
  oldestNext?: boolean
  /** What it left, for a recipe that reads everything each time. */
  deferred?: number[]
}

/** Where a dream entry comes from, and what became of it. */
export interface DreamMark {
  /** The dream, for `undo`. */
  id: number
  direction: string
  form?: 'rule' | 'topic' | 'merge'
  /** Something in it isn't stated by its sources. Say so wherever you show it. */
  hunch?: true
  /** It was a hunch, and something later confirmed it. */
  confirmed?: true
  general?: true
  reason?: string
}

/** A dream entry that holds no longer, with the originals it was made of. */
interface Loose { id: number; originals: number[] }

const known: Names<DreamingOptions> = {
  ask: true, checkedBy: true, check: true, preset: true, recipe: true, instructions: true, windowSize: true, entries: true, maxTokens: true, maxPromptBytes: true, characters: true, maxCalls: true, end: true,
  taskKey: true, scope: true, direction: true, wants: true, where: true, fold: true,
}
const kind = 'dream', notes = 'dreaming/'
/** Why a hunch ended, where nobody gave a reason. */
const spokenAgainst = 'something said later speaks against it'

/** Read what a dream noted of an entry. Returns `undefined` for an entry that no dream wrote. */
export function dreamOf({ metadata = {} }: Pick<MemoryItem, 'metadata'>): DreamMark | undefined {
  const { 'dream.id': id, 'dream.direction': direction = '', 'dream.form': form, 'dream.reason': reason } = metadata, has = (name: string) => (metadata[`dream.${name}`] === undefined ? {} : { [name]: true })
  return id === undefined ? undefined : { id: Number(id), direction, ...(form ? { form: form as DreamMark['form'] } : {}), ...has('hunch'), ...has('confirmed'), ...has('general'), ...(reason ? { reason } : {}) }
}

function resolved({ entries, characters, end, check, recipe, fold, wants, ...options }: Partial<DreamSettings> & Pick<DreamingOptions, 'fold' | 'wants'>): PlanOptions {
  const { windowSize, maxPromptBytes, preset, maxTokens, maxCalls, instructions } = options
  if (entries !== undefined && windowSize !== undefined) throw new ArgumentError('entries is another name for windowSize. Give one of them.')
  if (characters !== undefined && maxPromptBytes !== undefined) throw new ArgumentError('characters takes the place of maxPromptBytes. Give one of them.')
  if (characters !== undefined && !(characters > 0)) throw new ArgumentError('characters has to be above 0.')
  if (end !== undefined && !['oldest', 'newest', 'both'].includes(end)) throw new ArgumentError(`end is 'oldest', 'newest' or 'both', and not '${String(end)}'`)
  const chosen = recipe ?? (preset !== undefined && Object.hasOwn(dreamPresets, preset) ? dreamPresets[preset].recipe : dreamRecipes.incremental)
  const whole = planOptions({ preset, windowSize: windowSize ?? entries, maxTokens, maxPromptBytes, maxCalls, instructions, check: check === 'strict' ? 'hard' : check, recipe: end === undefined ? chosen : { ...chosen, bothEnds: end === 'both' }, deleteOriginals: fold === true })
  if (end === 'newest' && !whole.recipe.nearestOnly) throw new ArgumentError('end: \'newest\' needs a recipe with nearestOnly.')
  return { ...whole, ...(characters !== undefined && { room: { sizeOf: (text) => text.length, beside: () => characters } }), ...(wants !== undefined && { wants }), ...(end === 'newest' && { newestFirst: true }) }
}

export type Dreaming = ReturnType<typeof dreaming>

/** Make a dream runner for this memory. Nothing dreams by itself: your application calls `dream` or `night`, each with settings of its own if need be. */
export function dreaming(memory: Memory, settings: DreamSettings) {
  /** What the dreams of a direction have read and written until now. */
  async function bookOf(taskKey: string, direction: string) {
    const records = (await memory.notes<DreamRecord>(taskKey, notes)).map((n) => n.value).filter((r) => r.direction === direction), read = new Set(records.flatMap((r) => r.read))
    // chosen from the list and not by `where`, which would leave out what each was made of as well
    const all = (await memory.entries({ taskKey, kind })).filter((e) => e.derived === true && e.metadata?.['dream.direction'] === direction), dreamt = new Map(all.map((e) => [e.id, e]))
    const originalsOf = (e: MemoryItem) => e.from!.filter((id) => !dreamt.has(id)), standing = all.filter((e) => !e.validity?.end && e.from), changed = standing.filter((e) => e.changed)
    // one that lost an earlier dream alone is made anew from what that and it were made of. What lost an original is gone, and the others are read again
    const isRetired = (e: MemoryItem) => e.changed!.length > 0 && e.changed!.every((id) => dreamt.has(id)) && originalsOf(e).every((id) => read.has(id))
    const retired = changed.filter(isRetired), loose: Loose[] = [
      ...changed.filter((e) => !retired.includes(e)).map((e) => ({ id: e.id, originals: originalsOf(e) })),
      ...records.flatMap((r) => Object.entries(r.made ?? {})).filter(([id]) => !dreamt.has(Number(id))).map(([id, originals]) => ({ id: Number(id), originals })),
    ]
    for (const { originals } of loose) for (const id of originals) read.delete(id)
    return { records: records.filter((r) => !r.undone), read, all, dreamt, originalsOf, loose, retired, outputs: standing.filter((e) => !e.changed) }
  }

  /** Those that lost an earlier dream, with all that is known of it by now. */
  async function rebuildsOf({ retired, dreamt, originalsOf }: Awaited<ReturnType<typeof bookOf>>): Promise<(DreamRebuild & { id: number })[]> {
    if (retired.length === 0) return []
    const against = Map.groupBy(await memory.ties([...new Set(retired.flatMap((e) => e.changed!))], ['disputes']), ({ to }) => to)
    return retired.map((e) => {
      const after = e.changed!.flatMap((id) => { const next = dreamt.get(dreamt.get(id)!.validity?.supersededBy ?? NaN); return [...(next?.from ? originalsOf(next) : []), ...(against.get(id) ?? []).map(({ from }) => from)] })
      return { id: e.id, key: keyOf({ text: e.content! }), sources: [...new Set([...originalsOf(e), ...after])].map(sourceKey) }
    })
  }

  /** The memory as the planner reads it. */
  async function groundOf({ taskKey, scope, where }: DreamingOptions, book: Awaited<ReturnType<typeof bookOf>>) {
    const { records, read, outputs, all, dreamt, originalsOf } = book, last = records.at(-1)
    const items = await memory.entries({ taskKey, scope, validity: 'current', where: (e) => !e.derived && (where ? where(e) : !e.apart) }), isMixed = new Set(items.map((e) => e.scope)).size > 1
    const sources = items.map((e): DreamSource => {
      const said = Object.fromEntries(Object.entries({ by: e.by, scope: isMixed ? e.scope : undefined, story: e.story, note: e.note, reason: e.earlier?.[0]?.reason }).filter(([, value]) => value !== undefined)) as Record<string, string>
      return { key: sourceKey(e.id), kind: e.kind ?? 'graph', text: e.content!, createdAt: whenOf(e), revision: e.revision, grade: e.grade, ...(Object.keys(said).length > 0 && { said }) }
    })
    const byId = new Map(sources.map((source, i) => [items[i]!.id, source])), revisions = new Map(sources.map(({ key, revision }) => [key, String(revision)])), idOf = new Map<string, number>([...sources.map(({ key }, i) => [key, items[i]!.id] as const), ...outputs.map((e) => [keyOf({ text: e.content! }), e.id] as const)])
    const newest = Math.max(0, ...records.map((r) => r.newest ?? Math.max(0, ...r.read))), left = new Set(last?.deferred), isUnread = (id: number) => !read.has(id) || left.has(id)
    const isGuess = ({ metadata = {} }: MemoryItem) => metadata['dream.hunch'] !== undefined || metadata['dream.confirmed'] !== undefined, rebuilds = await rebuildsOf(book)
    const changeOf = (e: MemoryItem): DreamChange => {
      const { form = 'topic', reason = '', general = false } = dreamOf(e)!
      return {
        // an original that isn't read here still counts as one: without it, this dream doesn't come back
        kind: form, text: e.content!, reason, evidence: originalsOf(e).map((id) => { const source = byId.get(id); return { key: sourceKey(id), quote: source?.text || sourceKey(id), ...(source && { createdAt: source.createdAt, revision: source.revision! }) } }),
        parents: e.from!.filter((id) => dreamt.has(id)).map((id) => keyOf({ text: dreamt.get(id)!.content! })), parentDates: {}, originDate: e.written, ...(isGuess(e) && { intuitionAt: e.written }), promote: general, accepted: false,
      }
    }
    const ties = await memory.ties([...byId.keys()]), drawn = Map.groupBy(ties.filter((t) => t.derived), ({ from }) => sourceKey(from))
    const unread = [...byId.keys()].filter(isUnread), waiting = unread.filter((id) => id <= newest || read.has(id))
    const wrong = all.filter((e) => e.validity?.end && (e.validity.supersededBy === undefined || isGuess(e)))
    const ground: Ground = {
      sources, fingerprints: revisions, links: ties.filter((t) => !t.derived).map(({ from, to, kind }) => ({ from: sourceKey(from), to: sourceKey(to), kind })), unread: unread.map(sourceKey),
      corrected: wrong.flatMap((e) => [e.content!, displayText({ text: e.content!, intuitionAt: e.written })]),
      // what a dream tied is told of, and brings nothing nearer: only what was said does
      related: ({ key }) => (drawn.get(key) ?? []).map(({ to }) => sourceKey(to)),
      async matching(query, limit) {
        const { items } = await memory.recall({ taskKey, scope, query, lens: 'lookup', derived: 'nothing', channels: ['words'], limit, where: (e) => byId.has(e.id) })
        return items.filter((item) => item.relevance > 0).map((item) => sourceKey(item.id))
      },
      ...(last && {
        active: {
          id: String(last.id), proposedAt: new Date(), inputs: Object.fromEntries([...byId].filter(([id]) => id <= newest || read.has(id)).map(([id, { key }]) => [key, String(id)])), changes: outputs.map(changeOf), calls: [], skippedSources: waiting.length,
          deferred: (last.deferred ? [...new Set([...last.deferred.filter((id) => byId.has(id)), ...waiting])] : waiting).map(sourceKey), oldestNext: last.oldestNext ?? records.length % 2 === 1, deleteOriginals: false, retained: [], rebuilds,
        },
      }),
    }
    return { ground, idOf, byId, unread, revisionOf: new Map([...items, ...outputs].map((e) => [e.id, e.revision])), rebuilt: new Map(rebuilds.map(({ key, id }) => [key, id])), newest: Math.max(newest, ...byId.keys()) }
  }

  /** Prepare one dream for review, of as many calls as it may make. It writes nothing. */
  async function dream(options: DreamingOptions, cancel?: Cancel): Promise<Dream> {
    const given = { ...settings, ...options }
    if (Object.hasOwn(given, 'wording')) throw new ArgumentError('wording was an option in version 0.1 to 0.3. The instructions are those that were measured. Say in `wants` what this dream is for, or choose an earlier version with `instructions`')
    onlyKnown('dreaming', given, known)
    const { taskKey, direction = 'default', ask, checkedBy } = given, whole = resolved(given)
    if (!direction.trim()) throw new ArgumentError('direction is blank')
    const book = await bookOf(taskKey, direction), { ground, idOf, byId, unread, revisionOf, rebuilt, newest } = await groundOf(given, book)
    const { generation, rejected, shown } = await plan(ground, { ask: lenient(ask), ...(checkedBy && { checkedBy: lenient(checkedBy) }) }, whole, { ...(cancel && { cancel }) })

    const findingOf = ({ kind: form, text, reason, evidence, parents, revises, promote, intuitionAt, rebuilds, feedback }: DreamChange): Finding => {
      const from = evidence.map((e) => idOf.get(e.key)!), builtOn = parents.filter((key) => key !== revises).map((key) => idOf.get(key)!)
      if (feedback) return { what: 'verdict', of: idOf.get(parents[0]!)!, outcome: feedback === 'confirmed' ? 'confirmed' : 'corrected', from: from.slice(-1) }
      if (form === 'link') return { what: 'link', text, from }
      return {
        what: 'entry', form: form as 'topic', text, from, ...(builtOn.length > 0 && { builtOn }), ...(reason && { reason }), ...(promote && { general: true }), ...(intuitionAt && { hunch: true }),
        ...(revises !== undefined && { revises: idOf.get(revises)! }), ...(rebuilds !== undefined && { rebuilds: rebuilt.get(rebuilds)! }),
      }
    }
    // the same words said twice are two things that were said, and stay so
    const found = generation.changes.filter((change) => change.callIndex !== undefined).map(findingOf)
    const waits = new Set(generation.deferred), read = [...byId].filter(([id, { key }]) => !waits.has(key) && (!whole.recipe.increment || unread.includes(id))).map(([id]) => id), isRead = new Set(read)
    return {
      key: randomUUID(), taskKey, direction, ...(whole.deleteOriginals ? { fold: true as const } : {}), found, refused: rejected.filter(({ why }) => why === 'check').map(({ change }) => findingOf(change!)),
      dropped: rejected.flatMap(({ proposal, why }) => (why === 'check' ? [] : [{ proposal, why }])), calls: [...generation.calls], read, anew: book.loose.filter(({ originals }) => originals.some((id) => isRead.has(id))).map(({ id }) => id),
      seen: Object.fromEntries([...new Set([...shown].map((key) => idOf.get(key)!).concat(read))].map((id) => [id, revisionOf.get(id)!])), unread: unread.filter((id) => !isRead.has(id)).length,
      left: { newest, oldestNext: generation.oldestNext, ...(!whole.recipe.increment && { deferred: generation.deferred.map((key) => idOf.get(key)!) }) },
    }
  }

  /**
   * Write the findings that are left in `found`, and note what was read, even if there are none. A dream can be sent elsewhere as
   * JSON before, and is accepted once only.
   */
  async function accept({ key, taskKey, direction, fold: isFold, found, read, anew, seen, left: next = {} }: Dream): Promise<Accepted> {
    const fold = isFold === true, { loose } = await bookOf(taskKey, direction)
    return memory.change((change) => {
      const records = change.notes<DreamRecord>(taskKey, notes).map((n) => n.value), id = Math.max(0, ...records.map((r) => r.id)) + 1
      if (records.some((r) => r.key === key)) throw new Error('this dream was accepted before')
      const isAsRead = (entry: number) => seen[entry] !== undefined && change.entry(entry)?.revision === seen[entry]
      const cited = (f: Finding) => [...f.from, ...(f.what === 'entry' ? [...f.builtOn ?? [], ...(f.revises === undefined ? [] : [f.revises])] : f.what === 'verdict' ? [f.of] : [])]
      const changed = found.filter((f) => !cited(f).every(isAsRead)), again = new Set(changed.flatMap((f) => f.from))
      // folded, all goes that it was made of, whatever led to that, and all that was made of it
      const isLasting = (f: Finding) => fold && [...f.from, ...restingOn(change, f.from)].some((entry) => change.entry(entry)?.grade === 'authoritative')
      const sound = found.filter((f) => !changed.includes(f) && !isLasting(f)), left = found.filter((f) => !sound.includes(f)), now = read.filter((entry) => isAsRead(entry) && !again.has(entry))
      // what was made of these before and holds no longer is made anew by now, or there is nothing left to make it of
      const isOver = (entry: number) => change.entry(entry)?.validity?.end !== undefined || !change.entry(entry)
      clearAway(change, taskKey, direction, loose.filter((l) => l.originals.every((o) => isOver(o) || now.includes(o) || (anew.includes(l.id) && !read.includes(o)))))

      const record: DreamRecord = { id, key, direction, read: now, wrote: [], made: {}, tied: [], confirmed: [], corrected: [], ...next }
      for (const f of sound) {
        if (f.what === 'entry') {
          const wrote = write(change, f, { taskKey, id, key, direction, fold })
          record.wrote.push(wrote)
          if (!fold) record.made![wrote] = f.from
          if (f.rebuilds !== undefined) clearAway(change, taskKey, direction, [{ id: f.rebuilds, originals: [] }])
        } else if (f.what === 'link') {
          if (!tieUp(change, record, f.from as [number, number], f.kind ?? 'reminds-of', f.text)) left.push(f)
        } else if (f.outcome === 'confirmed') {
          if (bearOut(change, taskKey, f.of)) record.confirmed!.push(f.of)
        } else if (change.end(f.of, { taskKey, reason: f.reason ?? spokenAgainst })) {
          record.corrected!.push(f.of)
          // which one it was stands as a tie: a number among the words would be told to who may not see that one, and mean another in another memory
          for (const original of f.from) tieUp(change, record, [original, f.of], 'disputes')
        }
      }
      if (fold) {
        const folded = sound.flatMap((f) => (f.what === 'entry' ? f.from : []))
        readAgain(change, taskKey, restingOn(change, folded))
        change.forget(taskKey, folded)
      }
      change.note(taskKey, `${notes}${id}`, record)
      return { id, entries: record.wrote, left }
    })
  }

  function write(change: Changes, f: Finding & { what: 'entry' }, { taskKey, id, key, direction, fold }: { taskKey: string; id: number; key: string; direction: string; fold: boolean }): number {
    const metadata = {
      'dream.id': String(id), 'dream.direction': direction, 'dream.form': f.form, ...(f.hunch ? { 'dream.hunch': 'true' } : {}), ...(f.general ? { 'dream.general': 'true' } : {}), ...(f.reason ? { 'dream.reason': f.reason } : {}),
      // what each dream writes is its own, though another should come to the same words
    }, { scope } = change.entry(f.from[0]!)!, own = { taskKey, scope, kind, content: f.text, occurrence: `dream/${key}` }
    // what stands in the place of deleted entries is all there is of them, and says which they were
    if (fold) return change.remember({ ...own, from: f.from, metadata: { ...metadata, 'dream.folded': JSON.stringify(f.from) } })
    return change.remember({ ...own, derived: true, from: [...f.from, ...f.builtOn ?? []], ...(f.revises === undefined ? {} : { supersedes: [f.revises], reason: f.hunch ? undefined : f.reason }), metadata })
  }

  /** Ties two entries, and notes it for whoever takes the dream back. Where somebody has tied them so already, that stays theirs. */
  function tieUp(change: Changes, record: DreamRecord, [from, to]: [number, number], kind: string, note?: string): boolean {
    if (change.ties([from], [kind]).some((t) => t.to === to || t.from === to)) return false
    const symmetric = kind === 'reminds-of'
    change.link(from, to, { kind, symmetric, note, derived: true })
    record.tied.push([from, to, kind], ...(symmetric ? [[to, from, kind] as [number, number, string]] : []))
    return true
  }

  /** Marks a hunch as confirmed. Returns false if it was already. */
  function bearOut(change: Changes, taskKey: string, entry: number): boolean {
    const { 'dream.hunch': hunch, ...metadata } = change.entry(entry)!.metadata!, isNew = metadata['dream.confirmed'] === undefined || hunch !== undefined
    if (isNew) change.amend(entry, { taskKey, metadata: { ...metadata, 'dream.confirmed': 'true' } })
    return isNew
  }

  /** What was made of these entries, and of that in turn. */
  function restingOn(change: Changes, entries: number[]): number[] {
    const known = new Set(entries), resting: number[] = []
    for (let some = entries; some.length > 0; resting.push(...some)) some = change.derivedFrom(some).filter((id) => !known.has(id) && known.add(id))
    return resting
  }

  /** Takes away what dreams wrote and holds no longer, with what they knew of it. What it was made of counts as unread, but for what is read by now. */
  function clearAway(change: Changes, taskKey: string, direction: string, loose: Loose[]): void {
    if (loose.length === 0) return
    const gone = new Set(loose.map((l) => String(l.id))), originals = new Set(loose.flatMap((l) => l.originals))
    for (const { name, value } of change.notes<DreamRecord>(taskKey, notes).filter((n) => n.value.direction === direction)) {
      const read = value.read.filter((id) => !originals.has(id)), made = Object.fromEntries(Object.entries(value.made ?? {}).filter(([id]) => !gone.has(id)))
      if (read.length < value.read.length || Object.keys(made).length < Object.keys(value.made ?? {}).length) change.note(taskKey, name, { ...value, read, made })
    }
    change.forget(taskKey, loose.map((l) => l.id).filter((id) => { const entry = change.entry(id); return entry?.derived && entry.metadata?.['dream.direction'] === direction }))
  }

  /** Has the dreams that made these entries not have read what they were made of, for they go or hold no longer. What another direction has read it has read. */
  function readAgain(change: Changes, taskKey: string, made: number[]): void {
    const directionOf = new Map(made.map((id) => [id, change.entry(id)?.metadata?.['dream.direction']])), sources = Map.groupBy(change.ties(made, ['comes-from']).filter((t) => directionOf.has(t.from)), (t) => directionOf.get(t.from))
    for (const { name, value } of change.notes<DreamRecord>(taskKey, notes)) {
      const originals = new Set(sources.get(value.direction)?.map((t) => t.to))
      if (value.read.some((id) => originals.has(id))) change.note(taskKey, name, { ...value, read: value.read.filter((id) => !originals.has(id)) })
    }
  }

  return {
    dream,
    accept,

    /**
     * Dream and accept at once, up to 8 times by default, until nothing is unread. Yields each accepted dream with what it found. Ends
     * after one that came to nothing, so look at its `dream.calls` for what was wrong.
     */
    async* night({ parts = 8, ...options }: DreamingOptions & { parts?: number }): AsyncGenerator<Accepted & { dream: Dream }, void> {
      for (let i = 0; i < parts; i++) {
        const next = await dream(options)
        if (next.calls.length === 0) return
        yield { ...await accept(next), dream: next }
        if (next.unread === 0 || (next.read.length === 0 && next.found.length === 0)) return
      }
    },

    /** Take back an accepted dream with all that was made of what it wrote. Returns false for an unknown ID or one taken back before. What was folded away stays gone. */
    async undo(id: number, { taskKey }: { taskKey: string }): Promise<boolean> {
      return memory.change((change) => {
        const record = change.notes<DreamRecord>(taskKey, notes).map((n) => n.value).find((r) => r.id === id)
        if (!record || record.undone) return false
        change.note(taskKey, `${notes}${id}`, { id, direction: record.direction, read: [], wrote: [], tied: [], undone: true } satisfies DreamRecord)
        const wrote = record.wrote.filter((wrote) => { const entry = change.entry(wrote); return entry?.derived && entry.metadata?.['dream.id'] === String(id) })
        readAgain(change, taskKey, restingOn(change, wrote))
        if (wrote.length > 0) change.forget(taskKey, wrote)
        // what somebody has said themselves since is theirs
        for (const [from, to, tie] of record.tied) if (change.ties([from], [tie]).some((t) => t.from === from && t.to === to && t.derived)) change.unlink(from, to, { kind: tie })
        for (const entry of record.corrected ?? []) if (change.entry(entry)) change.reopen(entry, { taskKey })
        for (const entry of (record.confirmed ?? []).filter((e) => change.entry(e))) {
          const { 'dream.confirmed': _, ...metadata } = change.entry(entry)!.metadata!
          change.amend(entry, { taskKey, metadata: { ...metadata, 'dream.hunch': 'true' } })
        }
        return true
      })
    },

    /** Say of a dream entry that it holds, or that it is wrong. A wrong one stays in the history, doesn't come back in the same words, and what it was made of is read again. */
    async judge(entry: number, { taskKey, outcome, reason = 'it was wrong' }: { taskKey: string; outcome: 'wrong' | 'confirmed'; reason?: string }): Promise<void> {
      await memory.change((change) => {
        if (!change.entry(entry)?.metadata?.['dream.id']) throw new RangeError(`entry ${entry} was written by no dream`)
        if (outcome === 'confirmed') return void bearOut(change, taskKey, entry)
        change.end(entry, { taskKey, reason })
        readAgain(change, taskKey, [entry, ...restingOn(change, [entry])])
      })
    },

    /** The hunches by what became of them. */
    async hunches(taskKey: string): Promise<Record<'confirmed' | 'corrected' | 'open', MemoryItem[]>> {
      const all = (await memory.entries({ taskKey, kind })).filter((e) => e.metadata?.['dream.hunch'] || e.metadata?.['dream.confirmed']), isOver = (e: MemoryItem) => e.validity?.endedReason !== undefined && e.validity.supersededBy === undefined
      return { confirmed: all.filter((e) => !isOver(e) && e.metadata!['dream.confirmed']), corrected: all.filter(isOver), open: all.filter((e) => !e.validity?.end && e.metadata!['dream.hunch']) }
    },
  }
}

const sourceKey = (id: number): string => `graph/${id}`

/** Where the object that begins here ends, by its braces outside of any text, or -1. */
function endOf(reply: string, start: number): number {
  let depth = 0, isQuoted = false
  for (let i = start; i < reply.length; i++) {
    const c = reply[i]
    if (isQuoted) { if (c === '\\') i++; else if (c === '"') isQuoted = false }
    else if (c === '"') isQuoted = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  return -1
}

/** A model that no schema holds to its form often puts the JSON into a block of code or among other words. Out of these it is taken here, and the planner reads it as strictly as any. */
const lenient = (ask: Ask): Ask => async (prompt, cancel) => {
  const reply = await ask(prompt, cancel)
  if (typeof reply !== 'string') return reply
  for (let start = reply.indexOf('{'); start >= 0; start = reply.indexOf('{', start + 1)) {
    const end = endOf(reply, start), text = end < 0 ? '' : reply.slice(start, end)
    if (/^\{\s*"(?:changes|checks|reviews)"/.test(text)) return text
  }
  return reply
}
