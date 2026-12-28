// The engines of an application by their names, one that is ready to use, and a look at what was put together and can never run.

import { CompositeMemory, compositeMemory, type CompositeOptions } from './composite.ts'
import { CuratedMemory } from './curated.ts'
import type { MemoryEngine } from './engine.ts'
import { ArgumentError, ArgumentRangeError } from './errors.ts'
import { GraphMemory, graphMemory, type GraphOptions, type GraphParts } from './graph/engine.ts'
import { LexicalMemory, lexicalMemory } from './lexical.ts'
import { warn, type Log } from './models.ts'
import { onlyKnown } from './options.ts'
import type { Annotate, Verify } from './policies/contracts.ts'
import { salienceRetention } from './policies/retention.ts'
import type { Grade } from './records.ts'
import { SemanticMemoryEngine } from './semantic.ts'
import type { GraphStore } from './store.ts'
import type { WordStore } from './stores.ts'
import { isBlank } from './text/search-terms.ts'

// ——— what can never run ———

export type WiringProblem = 'unwritable-member' | 'embeds-without-semantic-seeding' | 'annotates-without-subject-seeding' | 'verification-unconsulted' | 'annotation-unconsulted' | 'pinned-vector-provider-without-index'

export interface WiringFinding {
  problem: WiringProblem
  /** Absent for what concerns all engines together. */
  engine?: string
  message: string
}

/** A judge and an annotator that the application has, whether or not an engine was given them. */
export interface Offered {
  verify?: Verify
  annotate?: Annotate
}

const membersOf = (engine: MemoryEngine): MemoryEngine[] => (engine instanceof CompositeMemory ? engine.members.flatMap(membersOf) : [engine])

/**
 * Parts that are there and do nothing, of which no error tells and only the answers are worse. Reports what is certain: an engine of
 * your own may ask a judge, so with one among them nothing is said of a judge that no other asks.
 */
export function inspectWiring(engines: readonly MemoryEngine[], { verify, annotate }: Offered = {}): WiringFinding[] {
  const findings = engines.filter((engine) => engine instanceof CompositeMemory).flatMap(unwritable), all = engines.flatMap(membersOf)
  for (const member of all) {
    if (!(member instanceof GraphMemory)) continue
    if (member.pinsWithoutIndex) {
      findings.push({
        problem: 'pinned-vector-provider-without-index', engine: member.name,
        message: `Graph member '${member.name}' specifies vectorProviderId but has no vector store. Supply vectors to index writes.`,
      })
    }
    if (member.embedsWithoutSeeding) {
      findings.push({
        problem: 'embeds-without-semantic-seeding', engine: member.name,
        message: `graph member '${member.name}' has an embedder and vectors but no seed source of kind 'semantic' — every write is embedded, for novelty and similarity linking, and no recall considers those neighbours. Add semanticSeeds() to its \`seeds\`, or leave out the embedder; as wired you pay an embedding per write for nothing a recall reads. If you HAVE your own vector channel, declare its \`kind\` — this asks a channel's role, not its name.`,
      })
    }
    if (member.recordsSubjectsWithoutSeeding) {
      findings.push({
        problem: 'annotates-without-subject-seeding', engine: member.name,
        message: `graph member '${member.name}' has an annotator but no seed source of kind 'subject' — every write pays a model call to record what the fact is about, and no recall can reach an entry through a subject. Add subjectSeeds() to its \`seeds\`, or drop the annotator; as wired the subjects are readable only by the write path's own linking. If you HAVE your own subject channel, declare its \`kind\` — this asks a channel's role, not its name.`,
      })
    }
  }
  if (!all.every((member) => member instanceof LexicalMemory || member instanceof SemanticMemoryEngine || member instanceof CuratedMemory)) return findings
  if (verify) {
    findings.push({
      problem: 'verification-unconsulted',
      message: 'there is a `verify` and no engine consults one — only a graph member (graphMemory) asks a judge which candidates answered. Add one, or drop it; as wired, the judge never runs and a recall leaves `answered` out, which is exactly what it does when there is no judge at all.',
    })
  }
  if (annotate) {
    findings.push({
      problem: 'annotation-unconsulted',
      message: 'there is an `annotate` and no engine consults one — only a graph member (graphMemory) annotates what a written fact is about. Add one, or drop it; as wired, nothing is annotated and no subject links are written.',
    })
  }
  return findings
}

/** Members that no write can reach, since each grade they hold goes to one before them. */
function unwritable({ name, members, writeRouting }: CompositeMemory): WiringFinding[] {
  if (writeRouting !== 'first-capable') return []
  const findings: WiringFinding[] = [], taken = new Set<Grade>()
  // the first of them gets every write that states no grade
  for (const [i, { name: engine, supported }] of members.filter((member) => member.supported.length > 0).entries()) {
    if (i > 0 && supported.every((grade) => taken.has(grade))) {
      findings.push({
        problem: 'unwritable-member', engine,
        message: `member '${engine}' of engine '${name}' can never receive a write: every grade it supports (${supported.join(', ')}) is already taken by an earlier member, and this blend routes each write to the FIRST capable member. Set \`writeRouting\` to 'every-capable' to write to every capable member, reorder the members, or fill this one through its own store.`,
      })
    }
    for (const grade of supported) taken.add(grade)
  }
  return findings
}

