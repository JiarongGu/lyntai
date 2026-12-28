// Several companions hear the same words, and each makes its own of them. What was said is kept once, in a task of its own, and what a
// companion makes of it in the companion's task. A correction of the words changes nobody's mind: it says whose is worth another look.

import type { MemoryEngine } from './core/engine.ts'
import { ArgumentError, UnsupportedError } from './core/errors.ts'
import { membersAsWritten } from './core/keys.ts'
import type { Cancel } from './core/models.ts'
import { endOf, isSameRef, limits, refKey, type DeclaredLink, type MemoryItem, type MemoryRef, type MemoryWrite, type Metadata, type ViewItem } from './core/records.ts'
import { isBlank, trim } from './core/text/search-terms.ts'

/** Something that was said, exactly as it was said. */
export interface Saying {
  /** The entry that holds it. */
  entry: MemoryItem
  /** The words, never shortened. */
  text: string
  /** Who said it. */
  by?: string
  /** Which telling it was, such as the ID of the message. */
  source?: string
  /** Whether it still holds. False once it was corrected or withdrawn. */
  stands: boolean
  /** Why it no longer holds, as whoever corrected it put it. */
  endedBecause?: string
}

/** What an understanding rests on: a saying as the companion read it, and what the companion took from it. */
export interface Resting {
  on: Saying
  effect?: string
}

/** One of the sayings that an understanding was made of, and what it did to it. */
export interface Influence {
  /** The words it rests on. They can be gone. */
  reference: MemoryRef
  /** Those words, then every correction since. Empty if they were erased. */
  words: Saying[]
  /** What the companion took from them. */
  effect?: string
  /** Whether they were corrected, withdrawn or erased since the companion last thought it over. */
  changed: boolean
}

/** One time that a companion looked at an understanding again and kept it. */
export interface Kept {
  source: string
  why: string
  /** What the words said then, one for each influence that isn't erased. */
  words: Saying[]
  /** What the companion had lived through that made it decide so. */
  because: MemoryItem[]
}

/** What one companion made of something that was said, with the way back to it. */
export interface Understanding {
  /** The entry that holds it. */
  entry: MemoryItem
  text: string
  /** Which time of thinking it came from. */
  source: string
  /** In the order the companion named them. */
  influences: Influence[]
  /** Why the companion made this of the words and not something else. */
  why?: string
  /** What the companion had lived through that made it read them so. */
  because: MemoryItem[]
  /** Each time it was looked at again and kept, oldest first. */
  kept: Kept[]
  /** What the companion thought earlier, latest first, each with its own words and reasons. */
  before: Understanding[]
  /** Whether the companion still thinks so. */
  stands: boolean
  /** Why it was given up. */
  givenUpBecause?: string
}

/** Later than anything is confirmed, so that every understanding is read. */
const ever = new Date(Date.UTC(9000, 0))

const valueIn = ({ metadata }: MemoryItem, key: string): string | undefined => (metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined)
const needed = (call: string, texts: Record<string, string | undefined>): void => {
  for (const [name, text] of Object.entries(texts)) if (isBlank(text)) throw new ArgumentError(`${call}: ${name} is blank`)
}

// ——— what an entry keeps of how it came to be ———

/**
 * A saying that an understanding rests on, and what had become of it when the companion last thought it over. It names the correction
 * and no time, for a correction may be dated back to when the words were said.
 */
interface Citation {
  words: MemoryRef
  considered: string
}
const withdrawn = '-withdrawn', erased = 'erased'

/** In the `recheck`, one line for each. The engine comes last, for its name may have a space in it. */
const citedIn = (recheck = ''): Citation[] => recheck.split('\n').flatMap((line) => {
  const [, id, considered, engine] = /^rests-on ([^ ]*) ([^ ]*) (.*)$/s.exec(line) ?? []
  return id === undefined || considered === undefined || engine === undefined ? [] : [{ words: { engine, id }, considered }]
})
const recheckOf = (cited: readonly Citation[]): string => cited.map(({ words: { id, engine }, considered }) => `rests-on ${id} ${considered} ${engine}`).join('\n')

