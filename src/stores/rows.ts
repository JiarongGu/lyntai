// Map the shared SQL aliases to lower camel case and materialize timestamps as Dates in the driver.
import type { Provenance } from '../core/provenance.ts'
import { metadataFromJson } from '../core/keys.ts'
import { signalsFromJson } from '../core/signals.ts'
import type { GraphLink, GraphNode, Review } from '../core/store.ts'

export interface MemoryNodeRow {
  id: number
  engine: string
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: number
  createdAt: Date
  recallCount: number
  stability: number
  difficulty: number
  age: number
  metadata?: string | null
  signals?: string | null
  degree: number
  strength: number
  strengthAge: number
  strengthOrdinalAge: number
  strengthVolumeAge: number
  strengthenedAt?: Date | null
  ordinalAge: number
  volumeAge: number
  encodingAt: Date
  provenanceRetrievability: Provenance
  provenanceSalience: Provenance
  validFrom?: Date | null
  validTo?: Date | null
  supersededBy?: number | null
  supersededAt?: Date | null
  endedReason?: string | null
  revision: number
  recheck?: string | null
  confirmedAt?: Date | null
  occurrence?: string | null
  matched?: boolean | null
}

export interface MemoryEdgeRow {
  edgeFrom: number
  edgeKind: string
  edgeWeight: number
  edgeAge: number
  edgeOrdinalAge: number
  edgeVolumeAge: number
  edgeStrengthenedAt?: Date | null
}

export interface MemoryLinkRow {
  fromId: number
  toId: number
  kind: string
  weight: number
  age: number
  ordinalAge: number
  volumeAge: number
  strengthenedAt: Date
  connects: number
}

export interface MemoryPositionRow {
  position: number
  ordinal: number
  chars: number
  encodedAt: Date
}

export interface MemoryReviewRow {
  id: number
  engine: string
  nodeId: number
  batchId: string
  createdAt: Date
  preAge: number
  preStability: number
  preDifficulty: number
  preStrength: number
  preStrengthAge: number
  reviewGrade?: number | null
  postStability: number
  postDifficulty: number
  provenanceRetrievability: Provenance
}

export interface EndStateRow {
  revision: number
  endedReason?: string | null
  confirmedAt?: Date | null
  supersededBy?: number | null
  successorLives: number
}

export interface TypedLinkRow {
  fromId: number
  toId: number
  kind: string
}

const days = (head: Date, time?: Date | null): number => time ? (head.getTime() - time.getTime()) / 86_400_000 : 0

/** Read an unranked graph node. The query that selected it decides the match and relevance. */
export function nodeFromRow(row: MemoryNodeRow, encodedAt: Date): GraphNode {
  const {
    id, engine, taskKey, scope, headline, content, createdAt, recallCount, stability, difficulty, age, degree, strength,
    strengthAge, provenanceRetrievability, provenanceSalience, revision,
  } = row
  const node: GraphNode = {
    id, engine, taskKey, scope, headline, content, grade: row.grade === 2 ? 'authoritative' : 'associative',
    createdAt, recallCount, stability, difficulty, age, relevance: 0, degree, strength, strengthAge,
    ages: { ordinal: row.ordinalAge, volume: row.volumeAge, elapsedDays: days(encodedAt, row.encodingAt) },
    strengthAges: { ordinal: row.strengthOrdinalAge, volume: row.strengthVolumeAge, elapsedDays: days(encodedAt, row.strengthenedAt) },
    signals: signalsFromJson(row.signals), provenanceRetrievability, provenanceSalience, revision,
  }
  const metadata = metadataFromJson(row.metadata)
  if (metadata) node.metadata = metadata
  if (row.validFrom != null) node.validFrom = row.validFrom
  if (row.validTo != null) node.validTo = row.validTo
  if (row.supersededBy != null) node.supersededBy = row.supersededBy
  if (row.supersededAt != null) node.supersededAt = row.supersededAt
  if (row.endedReason != null) node.endedReason = row.endedReason
  if (row.recheck != null) node.recheck = row.recheck
  if (row.confirmedAt != null) node.confirmedAt = row.confirmedAt
  if (row.occurrence != null) node.occurrence = row.occurrence
  return node
}

/** Convert a stored edge, measuring elapsed age in days from the graph's encoding clock. */
export function linkFromRow(row: MemoryLinkRow, encodedAt: Date): GraphLink {
  const { fromId: from, toId: to, kind, weight, age, ordinalAge: ordinal, volumeAge: volume } = row
  return { from, to, kind, weight, age, ages: { ordinal, volume, elapsedDays: days(encodedAt, row.strengthenedAt) }, connects: row.connects !== 0 }
}

/** The driver supplies the nullable verdict separately. */
export function reviewFromRow(row: MemoryReviewRow, verified?: boolean | null): Review {
  const { reviewGrade, ...values } = row
  return { ...values, ...(reviewGrade != null && { reviewGrade }), ...(verified != null && { verified }) }
}
