import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  defaultLinking, isReservedKind, linkKinds, lookupLens, orderKinds, sequenceLinking, similarityLinking,
  subjectLinking, threadLinking, wanderLens, type SequenceLinkingOptions, type SimilarityLinkingOptions,
  type SubjectLinkingOptions, type ThreadLinkingOptions,
} from '../../src/index.ts'

test('edge names, adjacency pairs, lenses and built-in linking policies follow the public naming rules', () => {
  assert.equal(linkKinds.untyped, '')
  for (const [name, kind] of Object.entries(linkKinds)) {
    if (name === 'untyped') continue
    assert.match(kind, /^[a-z]+(-[a-z]+)*$/)
    assert.ok(isReservedKind(kind))
  }
  for (const kind of orderKinds) {
    const partner = kind.startsWith('precedes') ? kind.replace('precedes', 'follows') : kind.replace('follows', 'precedes')
    assert.ok(orderKinds.includes(partner))
    assert.notEqual(kind, partner)
  }
  for (const lens of Object.keys({ lookupLens, wanderLens })) assert.match(lens, /^[a-z]+Lens$/)
  const policies = [
    similarityLinking({} satisfies SimilarityLinkingOptions), subjectLinking({} satisfies SubjectLinkingOptions),
    sequenceLinking({} satisfies SequenceLinkingOptions), threadLinking({} satisfies ThreadLinkingOptions),
  ]
  assert.deepEqual(defaultLinking().map(p => p.kinds), policies.map(p => p.kinds))
})
