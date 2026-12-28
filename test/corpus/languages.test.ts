// What a corpus promises in every language: the same history, and questions that find what they are meant to find and nothing else.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { containsText, extractTerms, foldCase } from '../../src/core/text/search-terms.ts'
import { contentsOf, generateCorpus, gridShapes, idOf, languages, lexicons, queriesOf, writesOf, type CorpusQuery, type CorpusShape, type CorpusStep } from './corpus.ts'
import { isAttributeCue, liveTermsOf } from './lexicon.ts'

const foreign = languages.filter((language) => language !== 'english')
const startsWithAny = (name: string) => (content: string): boolean => idOf(content).startsWith(name)
/** The texts of the attributes, those of everything else, and the questions for them. */
function attributesOf(shape: Partial<CorpusShape>): { inside: string[]; outside: string[]; cues: CorpusQuery[] } {
  const steps = generateCorpus({ attributeCount: 3, ...shape }, 909), contents = contentsOf(steps), isInside = startsWithAny('attribute')
  const cues = queriesOf(steps).filter(({ text }) => isAttributeCue(lexicons[shape.language!], text))
  assert.ok(cues.length > 0)
  return { inside: contents.filter(isInside), outside: contents.filter((content) => !isInside(content)), cues }
}

for (const language of languages) {
  const texts = lexicons[language]

  test(`${language}: the probe for authoritative facts shares no telling word with them`, () => {
    const facts = contentsOf(generateCorpus({ authoritativeCount: 2, language }, 909)).filter(startsWithAny('authoritative'))
    assert.equal(facts.length, 2)
    const shared = new Set(liveTermsOf(texts.itemToken).map(foldCase)), telling = liveTermsOf(texts.unrelatedProbe).filter((term) => !shared.has(foldCase(term)))
    assert.ok(telling.length > 0)
    for (const term of telling) assert.ok(!facts.some((fact) => containsText(fact, term)), term)
  })

  test(`${language}: an entry that only its headline finds has the marker nowhere else`, () => {
    const writes = writesOf(generateCorpus({ headlineOnlyCount: 2, language }, 909)), marked = writes.filter(({ write }) => write.headline !== undefined)
    assert.equal(marked.length, 2)
    for (const { write } of marked) assert.ok(write.headline!.includes(texts.headlineMarker))
    assert.ok(!writes.some(({ write }) => write.content.includes(texts.headlineMarker)))
  })

  test(`${language}: the last question asks for exactly the entries that only their headline finds`, () => {
    const queries = queriesOf(generateCorpus({ headlineOnlyCount: 3, language }, 909)), probes = queries.filter(({ text }) => text === texts.headlineMarker)
    assert.deepEqual(probes.map(({ relevantIds }) => relevantIds), [['headline0', 'headline1', 'headline2']])
    assert.equal(probes[0], queries.at(-1))
  })

  test(`${language}: the word that all entries start with is searched for and is in unrelated ones`, () => {
    const steps = generateCorpus({ attributeCount: 3, language }, 909), asked = new Set(extractTerms(queriesOf(steps).find(({ text }) => text.includes('topic'))!.text)), carried = extractTerms(texts.itemToken).filter((term) => asked.has(term))
    assert.ok(carried.length > 0)
    const unrelated = contentsOf(steps).filter(startsWithAny('critical'))
    assert.ok(unrelated.length > 0)
    for (const term of carried) assert.ok(unrelated.some((content) => content.includes(term)), term)
  })

  test(`${language}: a discriminative cue shares no word with anything but the attributes`, () => {
    const { outside, cues } = attributesOf({ language })
    for (const term of new Set(cues.flatMap(({ text }) => liveTermsOf(text)))) assert.ok(!outside.some((content) => containsText(content, term)), term)
  })

  test(`${language}: a discriminative cue reaches exactly one attribute`, () => {
    const { inside, cues } = attributesOf({ language })
    assert.equal(inside.length, 3)
    // so without links two of the three answers are missed
    for (const { text } of cues) assert.equal(inside.filter((content) => liveTermsOf(text).some((term) => containsText(content, term))).length, 1, text)
  })

  test(`${language}: a cue of common words shares one with something else, and one with an attribute`, () => {
    const { inside, outside, cues } = attributesOf({ language, attributeCue: 'shares-common-tokens' }), isReached = (content: string) => liveTermsOf(cues[0]!.text).some((term) => containsText(content, term))
    assert.ok(outside.some(isReached))
    assert.ok(inside.some(isReached))
  })

  test(`${language}: a cue never contains the ID or the value it asks for`, () => {
    const { inside, cues } = attributesOf({ language })
    assert.equal(new Set(inside.map(idOf)).size, 3)
    for (const { text } of cues) for (const content of inside) assert.ok(!text.includes(idOf(content)) && !text.includes(texts.attributeValueOf(content)), text)
  })

  test(`${language}: the value of an attribute is read back as it was written`, () => {
    const values = attributesOf({ language }).inside.map((content) => texts.attributeValueOf(content))
    assert.deepEqual([...values].sort(), [...texts.attributeValues].sort())
  })

  test(`${language}: every attribute answers every cue`, () => {
    const { inside, cues } = attributesOf({ language }), ids = inside.map(idOf).sort()
    assert.equal(ids.length, 3)
    for (const { relevantIds } of cues) assert.deepEqual([...relevantIds].sort(), ids)
  })

  test(`${language}: a paraphrase shares no search term with what it means`, () => {
    assert.ok(texts.paraphrases.length > 0)
    for (const [statement, cue] of texts.paraphrases) {
      const terms = extractTerms(cue), stated = extractTerms(statement)
      assert.ok(terms.length > 0)
      assert.deepEqual(terms.filter((term) => stated.includes(term)), [], cue)
    }
  })

  const noise = (steps: readonly CorpusStep[]): string[] => contentsOf(steps).filter((content) => content.includes('noise'))

  test(`${language}: noise is templated unless the shape says otherwise`, () => assert.deepEqual(generateCorpus({ language }, 11), generateCorpus({ language, noiseKind: 'templated' }, 11)))

  test(`${language}: templated noise is much alike, and diverse noise isn't`, () => {
    const templated = noise(generateCorpus({ language, noiseDensity: 12 }, 5)), diverse = noise(generateCorpus({ language, noiseDensity: 12, noiseKind: 'diverse' }, 5))
    assert.ok(templated.length >= 2 && diverse.length >= 2)
    assert.ok(likeness(templated) > 0.5, `${likeness(templated)}`)
    assert.ok(likeness(diverse) < 0.2, `${likeness(diverse)}`)
  })

  test(`${language}: diverse noise answers nothing`, () => {
    assert.ok(!queriesOf(generateCorpus({ language, noiseKind: 'diverse' }, 3)).some(({ relevantIds }) => relevantIds.some((id) => id.startsWith('noise'))))
  })

  test(`${language}: all noise is diverse, up to the last entry`, () => {
    const end = texts.noise('PROBE', texts.fillers[0]!).split(' ').at(-1)!
    assert.deepEqual(noise(generateCorpus({ language, noiseDensity: 40, noiseKind: 'diverse' }, 9)).filter((content) => content.includes(end)), [])
  })

  test(`${language}: no entry that only lets time pass matches a question`, () => {
    for (const shape of gridShapes()) {
      const steps = generateCorpus({ ...shape, language }, 11), padding = contentsOf(steps).filter(startsWithAny('filler')).join('\n'), terms = new Set(queriesOf(steps).flatMap(({ text }) => extractTerms(text)))
      assert.ok(padding.length > 0)
      assert.ok(terms.size > 0)
      // within a word too, since a full-text index of three characters matches there
      for (const term of terms) assert.ok(!padding.includes(term), `'${term}' in noise ${shape.noiseDensity}, candidates ${shape.candidateCount}, reuse ${shape.reuseRatio}`)
    }
  })
}

