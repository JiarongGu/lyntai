// Several companions who heard the same words, and each what it made of them, over a memory and from outside of it. What was said is kept once, in a task of its own; what a companion made of it is in the task
// of that companion, and names every saying it rests on. A correction of one of these changes nobody's mind: it says whose understanding is worth another look, and each decides for itself.
//
// Every act has a `source`, the application's own id for it, and the same act again only reads: so an application may tell its events again at every start.

import type { Memory } from './memory.ts'
import type { MemoryItem, MemoryWrite } from './types.ts'

/** Something that was said, exactly as it was said. */
export interface Saying {
  id: number
  text: string
  by: string
  source: string
  /** False once it was corrected or withdrawn, and why, as whoever did so put it. */
  stands: boolean
  because?: string
  entry: MemoryItem
}

/** A saying that an understanding rests on, and what the companion took from it. */
export interface Influence {
  /** The words as they were heard first, then every correction since. Empty when they were erased. */
  words: Saying[]
  took?: string
  /** Whether they were corrected, withdrawn or erased since the companion last thought it over. */
  changed: boolean
}

export interface Understanding {
  id: number
  text: string
  source: string
  why?: string
  influences: Influence[]
  /** Entries of the companion's own that made it think so. */
  because: MemoryItem[]
  /** Each time it was kept though its words had changed. */
  kept: { source: string; why: string; because: MemoryItem[] }[]
  /** What the companion thought before, the latest first. */
  before: Understanding[]
  /** False once it was given up for another. */
  stands: boolean
  entry: MemoryItem
}

/** What an understanding rests on: a saying as it was read, and what the companion took from it. */
export interface Resting { on: Saying; took?: string }

const said = 'said', understood = 'understood', lived = 'lived', mark = 'rests-on'

/** How an understanding came to be, kept in the metadata of its entry so that it is written in the same change. */
interface Account {
  source: string
  why?: string
  took?: Record<string, string>
  because?: number[]
  before?: number
  /** Every source on the way here, so that one is found without opening what came before. */
  line?: string[]
  kept?: { source: string; why: string; because?: number[] }[]
}
const accountOf = (item: Pick<MemoryItem, 'metadata' | 'occurrence'>): Account => (item.metadata?.understanding ? JSON.parse(item.metadata.understanding) as Account : { source: item.occurrence ?? '' })

/** The sayings an entry rests on, each with what had become of it when the companion last thought it over. It names the correction and no time, for a correction may be dated back to when the words were said. */
const citedIn = (recheck = ''): { id: number; seen: string }[] => recheck.split('\n').flatMap((line) => { const [is, id, seen] = line.split(' '); return is === mark && seen ? [{ id: Number(id), seen }] : [] })
const stateOf = (words: Saying[]): string => (words.length === 0 ? 'erased' : `${words.at(-1)!.id}${words.at(-1)!.stands ? '' : '-withdrawn'}`)

/**
 * For `lyntai/carry`: an understanding names by their numbers what it rests on, and this says which they have now. Carry the shared words first, and give the `numbers` of that to the task of each companion. A saying that was
 * not carried is told as one that was erased.
 */
export const companionNumbers = {
  entry(item: Pick<MemoryItem, 'metadata' | 'recheck' | 'occurrence'>, numberOf: (id: number) => number | undefined): { metadata: Record<string, string>; recheck: string } | undefined {
    const cited = citedIn(item.recheck), account = accountOf(item), is = (id: number) => numberOf(id) ?? 0, all = (ids: number[]) => ids.flatMap((id) => numberOf(id) ?? [])
    if (cited.length === 0) return undefined
    const { took, because, before, kept, ...rest } = account
    return {
      recheck: cited.map(({ id, seen }) => `${mark} ${is(id)} ${seen.replace(/^\d+/, (was) => String(is(Number(was))))}`).join('\n'),
      metadata: { ...item.metadata, understanding: JSON.stringify({
        ...rest, ...(took ? { took: Object.fromEntries(Object.entries(took).map(([id, what]) => [is(Number(id)), what])) } : {}), ...(because ? { because: all(because) } : {}), ...(before === undefined ? {} : { before: is(before) }),
        ...(kept ? { kept: kept.map((k) => ({ ...k, ...(k.because ? { because: all(k.because) } : {}) })) } : {}),
      }) },
    }
  },
}

