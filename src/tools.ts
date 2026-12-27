// The application owns the task, write attribution and approval decisions. The model supplies arguments.

import { dayOf, occurrenceOf, whenOf } from './entries.ts'
import { answered, Given, keptUnseen, Mistake } from './given.ts'
import type { Changes, Memory } from './memory.ts'
import type { Detail, MemoryItem, MemoryWrite, Tool, Where } from './types.ts'

export interface ReadingSettings {
  /** Task fixed by the application. Create new tools for each conversation. */
  taskKey: string
  /** Starting scope for searches. Defaults to all scopes. Opening IDs and following ties can cross scopes. */
  scope?: string
  /** Tool name prefix. Defaults to `'memory'`. Choose distinct prefixes for multiple memories. */
  prefix?: string
  /** Metadata keys to expose. Defaults to none. */
  show?: string[]
  /** Synchronous display filter. It doesn't restrict traversal. */
  where?: Where
  /** Lookup detail level. Defaults to `'headline'`. */
  detail?: Detail
  /** Allow the model to specify a scope for searches or writes. Defaults to false. */
  scopes?: boolean
}

export interface WritingSettings extends ReadingSettings {
  /** Destination scope for writes. */
  scope: string
  /** Application-supplied attribution and labels. Metadata and note apply only on insertion. */
  stamp?: Pick<MemoryWrite, 'by' | 'source' | 'story' | 'kind' | 'note' | 'metadata'>
  /**
   * Review end and replacement proposals. Only true approves. Return a message to explain a refusal. Without
   * approval, new entries remain alongside their predecessors.
   */
  approve?: (proposal: Proposal) => boolean | string | Promise<boolean | string>
  /**
   * Allow `validFrom` and `validTo` on writes without approval. A repeat can change an authoritative entry's
   * validity. Defaults to false.
   */
  times?: boolean
  /** Maximum length of each content, headline, reason or evidence string. Defaults to 2,000 characters. */
  longest?: number
  /** Maximum IDs per list. Defaults to 20. */
  most?: number
  /** Number of possible predecessors to suggest after a write. Defaults to 10. Set 0 to disable. */
  candidates?: number
  /** Clock for validating proposed end dates. Defaults to the system clock. */
  now?: () => Date
}

