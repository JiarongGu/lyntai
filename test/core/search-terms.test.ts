// How a query is split into terms, and the SQL that is made of them.

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  containsText, extractTerms, foldCase, ftsQuery, hasShortSpacelessTerms, isBlank, likeClause, likeContains, likeEscape, likeStartsWith, matchCount, maxTerms, minimumTermLength, profileOf, scriptProfiles, substringTerms, trim, wordsOf,
} from '../../src/core/text/search-terms.ts'

/** Distinct ideographs in a row. */
const ideographs = (count: number): string => Array.from({ length: count }, (_, i) => String.fromCharCode(0x4e00 + i)).join('')

// ——— scripts without spaces ———

test('an emoji inside a Chinese run is never cut in half', () => {
  const terms = substringTerms('我今天很开心😀你好吗')
  assert.ok(terms.some((term) => term.includes('😀')))
  assert.ok(terms.every((term) => term.isWellFormed() && Array.from(term).length >= 2), terms.join(' '))
})

for (const text of ['ひらがなのぶんしょう', 'カタカナノブンショウ']) test(`a Japanese run of one script becomes runs of three: ${text}`, () => {
  const terms = extractTerms(text)
  assert.equal(terms.length, text.length - 2)
  assert.equal(terms[0], text.slice(0, 3))
  assert.ok(terms.every((term) => term.length === 3))
})

test('a word of kanji and kana is split where the script changes', () => {
  assert.deepEqual(extractTerms('日本語の文章です'), ['日本語'])
  assert.ok(substringTerms('日本語の文章です').includes('文章'))
})

test('short terms survive when every word is too short for the index', () => {
  assert.deepEqual(extractTerms('配偶 客户'), [])
  assert.equal(hasShortSpacelessTerms('配偶 客户'), true)
  assert.deepEqual(substringTerms('配偶 客户'), ['配偶', '客户'])
  assert.ok(substringTerms('配偶 叫什么名字').includes('配偶'))
  assert.ok(substringTerms('配偶 客户').includes('配偶'))
})

test('a single word that is too short for the index yields itself', () => {
  assert.deepEqual(substringTerms('配偶'), ['配偶'])
  assert.deepEqual(extractTerms('配偶'), [])
})

test('an English query gains no short terms', () => {
  assert.equal(hasShortSpacelessTerms('what is the spouse called'), false)
  assert.deepEqual(substringTerms('what is the spouse called'), extractTerms('what is the spouse called'))
})

test('Korean becomes runs of three', () => assert.deepEqual(extractTerms('한국어문장'), ['한국어', '국어문', '어문장']))

test('an English word stays whole', () => {
  assert.deepEqual(extractTerms('concatenate'), ['concatenate'])
  assert.deepEqual(extractTerms('deploy pipeline'), ['deploy', 'pipeline'])
})

test('a word that mixes scripts is split into runs of one script', () => {
  assert.deepEqual(extractTerms('部署key'), ['key'])
  const mixed = extractTerms('我今天deploy了')
  assert.ok(mixed.includes('我今天'))
  assert.ok(mixed.includes('deploy'))
  assert.ok(!mixed.some((term) => ['天de', 'dep', 'epl'].includes(term)))
})

// ——— script profiles ———

for (const [token, expected] of [['deploy', 'spaced'], ['配偶是爱丽丝', 'han'], ['ひらがな', 'kana'], ['배우자는', 'hangul'], ['私の配偶者', 'han']] as const) {
  test(`the profile of a text is that of its first run: ${token}`, () => assert.equal(profileOf(token).name, expected))
}

for (const [text, profile] of [['ภาษาไทย', 'thai'], ['ພາສາລາວ', 'lao'], ['ភាសាខ្មែរ', 'khmer'], ['မြန်မာဘာသာ', 'myanmar'], ['བོད་སྐད་', 'tibetan']] as const) test(`a script without spaces beyond Chinese becomes runs of three: ${profile}`, () => {
  assert.equal(profileOf(text).name, profile)
  const terms = extractTerms(text)
  assert.ok(terms.length > 0)
  assert.ok(terms.every((term) => term.length === 3))
  assert.ok(!terms.includes(text))
})

test('a digit does not split a run', () => {
  for (const text of ['第3轮', '重复0', 'attribute0']) assert.deepEqual(extractTerms(text), [text])
})

