// Tools for a language model that goes through a memory by itself, over the memory and from outside of it. They are plain data and a function each: it is for the program that runs your model to hand them to it.
//
// Whose memory it is, and what is noted of each write, is for the application to say and never for the model. And what a model says is wrong is no more than a proposal: it writes what it heard, and
// somebody else decides whether that takes the place of anything. Where nobody is there to decide, nothing is ended.

import { dayOf, whenOf } from './entries.ts'
import { answered, Given, Mistake } from './given.ts'
import type { Changes, Memory } from './memory.ts'
import type { Detail, MemoryItem, MemoryWrite, Tool, Where } from './types.ts'

export interface ReadingSettings {
  /** Whose memory it is. A conversation has one, so make its tools when it begins. */
  taskKey: string
  /** Where to look: all of the task when left out. A tie may still lead out of it. */
  scope?: string
  /** What the names of the tools begin with: `memory` when left out. Whoever has several memories tells them apart by this, for a wrong memory is worse than none. */
  prefix?: string
  /** Which keys of the metadata a model is told. None when left out: they are yours, and may be nothing for a model to read. */
  show?: string[]
  /** Which entries it may be told of. */
  where?: Where
  /** How much of each find it is told. The `headline` when left out, and it opens what it wants to read. */
  detail?: Detail
  /** Whether it may name another scope than that, to look in or to write to. Not when left out. */
  scopes?: boolean
}

export interface WritingSettings extends ReadingSettings {
  /** Where it writes. */
  scope: string
  /** What is noted of all it writes, so that one can tell later who said so. Said once more in the same words, an entry keeps what had been noted of it before. */
  stamp?: Pick<MemoryWrite, 'by' | 'source' | 'story' | 'kind' | 'note' | 'metadata'>
  /**
   * Decides whether an entry comes to its end: a person, a rule of yours, or a model that you have measured. True, and it is done, to the entries as they were read; a text says why not, and the model is told that. Nobody when
   * left out, and then nothing is ended.
   */
  approve?: (proposal: Proposal) => boolean | string | Promise<boolean | string>
  /**
   * Whether it may say since when and until when something held. Not when left out, for of that nobody is asked: said once more in its own words with an end, an entry that holds comes to that end, or holds again, and `approve` hears
   * nothing of it, be it one that must not be forgotten.
   */
  times?: boolean
  /** The longest text it may give, 2000 characters when left out, and the most entries it may name at once, 20. */
  longest?: number
  most?: number
  /** How many entries that hold now, and may be what it wrote is a new version of, it is shown after a write: 10 when left out, and with 0 none. */
  candidates?: number
  /** What time it is, for tests. */
  now?: () => Date
}

/** What a model says should come to its end. */
export interface Proposal {
  /** As they are now. */
  entries: MemoryItem[]
  reason: string
  /** What it says for it. */
  evidence?: string
  /** What would take their place. It is there already, and holds beside them until somebody approves. */
  by?: MemoryItem
  /** When they stopped holding, where it said so. */
  at?: Date
}

/** The most entries a model may ask for at once: it names the number, and does not pay for it. */
const mostFinds = 50
const id = (description: string) => ({ type: 'integer', description }), text = (description: string) => ({ type: 'string', description })

/** An entry as a model is told of it. What there is none of is not named; but where only the headline is told, `content` is there and empty, for that says there is more to open. */
function told(item: MemoryItem, { show = [] }: Pick<ReadingSettings, 'show'>, { isLine = false, meaning }: { isLine?: boolean; meaning?: number } = {}): object {
  const { validity, metadata = {}, earlier = [], reach } = item, shown = show.filter((key) => metadata[key] !== undefined), day = (date: Date | undefined) => date && dayOf(date)
  return {
    id: item.id, headline: item.headline, content: isLine && item.grade !== 'authoritative' ? null : item.content ?? null, passage: item.passage?.text, grade: item.grade, kind: item.kind, by: item.by, day: dayOf(whenOf(item)),
    source: item.source, story: item.story, note: item.note, ...(shown.length > 0 ? { metadata: Object.fromEntries(shown.map((key) => [key, metadata[key]])) } : {}),
    since: day(validity?.from), until: day(validity?.end), replacedBy: validity?.supersededBy, reason: validity?.endedReason,
    before: earlier.length > 0 ? earlier.map((e) => ({ id: e.id, headline: e.headline, until: day(e.end), reason: e.reason })) : undefined,
    madeOf: item.derived && item.from, noLongerSo: item.changed, says: item.links, saidOfIt: item.linkedBy, ties: item.degree || undefined,
    way: reach && { from: reach.from, steps: reach.steps, by: reach.note ?? reach.kind }, meaning: meaning === undefined ? undefined : Number(meaning.toFixed(3)), revision: item.revision,
  }
}