/** A request to end or replace existing entries. */
export interface Proposal {
  /** Targets as read for review. */
  entries: MemoryItem[]
  reason: string
  /** Optional evidence supplied with the proposal. */
  evidence?: string
  /** Existing successor item, if any. A newly written successor is already stored. */
  by?: MemoryItem
  /** Proposed end time, when supplied. */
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
 * Create lookup, wander and open tools for one task. The application dispatches calls by name. Opening an entry
 * can refresh it.
 */
export function readingTools(memory: Memory, settings: ReadingSettings): Tool[] {
  const { taskKey, scope, prefix = 'memory', where, detail, scopes = false } = settings
  const place = scopes ? { scope: text('Where to look, where that is not the usual place.') } : {}, placeOf = (asked: Given) => (scopes ? asked.text('scope') : undefined) ?? scope
  return [
    {
      name: `${prefix}_lookup`,
      description: 'Look up what is remembered, from earlier conversations as well, of which you know nothing by yourself. Do so before you answer or advise wherever something told earlier may bear on it: who can or cannot have what, what was planned, promised or decided, when and where. '
        + `People do not say that they told it before. It changes nothing. Returns short headlines, best first, each with an 'id'; call ${prefix}_open with an id to read all of it, and what it is tied to. What is authoritative is exact, and comes whole. 'before' says what an entry took the place of, and why. `
        + '\'lookedBy\' says how it was looked for: by \'words\' alone, what was told in another language or by another word is not found. \'meaning\', where it is told, is how close an entry is to the query (1 is the same). '
        + 'Nothing found, or only low values, means that nothing close is known: try another word, or say that you do not know.',
      parameters: { type: 'object', required: ['query'], properties: { query: text('What to look up: a few words that the entry would hold. A name finds what is known of somebody, the best few first.'), limit: { type: 'integer', description: `The most entries to return, ${mostFinds} at most. Left out, you get a few, and there may be more: give it where you need all there is.` }, ...place } },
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
 * Create remember and end tools. A valid write commits before approval of any replacement. Ending requires
 * approval and matching revisions.
 */
export function writingTools(memory: Memory, settings: WritingSettings): Tool[] {
  const { taskKey, scope, prefix = 'memory', stamp: { metadata, note, ...stated } = {}, approve, scopes = false, times = false, longest = 2000, most = 20, candidates = 10, where, now = () => new Date() } = settings

  const read = (ids: number[]) => memory.entries({ taskKey, ids, where })
  /**
   * A write as it is made. Told in the very words of an entry that is hidden here it would be that entry, which the model may not know of, and could not read again what it was told: so it is one of its
   * own, and the same one when it is told once more.
   */
  async function asOwn(write: MemoryWrite): Promise<MemoryWrite> {
    if (!where) return write
    const occurrence = occurrenceOf(write), same = { taskKey, scope: write.scope, content: write.content }, seen = new Set((await memory.entries({ ...same, where })).map((e) => e.id))
    const isHidden = (await memory.entries(same)).some((e) => !seen.has(e.id) && !e.derived && e.kind === write.kind && e.occurrence === occurrence)
    return isHidden ? { ...write, occurrence: `${occurrence ?? ''}/beside` } : write
  }
  /** Why it cannot be done, as the memory says it; but that names what has taken a place already, which may be an entry that is hidden here. */
  async function refusalOf({ message }: Error, ids: number[], by: number | undefined): Promise<string> {
    const seen = new Set((await read(ids)).filter((e) => e.validity?.supersededBy !== undefined).map((e) => e.id)), given = by === undefined ? undefined : (await memory.entries({ taskKey, ids })).find((e) => e.validity?.supersededBy !== undefined && !seen.has(e.id))
    return given ? `entry ${given.id} gave way to another before, so nothing else can take its place` : message
  }
  /** Before anything is written. Whether one is another's, hidden or not there is not for the model to know. */
  async function areThere(ids: number[]): Promise<void> {
    const there = new Set((await read(ids)).map((e) => e.id)), missing = ids.find((other) => !there.has(other))
    if (missing !== undefined) throw new Mistake(`there is no entry ${missing} here; give the 'id' of one that you were told of`)
  }

  async function propose(targets: { id: number; revision: number }[], { by, at, reason, evidence, isNew = false }: { by?: number; at?: Date; reason: string; evidence?: string; isNew?: boolean }): Promise<object> {
    const isWritten = isNew ? ' What you wrote is there, holds beside the other, and replaces nothing.' : '', entries = await read(targets.map((t) => t.id))
    // whoever approves is told of it even where it is hidden as such, for it is what they decide on; but not of what it names and is hidden
    const [taker] = by === undefined ? [] : await memory.entries({ taskKey, ids: [by], where: where && ((e) => e.id === by || where(e)) })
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
      if (!(error instanceof OnlyTried)) return { status: 'refused', message: `${await refusalOf(error as Error, targets.map((t) => t.id), by)}.${isWritten}` }
    }
    if (!isDone) return { status: 'ended-before', message: `One of these had been ended already, and nothing was changed.${isWritten}` }
    if (!approve) return { status: 'not-approved', message: `Nobody is there to approve it, so nothing was ended.${isWritten}` }
    let said: boolean | string | undefined
    // whoever cannot answer has not approved
    try { said = await approve({ entries, reason, ...(evidence ? { evidence } : {}), ...(taker ? { by: taker } : {}), ...(at ? { at } : {}) }) } catch { said = undefined }
    if (said !== true) return { status: 'not-approved', message: `${typeof said === 'string' && said ? said : said === false ? 'It was not approved' : 'Nobody answered whether it is right'}. Nothing was ended.${isWritten}` }
    const until = await memory.change((change) => (isAsRead(change) && endAll(change) ? change.entry(targets[0]!.id)!.validity!.end! : undefined)), isOne = targets.length === 1
    if (!until) return hasChanged()
    // what takes the place may begin on a day to come
    return { status: 'ended', message: until > now() ? `${isOne ? 'It holds' : 'They hold'} until ${dayOf(until)}, when the other begins, and can still be read after that.` : `${isOne ? 'It is' : 'They are'} history now, and can still be read.` }
  }

  return [
    {
      name: `${prefix}_remember`,
      description: `Remember one thing that a later conversation should know, such as a fact, a plan, a decision or a change: nothing is kept of this one but what is written so. Call it once for each thing. Returns its 'id' and, in 'mayReplace', the entries that hold now and that it may be a new version of, each with its 'id' and 'revision'. Writing replaces none of them. To replace one, call this again with the same `
        + 'content, and name it in \'supersedes\' with the \'revision\' you read and the \'reason\'; somebody else decides whether that is done. \'disputes\' and \'amends\' name entries that this one speaks against, or corrects in one point: they change nothing, and are told with both.',
      parameters: {
        type: 'object', required: ['content'], properties: {
          content: text('The fact, so that it is understood by itself: with names in the place of "she" or "it", and the day where that matters.'), headline: text('A line for it, where the content is long.'),
          ...(scopes ? { scope: text('Where it belongs, where that is not the usual place.') } : {}), ...(times ? { validFrom: text('Since when it holds, such as 2026-11-15.'), validTo: text('Until when it held.') } : {}),
          supersedes: { type: 'array', description: 'The entries it replaces, each as you read it.', items: { type: 'object', required: ['id', 'revision'], properties: { id: id('Its \'id\'.'), revision: id('Its \'revision\'.') } } },
          reason: text('Why it replaces them, as it was told. It goes with \'supersedes\', and is told to whoever finds the new one: what a later reader has to know before changing it back. Where nobody said why, say who changed it, and that no reason was given.'),
          evidence: text('What speaks for it, for whoever decides on \'supersedes\'. It is not kept: what a later reader needs belongs in the content.'),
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
        const said: MemoryWrite = { ...stated, taskKey, scope: (scopes ? asked.text('scope') : undefined) ?? scope, content, validFrom: asked.date('validFrom'), validTo: asked.date('validTo'), links, ifNew: { grade: 'associative', headline, metadata, note } }
        await areThere([...supersedes.map((t) => t.id), ...links.map((l) => l.to)])
        const write = await asOwn(said), { id: own } = await memory.remember(write), change: { message?: string } = supersedes.length > 0 ? await propose(supersedes, { by: own, reason: reason!, evidence, isNew: true }) : {}
        const others = candidates > 0 ? (await memory.findUpdates(write, candidates)).map((c) => c.item).filter((item) => item.id !== own && (!where || where({ ...item, content: item.content! }))) : []
        const known = (await read([own])).length > 0 ? { id: own, ...change } : { ...change, message: `${keptUnseen}${change.message ? ` ${change.message}` : ''}` }
        return { ...known, ...(candidates > 0 ? { mayReplace: others.map((item) => ({ id: item.id, revision: item.revision, by: item.by, day: dayOf(whenOf(item)), headline: item.headline })) } : {}) }
      }),
    },
    {
      name: `${prefix}_end`,
      description: 'Propose that an entry holds no longer: a promise was kept, something unsettled is settled, a plan was dropped. To remember that it is done does not end it. It is done only when somebody approves, and only while the entry is as you read it; else you are told why not. '
        + 'What is ended stays readable as history, with the reason.',
      parameters: {
        type: 'object', required: ['id', 'revision', 'reason'], properties: {
          id: id('The \'id\' of the entry.'), revision: id('Its \'revision\', as you read it.'), reason: text('Why it holds no longer.'), by: id('The \'id\' of the entry that took its place, where there is one.'),
          at: text('When it stopped holding, such as 2026-11-15; today\'s date is now, and it is no day to come. Left out, it is now, or with \'by\' when that one began.'), evidence: text('What speaks for it, for whoever decides.'),
        },
      },
      run: (given) => answered(async () => {
        const asked = new Given(given), own = asked.number('id') ?? NaN, revision = asked.number('revision') ?? NaN, reason = asked.needed('reason', 'why it holds no longer', longest)
        // today is now, and not when the day began: what is ended may have begun since. It is said as such, for with nothing said an entry gives way when that which took its place began
        const today = now(), at = asked.text('at') === dayOf(today) ? today : asked.date('at')
        if (Number.isNaN(own) || Number.isNaN(revision)) throw new Mistake('give the \'id\' and the \'revision\' of the entry, as you read them')
        if (at && at > today) throw new Mistake(`'at' is after today (${dayOf(today)}): say when it stopped holding, which has happened, or leave it out for now`)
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