/** The words everybody heard, in a task that no companion and no project uses. */
export function sharedWords(memory: Memory, taskKey: string) {
  const own = async (id: number) => (await memory.entries({ taskKey, ids: [id] }))[0]
  async function sayingOf(entry: MemoryItem): Promise<Saying> {
    const { id, by = '', source = '', content, validity } = entry
    // an earlier version kept why one was corrected as a note of what took its place
    const because = validity?.endedReason ?? (validity?.supersededBy === undefined ? undefined : (await own(validity.supersededBy))?.note)
    return { id, text: content!, by, source, stands: !validity?.end, ...(because === undefined ? {} : { because }), entry }
  }
  const read = async (id: number): Promise<Saying | undefined> => { const entry = await own(id); return entry && sayingOf(entry) }
  const writeOf = (words: string, { by, source }: { by: string; source: string }): MemoryWrite => {
    if (!by.trim() || !source.trim()) throw new TypeError('who said it, and which telling it was, have to be said')
    // who said it is part of which saying it is: two people may say one sentence in one session
    return { taskKey, scope: said, content: words, by, source, occurrence: `${by.length}:${by}:${source}` }
  }

  const words = {
    taskKey,

    /** Keeps something as it was said. The same words, person and telling again are the same saying, which comes back as it stands now, and nothing is written. */
    async keep(text: string, how: { by: string; source: string }): Promise<Saying> {
      const write = writeOf(text, how), [held] = await memory.entries({ taskKey, scope: said, occurrence: write.occurrence, where: (e) => e.content === text })
      return (await read(held?.id ?? (await memory.remember(write)).id))!
    },

    /** Puts what was meant in the place of what was said. The first words stay readable, with the reason. Nothing when they were corrected or withdrawn otherwise since they were read. */
    async correct(old: Saying, text: string, { why, ...how }: { why: string; by: string; source: string }): Promise<Saying | undefined> {
      const write = writeOf(text, how), now = await read(old.id)
      if (now && !now.stands) {
        const made = now.entry.validity?.supersededBy === undefined ? undefined : await read(now.entry.validity.supersededBy)
        return made && made.text === text && made.by === how.by && made.source === how.source ? made : undefined
      }
      const id = await memory.change((change) => (change.entry(old.id)?.revision === old.entry.revision ? change.remember({ ...write, supersedes: [old.id], reason: why }) : undefined))
      return id === undefined ? undefined : read(id)
    },

    /** Takes words back with nothing in their place. False when they were corrected or withdrawn since they were read. */
    withdraw: (old: Saying, why: string): Promise<boolean> => memory.change((change) => change.entry(old.id)?.revision === old.entry.revision && change.end(old.id, { taskKey, reason: why })),

    read,

    /** What was said about a topic, the best match first, words since corrected included. */
    async recall(topic: string, limit = 5): Promise<Saying[]> {
      const { items } = await memory.recall({ taskKey, query: topic, limit, lens: 'lookup', validity: 'history', detail: 'full' })
      return Promise.all(items.map(sayingOf))
    },

    /** The words as they were said, then every correction since; empty when they were erased. */
    async since(id: number): Promise<Saying[]> {
      const all: Saying[] = []
      for (let next: number | undefined = id; next !== undefined;) {
        const saying: Saying | undefined = await read(next)
        if (!saying) break
        all.push(saying)
        next = saying.entry.validity?.supersededBy
      }
      return all
    },

    /** A companion's own memory of what it made of these words, in a task that is nobody else's. */
    companionOf: (task: string) => companionOf(memory, words, task),
  }
  return words
}

export type SharedWords = ReturnType<typeof sharedWords>