// ——— by name ———

export interface MemoryEnginesOptions extends Offered {
  /** Throw if anything was found that can never run. Defaults to false. */
  strict?: boolean
  /** Told of everything found. Defaults to a process warning. */
  log?: Log
}

export interface MemoryEngines {
  /**
   * The engine or the member of this name. Without a name, the one named `'default'`, or the only one there is. Throws if there is
   * none.
   */
  get(name?: string): MemoryEngine
  find(name: string): MemoryEngine | undefined
  readonly names: readonly string[]
  /** What was put together and can never run, as `inspectWiring` finds it. */
  readonly findings: readonly WiringFinding[]
}

/** The engines of an application, with their members, by name. Throws if two have the same one. */
export function memoryEngines(engines: Iterable<MemoryEngine>, options: MemoryEnginesOptions = {}): MemoryEngines {
  onlyKnown('memoryEngines', options, ['strict', 'log', 'verify', 'annotate'] satisfies (keyof MemoryEnginesOptions)[])
  const { strict = false, log = warn, ...offered } = options, all = [...engines], findings = inspectWiring(all, offered), named = new Map<string, MemoryEngine>()
  for (const { message } of findings) log({ level: 'warning', message: `memory wiring: ${message}` })
  if (strict && findings.length > 0) throw new Error(`Memory wiring is strict and found ${findings.length} problem(s):\n- ${findings.map(({ message }) => message).join('\n- ')}`)

  const add = (engine: MemoryEngine): void => {
    if (named.has(engine.name)) throw new Error(`Two memory engines are named '${engine.name}'. Names must be unique — an engine is addressed by name, so a duplicate makes one of them unreachable.`)
    named.set(engine.name, engine)
    if (engine instanceof CompositeMemory) for (const member of engine.members) add(member)
  }
  for (const engine of all) add(engine)
  const names = [...named.keys()]

  return {
    names,
    findings,
    find: (name) => named.get(name),
    get(name) {
      if (name === undefined) {
        const engine = named.get('default') ?? (all.length === 1 ? all[0] : undefined)
        if (engine) return engine
        throw new ArgumentRangeError(all.length === 0 ? 'There is no memory engine. Pass one to `memoryEngines`.' : `No engine named 'default', and there are ${all.length} — ask for one by name. There are: ${names.join(', ')}.`)
      }
      const engine = named.get(name)
      if (!engine) throw new ArgumentRangeError(`No memory engine named '${name}'. There are: ${names.join(', ')}.`)
      return engine
    },
  }
}

// ——— ready to use ———

/**
 * The parts that `defaultMemory` gives its graph engine beside the engine's own defaults: what is out of the ordinary is kept for
 * longer. Give them to a `graphMemory` that is a member of your own composite to have the same.
 */
export const defaultParts = (): GraphParts => ({ retention: [salienceRetention()] })

export interface DefaultMemoryOptions extends CompositeOptions {
  /** Defaults to `'default'`, the one that `memoryEngines` returns when no name is asked for. */
  name?: string
  /** Used if it is there: entries fade, and are linked with one another. */
  graph?: GraphStore
  /** Used if there is no `graph`: texts found by their words. */
  words?: WordStore
  /** For the graph engine. */
  options?: GraphOptions
  /** For the graph engine, in place of `defaultParts`. A `verify` or an `annotate` without a `graph` is told of, for nothing would run it. */
  parts?: GraphParts
}

/** An engine over the best store there is. Its one member is named `<name>/memory`, and references name that. */
export function defaultMemory(given: DefaultMemoryOptions): CompositeMemory {
  onlyKnown('defaultMemory', given, ['name', 'graph', 'words', 'options', 'parts', 'writeRouting', 'views', 'removes', 'log'] satisfies (keyof DefaultMemoryOptions)[])
  const { name = 'default', graph, words, options, parts = {}, ...composite } = given, { log } = composite, member = `${name}/memory`
  if (isBlank(name)) throw new ArgumentError('`defaultMemory` needs a name that isn\'t blank.')
  if (!graph && !words) throw new Error('A memory engine needs a store to keep its entries in. Pass `graph` or `words` to `defaultMemory`.')
  if (graph && parts.seeds?.length === 0) throw new ArgumentError(`No seed source selected for '${member}'. Omit seeds to use the defaults.`)
  const engine = compositeMemory(name, [graph ? graphMemory(member, graph, options, { ...(log && { log }), ...parts, retention: parts.retention ?? defaultParts().retention }) : lexicalMemory(member, words!, { log })], composite)
  for (const { message } of inspectWiring([engine], parts)) (log ?? parts.log ?? warn)({ level: 'warning', message: `memory wiring: ${message}` })
  return engine
}