/**
 * Three tools that read: `lookup`, which digs and changes nothing; `wander`, for what the model did not think of looking for; and `open`, which reads one entry whole, with what it is tied to. What it opens is
 * remembered better for that.
 */
export function readingTools(memory: Memory, settings: ReadingSettings): Tool[] {
  const { taskKey, scope, prefix = 'memory', where, detail, scopes = false } = settings
  const place = scopes ? { scope: text('Where to look, where that is not the usual place.') } : {}, placeOf = (asked: Given) => (scopes ? asked.text('scope') : undefined) ?? scope
  return [
    {
      name: `${prefix}_lookup`,
      description: 'Look something up in what is remembered, by its words and by its meaning. It changes nothing. Returns short headlines, best first, each with an \'id\'; '
        + `call ${prefix}_open with an id to read all of it, and what it is tied to. What is authoritative is exact, and comes whole. 'before' says what an entry took the place of, and why. `
        + '\'meaning\', where it is told, is how close an entry is to the query (1 is the same). Nothing found, or only low values, means that nothing close is known: try another word, or say that you do not know.',
      parameters: { type: 'object', required: ['query'], properties: { query: text('What to look up: a few words that the entry would hold.'), limit: { type: 'integer', description: `The most entries to return, ${mostFinds} at most.` }, ...place } },
      run: (given) => answered(async () => {
        const asked = new Given(given), query = asked.needed('query', 'what to look up'), limit = asked.number('limit')
        const { items, candidates = [], channels } = await memory.recall({ taskKey, scope: placeOf(asked), query, where, detail, lens: 'lookup', explain: true, limit: limit === undefined ? undefined : Math.min(Math.max(limit, 1), mostFinds) })
        const near = new Map(candidates.map((c) => [c.id, c.measures.meaning]))
        return { lookedBy: channels, items: items.map((item) => told(item, settings, { meaning: near.get(item.id) })) }
      }),
    },
    {
      name: `${prefix}_wander`,
      description: 'Come upon a few things that have to do with what is being talked about, though nobody asked for them: each is a line, and \'way\' says from which entry and by what it was come to. '
        + `This is not for finding an answer; ${prefix}_lookup is. Pass over what lies far off. Where one catches your eye, read it with ${prefix}_open, or look up a word of it.`,
      parameters: { type: 'object', properties: { about: text('What is being talked about, in its own words. Not a question. Leave it out to begin at what came up last.'), limit: { type: 'integer', description: `The most entries to return, 10 when left out, ${mostFinds} at most.` }, ...place } },
      run: (given) => answered(async () => {
        const asked = new Given(given), query = asked.text('about'), most = Math.min(Math.max(asked.number('limit') ?? 10, 1), mostFinds)
        let held: MemoryItem[] = []
        for await (const step of memory.walk({ taskKey, scope: placeOf(asked), query, where, lens: 'wander', limit: Math.ceil(most / 2) }, { maxItems: most })) held = step.items
        return { items: held.map((item) => told(item, settings, { isLine: true })) }
      }),
    },
    {
      name: `${prefix}_open`,
      description: 'Read one entry in full, and the headlines of what it is tied to, each with the way that leads there. It is told whether or not it still holds: where \'until\' is there it does not, from that day on.',
      parameters: { type: 'object', required: ['id'], properties: { id: id('The \'id\' of an entry that you were told of.'), hops: { type: 'integer', description: 'How many ties away from it to go: 1 when left out, 0 for the entry alone.' } } },
      run: (given) => answered(async () => {
        const asked = new Given(given), own = asked.number('id') ?? NaN, { items } = await memory.expand(own, { taskKey, where, lens: 'wander', hops: asked.number('hops') })
        // whether it is another's, hidden or not there is not for the model to know
        if (items[0]?.id !== own) throw new Mistake('there is no such entry here; give the \'id\' of one that you were told of')
        return { items: items.map((item) => told(item, settings)) }
      }),
    },
  ]
}

/** Thrown to find out whether a change could be made, and not to make it. */
class OnlyTried extends Error {}

/**
 * Two tools that write: `remember`, and `end`. What a model writes is an ordinary entry, and holds from then on. That it takes the place of another, or that one holds no longer, is proposed to `approve`, and done
 * only to the entry as the model had read it: where that is another by then, it is told so and has to read again.
 */
