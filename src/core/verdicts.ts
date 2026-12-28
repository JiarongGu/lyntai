// What a judge says of the best that was found, and what that does to the order.

import { isStopped, type Cancel, type Log } from './models.ts'
import { noOpinion, type Ranked, type Verification, type Verify } from './policies/contracts.ts'

const idOf = ({ candidate }: Ranked): string => String(candidate.node.id)

/** A judge that fails has no opinion, and the recall goes on without one. */
export async function askVerdict(verify: Verify | undefined, query: string, shown: readonly Ranked[], log: Log, engine: string, cancel?: Cancel): Promise<Verification> {
  if (!verify) return noOpinion
  try {
    const candidates = shown.map((ranked) => ({ id: idOf(ranked), headline: ranked.candidate.node.headline, relevance: ranked.candidate.node.relevance, content: ranked.candidate.node.content }))
    return await verify({ query, candidates }, cancel) ?? noOpinion
  } catch (error) {
    if (isStopped(cancel)) throw error
    log({ level: 'warning', message: `memory verification failed for ${engine}; reinforcing what was returned`, error })
    return noOpinion
  }
}

/** Rank offset of both votes, the one that `rankFusion` has by default. */
const k = 60

/** `partition` puts what answers first, each part in the order it had. `fuse` adds a vote for the place there to one for the place before. */
export function applyVerdict(ordinary: Ranked[], verdict: Verification, combination: 'partition' | 'fuse'): Ranked[] {
  if (!verdict.judged || verdict.relevantIds.length === 0) return ordinary
  const relevant = new Set(verdict.relevantIds), answers = (ranked: Ranked) => relevant.has(idOf(ranked))
  const promoted = [...ordinary.filter(answers), ...ordinary.filter((ranked) => !answers(ranked))]
  if (combination === 'partition') return promoted
  const place = new Map(promoted.map((ranked, i) => [ranked.candidate.node.id, i + 1]))
  return ordinary.map((ranked, i) => ({ ranked, score: 1 / (k + i + 1) + 1 / (k + place.get(ranked.candidate.node.id)!) })).sort((a, b) => b.score - a.score).map(({ ranked }) => ranked)
}