for (const language of foreign) {
  test(`${language}: the history is the same as in English, step by step`, () => {
    const outline = (steps: readonly CorpusStep[]): string[] => steps.map((step) => (step.kind === 'write' ? `W:${idOf(step.write.content)}` : step.kind === 'query' ? `Q:${step.relevantIds}` : `E:${step.entryId}`))
    const shape = { attributeCount: 3, expandRatio: 2 }, english = generateCorpus(shape, 909), other = generateCorpus({ ...shape, language }, 909)
    assert.deepEqual(outline(other), outline(english))
    assert.notDeepEqual(other, english)
  })

  test(`${language}: a cue is searched for by runs of three characters`, () => {
    const terms = liveTermsOf(attributesOf({ language }).cues[0]!.text)
    assert.ok(terms.some((term) => term.length === 3 && [...term].some((char) => char > '\u2fff')), terms.join(' '))
  })
}

for (const language of foreign.filter((one) => !lexicons[one].hasSpaces)) {
  test(`${language}: a text is one run without spaces after its ID`, () => {
    for (const content of contentsOf(generateCorpus({ attributeCount: 3, language }, 909))) {
      const parts = content.split(' ')
      assert.equal(parts.length, 3, content)
      assert.ok(parts[2]!.length >= 3, content)
    }
  })
}

test('every language has as many fillers, so the draws stay in step', () => assert.equal(new Set(languages.map((language) => lexicons[language].fillers.length)).size, 1))

/** Mean share of the terms that two texts have in common, over all pairs. */
function likeness(texts: readonly string[]): number {
  const sets = texts.map((text) => new Set(extractTerms(text)))
  let total = 0, pairs = 0
  for (const [i, one] of sets.entries()) {
    for (const other of sets.slice(i + 1)) {
      const both = [...one].filter((term) => other.has(term)).length, all = one.size + other.size - both
      total += all === 0 ? 0 : both / all
      pairs++
    }
  }
  return pairs === 0 ? 0 : total / pairs
}