const stateOf = (words: readonly Saying[]): string => { const last = words.at(-1); return last ? `${last.entry.reference.id}${last.stands ? '' : withdrawn}` : erased }
/** The ID of the saying that a state names. */
const idIn = (state: string): string => (state.endsWith(withdrawn) ? state.slice(0, -withdrawn.length) : state)

/**
 * How an understanding came to be and why it was kept, under one key of its metadata, so that it is written in the same change.
 * Entries are named by their IDs, for all are of the companion's own engine.
 */
interface Account {
  source: string
  why?: string
  /** What it took from each saying, by the ID of that. */
  effects?: ReadonlyMap<string, string>
  because?: readonly string[]
  /** The understanding it replaced. */
  before?: string
  /** Every source on the way here, so that one is found without opening what came before. */
  line?: readonly string[]
  kept?: readonly KeptNote[]
}
interface KeptNote {
  source: string
  why: string
  /** What had become of each saying, in the order of the citations. */
  seen: readonly string[]
  because?: readonly string[]
}
const accountKey = 'understanding'

function accountOf(entry: MemoryItem): Account {
  const json = valueIn(entry, accountKey), read = json === undefined ? null : JSON.parse(json) as { [Name in keyof Omit<Account, 'kept'>]: Account[Name] | null } & { kept?: { [Name in keyof KeptNote]: KeptNote[Name] | null }[] | null } | null
  if (!json || !read) return { source: entry.occurrence ?? '' }
  // an object puts keys that are numbers in their order, and they are to be written again as they were
  const effects = read.effects && membersAsWritten(membersAsWritten(json).find(([name]) => name === 'effects')![1]).map(([id, effect]): [string, string] => [id, JSON.parse(effect) as string])
  return {
    source: read.source ?? '', why: read.why ?? undefined, effects: effects ? new Map(effects) : undefined, because: read.because ?? undefined, before: read.before ?? undefined, line: read.line ?? undefined,
    kept: read.kept?.map(({ source, why, seen, because }) => ({ source: source ?? '', why: why ?? '', seen: seen ?? [], because: because ?? undefined })),
  }
}

const sourcesOf = ({ line = [], source, kept = [] }: Account): string[] => [...line, source, ...kept.map((note) => note.source)]
/** Entries of its own that a companion gave as reasons. */
const behind = ({ because = [], kept = [] }: Account): string[] => [...because, ...kept.flatMap((note) => note.because ?? [])]

/** The metadata of an entry with its account, in the very text that the .NET library writes. */
function withAccount(metadata: Metadata | undefined, account: Account): Metadata {
  const { source, why, effects, because, before, line, kept } = account
  const list = (texts: readonly string[] | undefined) => texts && `[${texts.map(jsonText).join(',')}]`, text = (value: string | undefined) => (value === undefined ? undefined : jsonText(value))
  const notes = kept?.map((note) => jsonObject([['source', text(note.source)], ['why', text(note.why)], ['seen', list(note.seen)], ['because', list(note.because)]]))
  return {
    ...metadata,
    [accountKey]: jsonObject([
      ['source', text(source)], ['why', text(why)], ['effects', effects && jsonObject([...effects].map(([id, effect]) => [id, text(effect)]))], ['because', list(because)], ['before', text(before)], ['line', list(line)], ['kept', notes && `[${notes.join(',')}]`],
      // never read, for it follows from the others
      ['sources', list(sourcesOf(account))],
    ]),
  }
}