test('every profile asks the index for at least three characters', () => {
  assert.ok(scriptProfiles.length > 0)
  for (const profile of scriptProfiles) assert.ok(profile.indexGramLength >= minimumTermLength, profile.name)
})

test('a run for a substring search is shorter than one for the index, or there is none', () => {
  for (const { name, substringGramLength: short, indexGramLength } of scriptProfiles) assert.ok(short === 0 || short < indexGramLength, name)
})

test('a script with spaces is not split into runs', () => {
  assert.equal(profileOf('concatenate').expandsIntoGrams, false)
  assert.equal(profileOf('concatenate'), scriptProfiles[0])
})

// ——— bounds ———

test('a long run without spaces is capped', () => {
  const terms = extractTerms(ideographs(400))
  assert.equal(terms.length, maxTerms)
  assert.equal(new Set(terms).size, terms.length)
})

test('a long run without spaces is read to its end', () => {
  const run = ideographs(60)
  assert.ok(extractTerms(run).includes(run.slice(-3)))
  assert.ok(substringTerms(run).includes(run.slice(-2)))
})

test('a term comes once, whatever its case', () => {
  assert.deepEqual(extractTerms('deploy Deploy DEPLOY'), ['deploy'])
  assert.deepEqual(extractTerms('一一一一一'), ['一一一'])
})

for (const raw of ['ab', '配偶', '  ', '', undefined]) test(`nothing long enough yields no terms: ${JSON.stringify(raw)}`, () => assert.deepEqual(extractTerms(raw), []))

for (const [raw, expected] of [
  ['Who is the spouse?', ['Who', 'the', 'spouse']],
  ['"quoted" (bracketed), done.', ['quoted', 'bracketed', 'done']],
  ['¿qué? ¡hola!', ['qué', 'hola']],
  ['...leading and trailing...', ['leading', 'and', 'trailing']],
] as const) test(`punctuation at either end of a word is trimmed: ${raw}`, () => assert.deepEqual(extractTerms(raw), expected))

for (const [raw, expected] of [['don\'t', 'don\'t'], ['C++', 'C++'], ['C++?', 'C++'], ['$100', '$100'], ['a/b-c', 'a/b-c']] as const) {
  test(`a mark inside a word and a symbol at its edge stay: ${raw}`, () => assert.deepEqual(extractTerms(raw), [expected]))
}

for (const raw of ['ok??', '!!!', '...', '?? !!']) test(`the length is checked after trimming: ${raw}`, () => assert.deepEqual(extractTerms(raw), []))

test('the length of a word is counted in characters and not in UTF-16 units', () => {
  assert.deepEqual(extractTerms('\u{1F600}\u{1F600}'), [])
  assert.deepEqual(extractTerms('\u{1F600}\u{1F600}\u{1F600}'), ['\u{1F600}\u{1F600}\u{1F600}'])
})

test('a NUL in a query splits it as a space does', () => {
  assert.deepEqual(extractTerms('alpha\0beta'), ['alpha', 'beta'])
  assert.deepEqual(substringTerms('alpha\0beta'), ['alpha', 'beta'])
  assert.deepEqual(extractTerms('\0\0'), [])
})

// everyday words with nothing in common
for (const [script, words] of Object.entries({
  han: ['人民医院', '电子邮件', '高速公路', '手机号码', '春夏秋冬', '东南西北', '学习方法', '交通规则'],
  thai: ['ตลาด', 'หนังสือ', 'โรงเรียน', 'รถไฟ', 'อาหาร', 'โรงพยาบาล', 'แม่น้ำ', 'ภูเขา'],
  lao: ['ຕະຫຼາດ', 'ປຶ້ມ', 'ໂຮງຮຽນ', 'ລົດໄຟ', 'ອາຫານ', 'ໂຮງໝໍ', 'ແມ່ນ້ຳ', 'ພູເຂົາ'],
  khmer: ['ផ្សារ', 'សៀវភៅ', 'សាលារៀន', 'រថភ្លើង', 'អាហារ', 'មន្ទីរពេទ្យ', 'ទន្លេ', 'ភ្នំ'],
  myanmar: ['ဈေး', 'စာအုပ်', 'ကျောင်း', 'ရထား', 'အစား', 'ဆေးရုံ', 'မြစ်', 'တောင်'],
  tibetan: ['དཔེ་ཆ', 'སློབ་གྲྭ', 'མེ་འཁོར', 'ཁ་ལག', 'སྨན་ཁང', 'གཙང་པོ', 'རི་བོ', 'ཚོང་ཁང'],
})) test(`three characters tell unrelated words apart in every script without spaces: ${script}`, () => {
  const sets = words.map((word) => new Set(extractTerms(word))).filter((set) => set.size > 0)
  assert.ok(sets.length >= words.length - 1, `${words.length - sets.length} of ${words.length} words have no terms`)
  const pairs = sets.flatMap((one, i) => sets.slice(i + 1).map((other) => [...one].some((term) => other.has(term))))
  assert.ok(pairs.filter(Boolean).length / pairs.length <= 0.5)
})

