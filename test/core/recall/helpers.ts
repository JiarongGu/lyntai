// What the tests of recall are made with: short ways to write and ask, and parts that answer what a test tells them to.

import { graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import type { Embedder } from '../../../src/core/models.ts'
import {
  noAnnotation, noOpinion, nothingRelevant, perWrite, rankFusion, similarityLinking, subjectLinking, type Annotate, type Candidate, type Forgetting, type Linking, type Ranking, type Retention, type Salience, type SalienceContext,
  type VerificationCandidate, type Verify,
} from '../../../src/core/policies/index.ts'
import type { Grade, MemoryItem, MemoryQuery, MemoryRef, MemoryWrite } from '../../../src/core/records.ts'
import type { EntryStore, GraphNeighbour, GraphNode, GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { sqliteStores } from '../../../src/stores/sqlite/index.ts'
import { say } from '../engine-fakes.ts'

export { say }
export const ask = (query?: string, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', ...(query !== undefined && { query }), ...more })

export const sqliteGraph = (): EntryStore => sqliteStores(':memory:').graph
export const byWrites: GraphParts = { aging: [perWrite()] }
/** An engine that counts its age in writes. */
export const engineOver = (store: GraphStore = memoryGraph(), parts: GraphParts = {}, options?: GraphOptions, name = 'e'): GraphMemory => graphMemory(name, store, options, { ...byWrites, ...parts })

export const refOf = async (engine: GraphMemory, content: string, write?: Partial<MemoryWrite>): Promise<MemoryRef> => (await engine.remember(say(content, write))).reference
export const idOf = (reference: MemoryRef): number => Number(reference.id)
export const nodeAt = async (store: GraphStore, reference: MemoryRef): Promise<GraphNode> => (await store.get(reference.engine, idOf(reference)))!
export const neighboursOf = async (store: GraphStore, reference: MemoryRef, limitPerKind = 10): Promise<GraphNeighbour[]> => store.neighbours(reference.engine, 't', { ids: [idOf(reference)], limitPerKind })

export const headlines = ({ items }: { items: readonly MemoryItem[] }): string[] => items.map((item) => item.headline)
export const refs = ({ items }: { items: readonly MemoryItem[] }): MemoryRef[] => items.map((item) => item.reference)
/** The one item whose headline has this in it. */
export function itemWith({ items }: { items: readonly MemoryItem[] }, text: string): MemoryItem {
  const found = items.filter((item) => item.headline.includes(text))
  if (found.length !== 1) throw new Error(`${found.length} items have "${text}" in their headline`)
  return found[0]!
}
export const only = <T>(some: readonly T[]): T => {
  if (some.length !== 1) throw new Error(`there are ${some.length}, and not 1`)
  return some[0]!
}

// ——— parts ———

export const fixedSalience = (salience: number): Salience => ({ provenance: 2 ** 32, signals: () => ({ salience }) })
export function capturingSalience(): Salience & { writes: MemoryWrite[]; contexts: SalienceContext[] } {
  const writes: MemoryWrite[] = [], contexts: SalienceContext[] = []
  return { provenance: 2 ** 32, writes, contexts, signals(write, context) { writes.push(write); contexts.push(context); return {} } }
}

export const fixedRetention = (factor: number): Retention => ({ name: 'fixed', maxStabilityFactor: factor, stabilityFactor: () => factor })

/** A curve that is told by the stability it gives and by its bit. */
export const markedCurve = (initialStability: number, bit: number): Forgetting => ({
  initialStability, provenance: 2 ** bit, reinforce: (state) => state, candidateCutoff: () => Infinity, derivedGrade: () => undefined,
  retrievability: ({ age, stability }) => (age <= 0 ? 1 : Math.min(Math.max(2 ** (-age / Math.max(1e-9, stability)), 0), 1)),
})

/** Links by likeness and by subject, and not by the order of writing. */
export const withoutSequence = (): Linking[] => [similarityLinking(), subjectLinking()]
export const similarAbove = (minSimilarity: number): Linking[] => [similarityLinking({ minSimilarity }), subjectLinking()]

/** A ranking that keeps what it was last given. */
export function probe(inner: Ranking = rankFusion()): { ranking: Ranking; seen: Candidate[]; of(id: number): Candidate } {
  const seen: Candidate[] = []
  return {
    seen,
    ranking(candidates, context) { seen.splice(0, Infinity, ...candidates); return inner(candidates, context) },
    of: (id) => only(seen.filter((candidate) => candidate.node.id === id)),
  }
}

/** A judge that knows what answers which query, and has no opinion of any other. */
export function oracle(): { verify: Verify; teach(query: string, answers: readonly (string | MemoryRef)[]): void } {
  const known = new Map<string, Set<string>>()
  return {
    teach(query, answers) { known.set(query, new Set(answers.map((answer) => (typeof answer === 'string' ? answer : answer.id)))) },
    async verify({ query, candidates }) {
      const relevant = known.get(query)
      if (!relevant) return noOpinion
      const relevantIds = candidates.map(({ id }) => id).filter((id) => relevant.has(id))
      return relevantIds.length === 0 ? nothingRelevant : { relevantIds, judged: true }
    },
  }
}

/** A judge that keeps what it was last shown, and has no opinion. */
export function capturingJudge(): { verify: Verify; readonly last: { query: string; candidates: readonly VerificationCandidate[] } | undefined } {
  let last: Parameters<Verify>[0] | undefined
  return { get last() { return last }, async verify(request) { last = request; return noOpinion } }
}

/** An annotator with a table of subjects by content. `contextSizes` says how many recent entries each call was shown. */
export function annotatorOf(subjects: Record<string, string[]>, grade?: Grade): { annotate: Annotate; readonly calls: number; contextSizes: number[] } {
  const contextSizes: number[] = []
  return {
    contextSizes,
    get calls() { return contextSizes.length },
    async annotate({ write: { content }, recent }) {
      contextSizes.push(recent.length)
      return Object.hasOwn(subjects, content) ? { subjects: subjects[content]!, ...(grade && { grade }) } : noAnnotation
    },
  }
}

export const brokenEmbedder: Embedder = { model: 'broken', embed: async () => { throw new Error('embedding endpoint is down') } }