export function writingTools(memory: Memory, settings: WritingSettings): Tool[] {
  const { taskKey, scope, prefix = 'memory', stamp: { metadata, note, ...stated } = {}, approve, scopes = false, times = false, longest = 2000, most = 20, candidates = 10, where, now = () => new Date() } = settings

  const read = (ids: number[]) => memory.entries({ taskKey, ids, where })
  /** Before anything is written. Whether one is another's, hidden or not there is not for the model to know. */
  async function areThere(ids: number[]): Promise<void> {
    const there = new Set((await read(ids)).map((e) => e.id)), missing = ids.find((other) => !there.has(other))
    if (missing !== undefined) throw new Mistake(`there is no entry ${missing} here; give the 'id' of one that you were told of`)
  }

  async function propose(targets: { id: number; revision: number }[], { by, at, reason, evidence, isNew = false }: { by?: number; at?: Date; reason: string; evidence?: string; isNew?: boolean }): Promise<object> {
    const isWritten = isNew ? ' What you wrote is there, holds beside the other, and replaces nothing.' : '', entries = await read(targets.map((t) => t.id)), [taker] = by === undefined ? [] : await memory.entries({ taskKey, ids: [by] })
    // what is to take their place has to be what it was as well when somebody was asked
    const asRead = [...targets, ...(taker ? [{ id: taker.id, revision: taker.revision }] : [])]
    const isAsRead = (change: Changes) => asRead.every((t) => change.entry(t.id)?.revision === t.revision), endAll = (change: Changes) => targets.every((t) => change.end(t.id, { taskKey, reason, by, at }))
    const hasChanged = async () => ({
      status: 'changed', message: `An entry is not as you read it, so nothing was ended. Read it again, and propose it again if that is still right.${isWritten}`,
      revisions: (await read(asRead.map((t) => t.id))).map((e) => ({ id: e.id, revision: e.revision, until: e.validity?.end && dayOf(e.validity.end) })),
    })
    // nobody is asked about what could not be done anyway
    let isDone: boolean | undefined
    try {
      await memory.change((change) => { if (!isAsRead(change)) return; isDone = endAll(change); throw new OnlyTried() })
      return hasChanged()
    } catch (error) {
      if ((error as { code?: string }).code !== undefined) throw error
      if (!(error instanceof OnlyTried)) return { status: 'refused', message: `${(error as Error).message}.${isWritten}` }
    }
    if (!isDone) return { status: 'ended-before', message: `One of these had been ended already, and nothing was changed.${isWritten}` }
    if (!approve) return { status: 'not-approved', message: `Nobody is there to approve it, so nothing was ended.${isWritten}` }
    let said: boolean | string | undefined
    // whoever cannot answer has not approved
    try { said = await approve({ entries, reason, ...(evidence ? { evidence } : {}), ...(taker ? { by: taker } : {}), ...(at ? { at } : {}) }) } catch { said = undefined }
    if (said !== true) return { status: 'not-approved', message: `${typeof said === 'string' && said ? said : said === false ? 'It was not approved' : 'Nobody answered whether it is right'}. Nothing was ended.${isWritten}` }
    return await memory.change((change) => isAsRead(change) && endAll(change)) ? { status: 'ended', message: targets.length === 1 ? 'It is history now, and can still be read.' : 'They are history now, and can still be read.' } : hasChanged()
  }

  return [
    {
      name: `${prefix}_remember`,
      description: `Remember one fact. Returns its 'id' and, in 'mayReplace', the entries that hold now and that it may be a new version of, each with its 'id' and 'revision'. Writing replaces none of them. To replace one, call this again with the same `
        + 'content, and name it in \'supersedes\' with the \'revision\' you read and the \'reason\'; somebody else decides whether that is done. \'disputes\' and \'amends\' name entries that this one speaks against, or corrects in one point: they change nothing, and are told with both.',
      parameters: {
        type: 'object', required: ['content'], properties: {
          content: text('The fact, so that it is understood by itself: with names in the place of "she" or "it", and the day where that matters.'), headline: text('A line for it, where the content is long.'),
          ...(scopes ? { scope: text('Where it belongs, where that is not the usual place.') } : {}), ...(times ? { validFrom: text('Since when it holds, such as 2026-11-15.'), validTo: text('Until when it held.') } : {}),
          supersedes: { type: 'array', description: 'The entries it replaces, each as you read it.', items: { type: 'object', required: ['id', 'revision'], properties: { id: id('Its \'id\'.'), revision: id('Its \'revision\'.') } } },
          reason: text('Why it replaces them. It goes with \'supersedes\', and is told to whoever finds the new one: what a later reader has to know before changing it back.'), evidence: text('What speaks for it, for whoever decides.'),
          disputes: { type: 'array', description: 'The \'id\' of each entry that this says is wrong, or in doubt.', items: { type: 'integer' } }, amends: { type: 'array', description: 'The \'id\' of each entry that this corrects or adds to in one point, and that holds otherwise.', items: { type: 'integer' } },
        },
      },
      run: (given) => answered(async () => {
        const asked = new Given(given), content = asked.needed('content', 'what to remember', longest), headline = asked.text('headline', longest), reason = asked.text('reason', longest), evidence = asked.text('evidence', longest)
        // refused and not passed over, or it would think that it was noted
        const time = ['validFrom', 'validTo'].find((name) => !times && asked.has(name))
        if (time) throw new Mistake(`'${time}' is not taken here. To say that an entry holds no longer, call ${prefix}_end with its 'id', its 'revision' and a 'reason'`)
        const numbers = (name: string) => asked.list(name, most).map((value) => new Given({ [name]: value }).number(name)!)
        const supersedes = asked.list('supersedes', most).map((value) => { const { id: other, revision } = ofEach(value); return { id: other ?? NaN, revision: revision ?? NaN } }), links = ['disputes', 'amends'].flatMap((kind) => numbers(kind).map((to) => ({ to, kind })))
        if (supersedes.some((t) => Number.isNaN(t.id) || Number.isNaN(t.revision))) throw new Mistake('each of \'supersedes\' has the \'id\' and the \'revision\' that you read')
        if (supersedes.length > 0 && !reason) throw new Mistake('say in \'reason\' why it replaces them')
        const write: MemoryWrite = { ...stated, taskKey, scope: (scopes ? asked.text('scope') : undefined) ?? scope, content, validFrom: asked.date('validFrom'), validTo: asked.date('validTo'), links, ifNew: { grade: 'associative', headline, metadata, note } }
        await areThere([...supersedes.map((t) => t.id), ...links.map((l) => l.to)])
        const { id: own } = await memory.remember(write), change = supersedes.length > 0 ? await propose(supersedes, { by: own, reason: reason!, evidence, isNew: true }) : {}
        const others = candidates > 0 ? (await memory.findUpdates(write, candidates)).map((c) => c.item).filter((item) => item.id !== own && (!where || where({ ...item, content: item.content! }))) : []
        return { id: own, ...change, ...(candidates > 0 ? { mayReplace: others.map((item) => ({ id: item.id, revision: item.revision, by: item.by, day: dayOf(whenOf(item)), headline: item.headline })) } : {}) }
      }),
    },
    {
      name: `${prefix}_end`,
      description: 'Propose that an entry holds no longer. It is done only when somebody approves, and only while the entry is as you read it; else you are told why not. What is ended stays readable as history, with the reason.',
      parameters: {
        type: 'object', required: ['id', 'revision', 'reason'], properties: {
          id: id('The \'id\' of the entry.'), revision: id('Its \'revision\', as you read it.'), reason: text('Why it holds no longer.'), by: id('The \'id\' of the entry that took its place, where there is one.'),
          at: text('When it stopped holding, such as 2026-11-15, where that was not now. Not a day to come.'), evidence: text('What speaks for it, for whoever decides.'),
        },
      },
      run: (given) => answered(async () => {
        const asked = new Given(given), own = asked.number('id') ?? NaN, revision = asked.number('revision') ?? NaN, reason = asked.needed('reason', 'why it holds no longer', longest), at = asked.date('at')
        if (Number.isNaN(own) || Number.isNaN(revision)) throw new Mistake('give the \'id\' and the \'revision\' of the entry, as you read them')
        if (at && at > now()) throw new Mistake(`'at' is after today (${dayOf(now())}): say when it stopped holding, which has happened, or leave it out for now`)
        const by = asked.number('by')
        await areThere([own, ...(by === undefined ? [] : [by])])
        return propose([{ id: own, revision }], { by, at, reason, evidence: asked.text('evidence', longest) })
      }),
    },
  ]
}

function ofEach(value: unknown): { id?: number; revision?: number } {
  const one = new Given(value)
  return { id: one.number('id'), revision: one.number('revision') }
}