// ——— LIKE ———

test('a clause has one test and one point per term', () => {
  const clause = likeClause('deploy pipeline', 'content')
  assert.equal(clause.termCount, 2)
  assert.ok(clause.predicate.includes(' OR '))
  assert.ok(clause.matchCount.includes(' + '))
  assert.ok(clause.predicate.includes('content LIKE @kw0'))
  assert.ok(clause.predicate.includes('content LIKE @kw1'))
  assert.deepEqual(clause.parameters, { kw0: '%deploy%', kw1: '%pipeline%' })
})

test('a clause takes the operator and the prefix', () => {
  const clause = likeClause('deploy', 'n.content', { op: 'ILIKE', prefix: 'q' })
  assert.ok(clause.predicate.includes('n.content ILIKE @q0'))
  assert.deepEqual(Object.keys(clause.parameters), ['q0'])
})

test('a term matches in any of several columns, with one parameter for all', () => {
  assert.deepEqual(likeClause('deploy', ['c', 'h']), {
    predicate: '((c LIKE @kw0 ESCAPE \'\\\' OR h LIKE @kw0 ESCAPE \'\\\'))', matchCount: '(CASE WHEN (c LIKE @kw0 ESCAPE \'\\\' OR h LIKE @kw0 ESCAPE \'\\\') THEN 1 ELSE 0 END)', termCount: 1, parameters: { kw0: '%deploy%' },
  })
  assert.throws(() => likeClause('deploy', []), /At least one column/)
})

test('a clause escapes the wildcards of a user\'s text', () => {
  const clause = likeClause('100%_off', 'content')
  assert.deepEqual(Object.values(clause.parameters), ['%100\\%\\_off%'])
  assert.ok(clause.predicate.includes('ESCAPE \'\\\''))
})

test('a clause falls back to the whole query when it is too short for terms', () => {
  const clause = likeClause('配偶', 'content')
  assert.equal(clause.termCount, 1)
  assert.deepEqual(Object.values(clause.parameters), ['%配偶%'])
})

test('a clause has terms of two characters for a script without spaces', () => {
  const patterns = Object.values(likeClause('我的配偶叫什么名字', 'content').parameters)
  assert.ok(patterns.includes('%配偶%'))
  assert.ok(patterns.includes('%我的配%'))
  assert.ok(!Object.values(likeClause('我的配偶叫什么名字', 'content', { includeShortTerms: false }).parameters).includes('%配偶%'))
})

test('a clause has no terms of two characters for English', () => assert.deepEqual(Object.values(likeClause('deploy pipeline', 'content').parameters), ['%deploy%', '%pipeline%']))

test('the whole query in a clause has no NUL', () => {
  for (const pattern of Object.values(likeClause('a\0b', 'content').parameters)) assert.ok(!pattern.includes('\0'))
})

test('a pattern is wrapped and trimmed', () => assert.equal(likeContains('  hello  '), '%hello%'))

for (const [input, expected] of [['50%', '50\\%'], ['a_b', 'a\\_b'], ['c:\\path', 'c:\\\\path'], ['plain', 'plain']] as const) test(`wildcards are escaped: ${input}`, () => assert.equal(likeEscape(input), expected))

test('a pattern escapes what is within its own wildcards', () => {
  assert.equal(likeContains('100% sure'), '%100\\% sure%')
  assert.equal(likeStartsWith(' 100%'), ' 100\\%%')
})

// ——— a very long query ———

const longQuery = (count: number): string => Array.from({ length: count }, (_, i) => `word${String(i).padStart(5, '0')}`).join(' ')