function companionOf(memory: Memory, words: Pick<SharedWords, 'taskKey' | 'since' | 'recall'>, taskKey: string) {
  if (taskKey === words.taskKey) throw new RangeError("a companion's memory is its own; the shared words are kept elsewhere")
  const own = async (ids: number[] = []) => (ids.length === 0 ? [] : memory.entries({ taskKey, ids }))
  /** All it thinks now. */
  const held = async () => (await memory.due({ taskKey, scope: understood })).filter((e) => citedIn(e.recheck).length > 0)

  async function tell(entry: MemoryItem): Promise<Understanding> {
    const { source, why, took, because, before, kept = [] } = accountOf(entry), influences: Influence[] = []
    for (const { id, seen } of citedIn(entry.recheck)) {
      const all = await words.since(id)
      influences.push({ words: all, ...(took?.[id] === undefined ? {} : { took: took[id] }), changed: stateOf(all) !== seen })
    }
    const [earlier] = before === undefined ? [] : await own([before]), past = earlier ? await tell(earlier) : undefined
    return {
      id: entry.id, text: entry.content!, source, ...(why === undefined ? {} : { why }), influences, because: await own(because),
      kept: await Promise.all(kept.map(async (k) => ({ source: k.source, why: k.why, because: await own(k.because) }))), before: past ? [past, ...past.before] : [], stands: !entry.validity?.end, entry,
    }
  }

  /** Which act a source was: what the companion held then, or changed or kept by it, whether or not it still thinks so. */
  async function find(source: string): Promise<Understanding | undefined> {
    const entry = (await held()).find((e) => { const { line = [], source: own, kept = [] } = accountOf(e); return [...line, own, ...kept.map((k) => k.source)].includes(source) })
    if (!entry) return undefined
    const now = await tell(entry)
    return [now, ...now.before].find((u) => u.source === source || u.kept.some((k) => k.source === source)) ?? now
  }

  /** One source is one act. The same act again gives what it made; another one under its name is refused, for neither is to be dropped without a word. */
  async function again(source: string, isSame: (made: Understanding) => boolean): Promise<Understanding | undefined> {
    if (!source.trim()) throw new TypeError('source is blank')
    const made = await find(source)
    if (made && !isSame(made)) throw new Error(`'${source}' already names what this companion made of something: "${made.text}". One source is one act, and nothing was written`)
    return made
  }

  function writeOf(text: string, of: Resting[], account: Account, metadata?: Record<string, string>): MemoryWrite {
    const rests = [...new Map(of.map((r) => [r.on.id, r])).values()]
    if (rests.length === 0) throw new TypeError("an understanding rests on something that was said; anything else is an ordinary memory of the companion's")
    const took = Object.fromEntries(rests.flatMap((r) => (r.took === undefined ? [] : [[r.on.id, r.took]])))
    return {
      taskKey, scope: understood, content: text, occurrence: account.source, recheck: rests.map(({ on }) => `${mark} ${on.id} ${stateOf([on])}`).join('\n'),
      metadata: { ...metadata, understanding: JSON.stringify({ ...account, ...(Object.keys(took).length > 0 ? { took } : {}) }) },
      links: (account.because ?? []).map((to) => ({ to, kind: 'because-of', symmetric: true })),
    }
  }

  return {
    taskKey,

    /** Keeps something the companion lived through, which an understanding may name as a reason. The same again writes nothing. */
    async remember(text: string, { source, metadata }: { source: string; metadata?: Record<string, string> }): Promise<number> {
      const [there] = await memory.entries({ taskKey, scope: lived, occurrence: source, where: (e) => e.content === text })
      return there?.id ?? (await memory.remember({ taskKey, scope: lived, content: text, occurrence: source, metadata })).id
    },

    /** Records what the companion made of one saying or of several together. */
    async understand(text: string, of: Resting[], { source, why, because, metadata }: { source: string; why?: string; because?: number[]; metadata?: Record<string, string> }): Promise<Understanding> {
      const made = await again(source, (u) => u.text === text && u.source === source)
      if (made) return made
      const { id } = await memory.remember(writeOf(text, of, { source, why, because }, metadata))
      return tell((await own([id]))[0]!)
    },

    /** The understandings worth another look: those resting on words that were corrected, withdrawn or erased since the companion last thought them over. Changes nothing. */
    async toReconsider(): Promise<Understanding[]> {
      return (await Promise.all((await held()).map(tell))).filter((u) => u.influences.some((i) => i.changed))
    },

    /** What the companion thinks about a topic now, found by what it thinks or once thought, by what it lived through, or by the words themselves, the first ones included. */
    async recall(topic: string, limit = 5): Promise<Understanding[]> {
      const mine = (await memory.recall({ taskKey, query: topic, limit, validity: 'history', lens: 'lookup' })).items, theirs = await words.recall(topic, limit), all = await Promise.all((await held()).map(tell))
      // turn by turn, so that neither way of finding crowds out the other
      const found = Array.from({ length: Math.max(mine.length, theirs.length) }, (_, i) => all.filter((u) => (mine[i] !== undefined && [u, ...u.before, ...u.because, ...u.kept.flatMap((k) => k.because)].some((x) => x.id === mine[i]!.id))
        || (theirs[i] !== undefined && u.influences.some((inf) => inf.words.some((w) => w.id === theirs[i]!.id))))).flat()
      return [...new Set(found)].slice(0, limit)
    },

    find,

    /** The way back from an understanding, one given up since included; nothing when the entry is none. */
    async trace(id: number): Promise<Understanding | undefined> {
      const [entry] = await own([id])
      return entry && citedIn(entry.recheck).length > 0 ? tell(entry) : undefined
    },

    /** Changes the companion's mind: the new understanding rests on the same words as they read now, or on those you name, and the old one stays readable. Nothing when it changed since it was read. */
    async change(old: Understanding, text: string, { source, why, of, because, metadata }: { source: string; why: string; of?: Resting[]; because?: number[]; metadata?: Record<string, string> }): Promise<Understanding | undefined> {
      const made = await again(source, (u) => u.text === text && u.before[0]?.id === old.id)
      if (made) return made
      const { line = [], source: first, kept = [] } = accountOf(old.entry), rests = of ?? old.influences.flatMap((i) => (i.words.length > 0 ? [{ on: i.words.at(-1)! }] : []))
      const write = writeOf(text, rests, { source, why, because, before: old.id, line: [...line, first, ...kept.map((k) => k.source)] }, metadata)
      const id = await memory.change((change) => {
        const now = change.entry(old.id)
        return now?.revision === old.entry.revision && !now.validity?.end ? change.remember({ ...write, supersedes: [old.id], reason: why }) : undefined
      })
      return id === undefined ? undefined : tell((await own([id]))[0]!)
    },

    /** Keeps an understanding, having seen what became of its words. It says why, and comes up again only when they change once more. Nothing when it changed since it was read. */
    async keep(old: Understanding, { source, why, because }: { source: string; why: string; because?: number[] }): Promise<Understanding | undefined> {
      const made = await again(source, (u) => u.id === old.id && u.kept.some((k) => k.source === source))
      if (made) return made
      const account = accountOf(old.entry), recheck = citedIn(old.entry.recheck).map(({ id }, i) => `${mark} ${id} ${stateOf(old.influences[i]!.words)}`).join('\n')
      const isKept = await memory.change((change) => {
        const now = change.entry(old.id)
        if (now?.revision !== old.entry.revision || now.validity?.end) return false
        change.remember({ taskKey, scope: understood, content: old.text, occurrence: now.occurrence, recheck, metadata: { ...now.metadata, understanding: JSON.stringify({ ...account, kept: [...account.kept ?? [], { source, why, ...(because ? { because } : {}) }] }) } })
        for (const to of because ?? []) change.link(old.id, to, { kind: 'because-of', symmetric: true })
        return true
      })
      return isKept ? tell((await own([old.id]))[0]!) : undefined
    },
  }
}

export type Companion = ReturnType<typeof companionOf>