const jsonObject = (members: readonly (readonly [name: string, value: string | undefined])[]): string => `{${members.flatMap(([name, value]) => (value === undefined ? [] : [`${jsonText(name)}:${value}`])).join(',')}}`
const named: Readonly<Record<string, string>> = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r' }
/** Words stay readable in the file, whatever their language, but for characters that can't be seen or are past U+FFFF. */
const jsonText = (text: string): string =>
  `"${text.toWellFormed().replace(/["\\]|(?! )[\p{Cc}\p{Co}\p{Cn}\p{Z}\u{10000}-\u{10ffff}]/gu, (char) => named[char] ?? char.split('').map((unit) => `\\u${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`).join(''))}"`

// ——— what was said ———

type Able = MemoryEngine & Required<Pick<MemoryEngine, 'end' | 'due' | 'find' | 'viewOf' | 'supersede'>>
const isAble = (engine: MemoryEngine): engine is Able =>
  engine.end !== undefined && engine.confirm !== undefined && engine.due !== undefined && engine.holdsSupersession === true && engine.holdsOccurrences === true && engine.holdsView === true

function sayingOf({ item: entry, standing }: ViewItem): Saying {
  const by = valueIn(entry, 'by'), source = valueIn(entry, 'source') ?? entry.occurrence, endedBecause = entry.validity?.endedReason
  return { entry, text: entry.content ?? entry.headline, ...(by !== undefined && { by }), ...(source !== undefined && { source }), stands: standing === 'current', ...(endedBecause !== undefined && { endedBecause }) }
}

/**
 * Keep what was said once for every companion to read, in the task `task`, which no companion or project uses. Your application
 * writes here, also what a companion says aloud. Every write names its telling by an ID of yours, and the same telling again writes
 * nothing, so you can tell all your events again at every start.
 *
 * Needs a graph engine, or a composite with one. Throws `UnsupportedError` for any other. Don't prune the task: a saying that is gone
 * reads as erased, and brings up all that rests on it.
 */
export function sharedWords(engine: MemoryEngine, task = 'said') {
  needed('sharedWords', { task })
  if (!isAble(engine)) throw new UnsupportedError(`Memory engine '${engine.name}' cannot correct what was said and keep it; use a graph engine.`)
  const view = engine.viewOf(task), scope = 'said'

  function writeOf(call: string, words: string, { by, source }: { by: string; source: string }): MemoryWrite {
    needed(call, { words, by, source })
    // who said it is part of which saying it is, for two people may say one sentence in one session
    const occurrence = `${by.length}:${by}:${source}`, over = occurrence.length - limits.occurrenceChars
    if (over > 0) throw new ArgumentError(`Who said it and which telling it was are ${by.length + source.length} characters together, and ${by.length + source.length - over} is the most. Nothing was written.`)
    return { taskKey: task, scope, content: words, metadata: { by, source }, occurrence }
  }

  /** One saying, whether or not it still holds. `undefined` if it isn't among these words. */
  async function read(words: MemoryRef, cancel?: Cancel): Promise<Saying | undefined> {
    const { items: [held] } = await view.expand(words, { hops: 0 }, cancel)
    return held && sayingOf(held)
  }

  const shared = {
    /** The task the words are kept in. */
    taskKey: task,

    /**
     * Keep something as it was said, by whom, and in which telling, such as the ID of the message. The same words by somebody else or
     * in another telling are another saying. All three again are the same one, which comes back as it is now, corrected or not.
     */
    async keep(words: string, how: { by: string; source: string }, cancel?: Cancel): Promise<Saying> {
      const write = writeOf('keep', words, how), held = await engine.find(task, scope, words, write.occurrence, cancel)
      const kept = await read(held?.reference ?? (await engine.remember(write, cancel)).reference, cancel)
      if (!kept) throw new Error('The words were not kept.')
      return kept
    },

    /**
     * Put what was meant in the place of what was said, with the reason. The first words stay readable, and no companion's
     * understanding is touched. Returns the correction, also if this telling made it before. `undefined` if the words were corrected
     * otherwise or withdrawn since you read them.
     */
    async correct(old: Saying, words: string, { why, ...how }: { why: string; by: string; source: string }, cancel?: Cancel): Promise<Saying | undefined> {
      const successor = writeOf('correct', words, how), { reference: entry, revision } = old.entry, now = await read(entry, cancel)
      if (!now) return undefined
      if (!now.stands) {
        const by = now.entry.validity?.supersededBy, made = by && await read(by, cancel)
        return made && made.text === words && made.by === how.by && made.source === how.source ? made : undefined
      }
      if (now.entry.revision === undefined || now.entry.revision !== revision) return undefined
      const { successor: stored } = await engine.supersede({ successor, predecessors: [{ entry, expectedRevision: now.entry.revision }], reason: why }, cancel)
      return stored && read(stored, cancel)
    },

    /**
     * Take words back with nothing in their place. They stay readable, with the reason. Returns whether they are withdrawn for this
     * reason: false if they were corrected, or withdrawn for another, since you read them.
     */
    async withdraw(old: Saying, why: string, cancel?: Cancel): Promise<boolean> {
      needed('withdraw', { why })
      const { reference, revision } = old.entry, now = await read(reference, cancel)
      if (!now) return false
      if (!now.stands) return !now.entry.validity?.supersededBy && now.endedBecause === trim(why)
      return (await engine.end(task, reference, { reason: why, expectedRevision: revision }, cancel)).outcome === 'ended'
    },

    read,

    /** What was said about a topic, best match first, also what was corrected or withdrawn since. The memory learns nothing of it. */
    async recall(topic: string, limit = 5, cancel?: Cancel): Promise<Saying[]> {
      needed('recall', { topic })
      return (await view.recall({ query: topic, limit, detail: 'full', validity: 'history' }, cancel)).items.map(sayingOf)
    },

    /** The words, then every correction since. Empty if they were erased. */
    async since(words: MemoryRef, cancel?: Cancel): Promise<Saying[]> {
      const said: Saying[] = []
      for (let next: MemoryRef | undefined = words; next;) {
        const saying: Saying | undefined = await read(next, cancel)
        if (!saying) break
        said.push(saying)
        next = saying.stands ? undefined : saying.entry.validity?.supersededBy
      }
      return said
    },

    /** A companion with a memory of its own beside these words. Nobody else's memory is kept in its task, and no project's. */
    companionOf: (own: string) => companionOf(engine, shared, own),
  }
  return shared
}

export type SharedWords = ReturnType<typeof sharedWords>

// ——— what one makes of it ———

/** Sayings that were followed to what became of them, so that one reading goes through each once. */
type Followed = Map<string, Saying[]>

/** What a companion reads of the shared words. */
interface Heard {
  taskKey: string
  since(words: MemoryRef, cancel?: Cancel): Promise<Saying[]>
  recall(topic: string, limit?: number, cancel?: Cancel): Promise<Saying[]>
}

function companionOf(engine: Able, words: Heard, task: string) {
  needed('companionOf', { task })
  if (task === words.taskKey) throw new ArgumentError('A companion\'s memory is its own; the shared words are kept elsewhere.')
  const view = engine.viewOf(task), understood = 'understood', lived = 'lived'

  const checkAct = (call: string, text: string, source: string): void => {
    needed(call, { text, source })
    if (source.length > limits.occurrenceChars) throw new ArgumentError(`A source is at most ${limits.occurrenceChars} characters; got ${source.length}.`)
  }

  const read = async (entry: MemoryRef, cancel?: Cancel): Promise<MemoryItem | undefined> => (await view.expand(entry, { hops: 0 }, cancel)).items[0]?.item
  /** All that it thinks now. */
  const held = async (cancel?: Cancel): Promise<MemoryItem[]> => (await engine.due(task, ever, { scope: understood, limit: Infinity }, cancel)).filter((entry) => citedIn(entry.recheck).length > 0)
  /** The entry, if it is as it was read and still thought. */
  async function asRead({ entry, stands }: Understanding, cancel?: Cancel): Promise<MemoryItem | undefined> {
    const now = stands ? await read(entry.reference, cancel) : undefined
    return now?.revision !== undefined && now.revision === entry.revision ? now : undefined
  }

  async function since(saying: MemoryRef, followed: Followed, cancel?: Cancel): Promise<Saying[]> {
    const key = refKey(saying), known = followed.get(key) ?? await words.since(saying, cancel)
    followed.set(key, known)
    return known
  }

  // ——— telling ———

  async function tell(entry: MemoryItem, followed: Followed = new Map(), cancel?: Cancel): Promise<Understanding> {
    const line = [entry]
    for (let earlier: MemoryItem | undefined = entry; earlier;) {
      const { before } = accountOf(earlier)
      earlier = before === undefined ? undefined : await read({ engine: entry.reference.engine, id: before }, cancel)
      if (earlier) line.push(earlier)
    }
    let told: Understanding[] = []
    for (const one of line.toReversed()) told = [await tellOne(one, told, followed, cancel), ...told]
    return told[0]!
  }

  async function tellOne(entry: MemoryItem, before: Understanding[], followed: Followed, cancel?: Cancel): Promise<Understanding> {
    const { source, why, effects, because, kept = [] } = accountOf(entry), influences: Influence[] = [], notes: Kept[] = [], givenUpBecause = entry.validity?.endedReason
    for (const { words: reference, considered } of citedIn(entry.recheck)) {
      const said = await since(reference, followed, cancel), effect = effects?.get(reference.id)
      influences.push({ reference, words: said, ...(effect !== undefined && { effect }), changed: stateOf(said) !== considered })
    }
    for (const note of kept) {
      const seen = influences.slice(0, note.seen.length).flatMap(({ words: said }, i) => said.find(({ entry: { reference } }) => reference.id === idIn(note.seen[i]!)) ?? [])
      notes.push({ source: note.source, why: note.why, words: seen, because: await ownOf(note.because, entry, cancel) })
    }
    return {
      entry, text: entry.content ?? entry.headline, source, influences, ...(why !== undefined && { why }), because: await ownOf(because, entry, cancel), kept: notes, before,
      stands: !entry.validity || endOf(entry.validity) === undefined, ...(givenUpBecause !== undefined && { givenUpBecause }),
    }
  }

  /** Those of its own entries that are still there. */
  async function ownOf(ids: readonly string[] = [], of: MemoryItem, cancel?: Cancel): Promise<MemoryItem[]> {
    const own: MemoryItem[] = []
    for (const id of ids) {
      const entry = await read({ engine: of.reference.engine, id }, cancel)
      if (entry) own.push(entry)
    }
    return own
  }

  // ——— writing ———

  const idsOf = (because: readonly MemoryRef[] = []): string[] | undefined => (because.length === 0 ? undefined : [...new Set(because.map(({ id }) => id))])
  /** By these an ordinary recall walks from one to the other. What the companion tells of itself is read from its account. */
  const reasonsOf = (because: readonly MemoryRef[] = []): DeclaredLink[] => [...new Map(because.map((to) => [refKey(to), to])).values()].map((to) => ({ to, kind: 'because-of', symmetric: true }))

  function writeOf(text: string, of: Iterable<Resting | Influence>, account: Account, because: readonly MemoryRef[] | undefined, metadata: Metadata | undefined): MemoryWrite {
    // words that are named twice, or two that were corrected into one, are one influence
    const rests = new Map<string, { cited: Citation; effect?: string }>()
    for (const one of of) {
      const said = 'on' in one ? [one.on] : one.words, reference = said.at(-1)?.entry.reference ?? ('on' in one ? one.on.entry.reference : one.reference), key = refKey(reference), rest = rests.get(key)
      if (!rest) rests.set(key, { cited: { words: reference, considered: stateOf(said) }, effect: one.effect })
      else rest.effect ??= one.effect
    }
    if (rests.size === 0) throw new ArgumentError('An understanding rests on something that was said; anything else is an ordinary memory of the companion\'s.')
    const all = [...rests.values()], effects = all.flatMap(({ cited, effect }): [string, string][] => (effect === undefined ? [] : [[cited.words.id, effect]]))
    return {
      taskKey: task, scope: understood, content: text, occurrence: account.source, recheck: recheckOf(all.map(({ cited }) => cited)), links: reasonsOf(because),
      metadata: withAccount(metadata, { ...account, effects: effects.length > 0 ? new Map(effects) : undefined, because: idsOf(because) }),
    }
  }

  async function find(source: string, cancel?: Cancel): Promise<Understanding | undefined> {
    needed('find', { source })
    const entry = (await held(cancel)).find((one) => sourcesOf(accountOf(one)).includes(source))
    if (!entry) return undefined
    const now = await tell(entry, undefined, cancel)
    return [now, ...now.before].find((one) => one.source === source || one.kept.some((kept) => kept.source === source)) ?? now
  }

  /** A source that is used twice is a turn thought again with another result, or two acts under one ID. Neither is dropped without a word. */
  async function refuseReuse(source: string, cancel?: Cancel): Promise<void> {
    const other = await find(source, cancel)
    if (other) throw new Error(`'${source}' already names what this companion made of something: "${other.text}". One source is one act; \`find\` reads the one it made. Nothing was written.`)
  }

  const trace = async (entry: MemoryRef, cancel?: Cancel): Promise<Understanding | undefined> => {
    const now = await read(entry, cancel)
    return now && citedIn(now.recheck).length > 0 ? tell(now, undefined, cancel) : undefined
  }

  return {
    /** The task this companion's memory is kept in. Whatever else it remembers is ordinary memory there. */
    taskKey: task,

    /**
     * Keep something the companion lived through, which an understanding can name as a reason. `source` says which happening it was. The
     * same text and source again write nothing, where an ordinary write would strengthen the entry.
     */
    async remember(text: string, { source, metadata }: { source: string; metadata?: Metadata }, cancel?: Cancel): Promise<MemoryRef> {
      checkAct('remember', text, source)
      return (await engine.find(task, lived, text, source, cancel) ?? await engine.remember({ taskKey: task, scope: lived, content: text, occurrence: source, ...(metadata && { metadata }) }, cancel)).reference
    },

    /**
     * Record what the companion made of one saying or several. `of` names all that it rests on, at least one: a correction of any of them
     * brings it up again. `source` says which time of thinking this was, `why` why the companion made this of them, and `because` names
     * entries of its own that made it read them so. The metadata key `understanding` is taken.
     *
     * Told again it is the one that is there, which may have been given up since, and what else the call states isn't read. Throws if
     * the source names another act of this companion.
     */
    async understand(text: string, of: Iterable<Resting | Influence>, { source, why, because, metadata }: { source: string; why?: string; because?: readonly MemoryRef[]; metadata?: Metadata }, cancel?: Cancel): Promise<Understanding> {
      checkAct('understand', text, source)
      const made = await engine.find(task, understood, text, source, cancel)
      if (made) return tell(made, undefined, cancel)
      await refuseReuse(source, cancel)
      const { reference } = await engine.remember(writeOf(text, of, { source, why }, because, metadata), cancel), kept = await trace(reference, cancel)
      if (!kept) throw new Error('The understanding was not kept.')
      return kept
    },

    /**
     * What is worth another look: understandings that rest on words that were corrected, withdrawn or erased since the companion last
     * thought them over. `changed` of an influence says which words. Goes by the sources that each one states, never by likeness, and
     * changes nothing.
     */
    async toReconsider(cancel?: Cancel): Promise<Understanding[]> {
      const followed: Followed = new Map(), found: Understanding[] = []
      for (const entry of await held(cancel)) {
        for (const { words: said, considered } of citedIn(entry.recheck)) {
          if (stateOf(await since(said, followed, cancel)) === considered) continue
          found.push(await tell(entry, followed, cancel))
          break
        }
      }
      return found
    },

    /**
     * What the companion thinks about a topic now. Found by what it thought or thinks, by what it lived through, and by the words
     * themselves, the first ones included. Its own memory learns from being asked.
     */
    async recall(topic: string, limit = 5, cancel?: Cancel): Promise<Understanding[]> {
      needed('recall', { topic })
      if (!(limit > 0)) return []
      const { items: own } = await engine.recall({ taskKey: task, query: topic, limit }, cancel), said = await words.recall(topic, limit, cancel)
      const all = (await held(cancel)).map((entry) => ({ entry, cited: citedIn(entry.recheck), behind: behind(accountOf(entry)) })), found = new Map<string, MemoryItem>()
      // turn by turn, so that neither way of finding crowds out the other
      for (let i = 0; i < Math.max(own.length, said.length); i++) {
        const mine = own[i]?.reference, heard = said[i]?.entry.reference
        for (const { entry, behind: reasons } of all) if (mine && (isSameRef(entry.reference, mine) || reasons.includes(mine.id))) found.set(refKey(entry.reference), entry)
        for (const { entry, cited } of all) if (heard && cited.some(({ words: { engine: name, id }, considered }) => name === heard.engine && (id === heard.id || idIn(considered) === heard.id))) found.set(refKey(entry.reference), entry)
      }
      const followed: Followed = new Map(), told: Understanding[] = []
      for (const entry of [...found.values()].slice(0, limit)) told.push(await tell(entry, followed, cancel))
      return told
    },

    /**
     * The understanding that an act left, by the source it named: formed, changed to or kept then. It may have been given up since.
     * `undefined` if no act named the source. Ask here before you have the companion think a turn again that you aren't sure of.
     */
    find,

    /** The way back from an understanding, also one that was given up. `undefined` if the entry isn't one of this companion's. */
    trace,

    /**
     * Change the companion's mind. The old understanding stays readable, with the reason `why`. `of` names what the new one rests on;
     * without it these are the same words as before, as they read now. Needs no correction. Returns the new understanding, also if
     * this change was made before. `undefined` if the old one changed since you read it. Throws if the source names another act.
     */
    async change(old: Understanding, text: string, { source, why, of, because, metadata }: { source: string; why: string; of?: Iterable<Resting | Influence>; because?: readonly MemoryRef[]; metadata?: Metadata }, cancel?: Cancel): Promise<Understanding | undefined> {
      needed('change', { why })
      checkAct('change', text, source)
      const made = await engine.find(task, understood, text, source, cancel)
      if (made && accountOf(made).before === old.entry.reference.id) return tell(made, undefined, cancel)
      await refuseReuse(source, cancel)
      const now = await asRead(old, cancel)
      if (!now) return undefined

      // what the words did to the old understanding isn't what they do to this one, so only the words carry over
      const rests = of ?? old.influences.map(({ effect: _, ...influence }) => influence)
      const write = writeOf(text, rests, { source, why, before: now.reference.id, line: sourcesOf(accountOf(now)) }, because, metadata), successor = { ...write, links: [{ to: now.reference, kind: 'once-thought', symmetric: true }, ...write.links ?? []] }
      const { successor: stored } = await engine.supersede({ successor, predecessors: [{ entry: now.reference, expectedRevision: now.revision! }], reason: why }, cancel)
      return stored && trace(stored, cancel)
    },

    /**
     * Keep an understanding, having seen what became of its words. It stays the entry it was, notes why, and isn't brought up again
     * until the words change once more. A correction that `old` doesn't show yet still brings it up. Returns it as it is now, also if
     * this was decided before. `undefined` if it changed since you read it. Throws if the source names another act.
     */
    async keep(old: Understanding, { source, why, because }: { source: string; why: string; because?: readonly MemoryRef[] }, cancel?: Cancel): Promise<Understanding | undefined> {
      needed('keep', { why })
      checkAct('keep', old.text, source)
      const entry = await read(old.entry.reference, cancel)
      if (!entry) return undefined
      const account = accountOf(entry), { kept = [] } = account
      if (kept.some((note) => note.source === source)) return tell(entry, undefined, cancel)
      await refuseReuse(source, cancel)
      if (!await asRead(old, cancel)) return undefined

      const seen = old.influences.map(({ reference, words: said }): Citation => ({ words: reference, considered: stateOf(said) })), note: KeptNote = { source, why, seen: seen.map(({ considered }) => considered), because: idsOf(because) }
      await engine.remember({
        taskKey: task, scope: understood, content: old.text, metadata: withAccount(entry.metadata, { ...account, kept: [...kept, note] }), recheck: recheckOf(seen), links: reasonsOf(because),
        ...(entry.occurrence !== undefined && { occurrence: entry.occurrence }),
      }, cancel)
      const now = await trace(entry.reference, cancel)
      return now?.stands ? now : undefined
    },
  }
}

export type Companion = ReturnType<typeof companionOf>