test('a query yields a bounded number of terms and keeps the first', () => {
  const terms = extractTerms(longQuery(5000))
  assert.equal(terms.length, maxTerms)
  assert.equal(substringTerms(longQuery(5000)).length, maxTerms)
  assert.equal(terms[0], 'word00000')
})

for (const count of [1500, 5000]) test(`the clause of a query of ${count} words runs on SQLite`, () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE m (id INTEGER PRIMARY KEY, content TEXT); INSERT INTO m (content) VALUES (\'the first word00000 and word00001\')')
    const { predicate, matchCount: matches, parameters } = likeClause(longQuery(count), 'm.content')
    assert.equal(db.prepare(`SELECT m.id FROM m WHERE ${predicate} ORDER BY ${matches} DESC`).all(parameters).length, 1)
  } finally { db.close() }
})

// ——— FTS5 ———

test('short words are left out of an expression', () => assert.equal(ftsQuery('ab hello to'), '"hello"'))

test('terms are quoted and joined with OR', () => assert.equal(ftsQuery('abc defg'), '"abc" OR "defg"'))

test('quoting takes the meaning from special characters', () => {
  assert.equal(ftsQuery('he"llo'), '"he""llo"')
  assert.equal(ftsQuery('a-b*c'), '"a-b*c"')
  assert.equal(ftsQuery('col:umn'), '"col:umn"')
})

test('there is no expression when all words are short', () => {
  for (const raw of ['a bb c', '   ', undefined, '灵台']) assert.equal(ftsQuery(raw), undefined)
})

test('a Chinese word of three characters is kept', () => assert.equal(ftsQuery('灵台上'), '"灵台上"'))

test('a Chinese phrase becomes runs of three and not one exact phrase', () => {
  const built = ftsQuery('配偶是爱丽丝')!
  for (const part of [' OR ', '"配偶是"', '"是爱丽"', '"爱丽丝"']) assert.ok(built.includes(part), part)
})

const quoted = (built: string | undefined): string[] => built!.split(' OR ').map((term) => term.replaceAll('"', ''))

test('a Chinese query that overlaps a text in part has a term that the text contains', () => {
  const stored = '我的配偶是爱丽丝'
  assert.ok(!stored.includes('爱丽丝是谁'))
  assert.ok(quoted(ftsQuery('爱丽丝是谁')).some((term) => stored.includes(term)))
})

test('an overlap of two Chinese characters is too short for the index', () => assert.ok(!quoted(ftsQuery('配偶叫什么')).some((term) => '我的配偶是爱丽丝'.includes(term))))

test('a query of two scripts keeps English words and splits Chinese ones', () => {
  const built = ftsQuery('deploy 部署管道')!
  for (const part of ['"deploy"', '"部署管"', '"署管道"']) assert.ok(built.includes(part), part)
})

// ——— matching in this process ———

test('a term counts once however many texts contain it, and the whole query stands in for no terms', () => {
  assert.equal(matchCount('Deploy the PIPELINE', ['deploy', 'pipeline', 'absent']), 2)
  assert.equal(matchCount(['deploy', undefined, 'deploy pipeline'], ['deploy', 'pipeline']), 2)
  assert.equal(matchCount('my 配偶', [], ' 配偶 '), 1)
  assert.equal(matchCount(['', 'my 配偶'], [], '配偶'), 1)
  assert.equal(matchCount('anything', [], '  '), 0)
  assert.equal(matchCount('anything', []), 0)
  assert.equal(matchCount(undefined, ['deploy']), 0)
})

test('case is compared letter for letter, so that nothing changes its length', () => {
  assert.equal(foldCase('Straße ŉ ᾳ ı ſ'), 'STRAßE ŉ ᾼ ı ſ')
  assert.equal(containsText('Straße', 'STRASSE'), false)
  assert.equal(containsText('ΟΔΟΣ', 'οδος'), true)
  assert.equal(containsText('kapı', 'KAPI'), false)
})

test('a space is what .NET takes for one', () => {
  assert.equal(isBlank('\u0085\u3000\u00a0\t'), true)
  assert.equal(isBlank('\ufeff'), false)
  assert.equal(isBlank(undefined), true)
  assert.equal(trim('\u0085 a\ufeff\u2028'), 'a\ufeff')
  assert.deepEqual(wordsOf(' a\u0085b\0c '), ['a', 'b', 'c'])
})
