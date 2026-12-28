// From the checkout run node test/check-port.ts with the reference tests/Lyntai.Tests directory.
// Check the inventory and execute the Node tests. The assertions behind each link still need human review.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { run } from 'node:test'

const reference = process.argv[2]
if (!reference) throw new Error('Supply the path to the reference tests/Lyntai.Tests directory.')
const root = resolve(import.meta.dirname, '..')
const lines = (path: string) => readFileSync(path, 'utf8').split(/\r?\n/)
const files = (dir: string, suffix: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith(suffix)).map(file => file.replaceAll('\\', '/'))

const methods = new Map<string, string>()
const sources = files(join(reference, 'Memory'), '.cs').map(file => 'Memory/' + file)
sources.push('Storage/MemoryStoreContract.cs', 'Storage/CuratedMemoryStoreContract.cs',
  'Cortex/CuratedMemorySectionsTests.cs', 'Cortex/CuratedMemorySectionsContainmentTests.cs',
  'Agents/ChatMemoryRoundTripTests.cs', 'Jobs/MemoryPruneJobTests.cs', 'Jobs/MemoryPruneJobEngineTests.cs',
  'Vectors/EmbeddingRoutingTests.cs', 'LyntaiOptionsTests.cs')
// Keep the entire folder suite, including methods for the other domains sharing its files.
const outsideMemory = /^(?:ChatThreads|ConfigurableKeyPrefix|Conversation|InMemoryScore|KeyedLock|KeyValue|PostgresScore|Prompt|ResponseCache|SqliteScore|Trace|UsageTracker)/
for (const file of files(join(reference, 'Storage'), 'Tests.cs')) {
  if (!outsideMemory.test(file)) sources.push('Storage/' + file)
}
for (const file of sources) {
  const shared = /\/(MemoryGraphStore|MemoryStore|CuratedMemoryStore|VectorStore)Contract\.cs$/.test(file)
  let suite = '', attributed = false
  for (const [i, line] of lines(join(reference, file)).entries()) {
    const declaration = /^(?:public|internal) (?:\w+ )*class (\w+)/.exec(line)
    if (declaration) suite = declaration[1]!
    if (/^\s*\[(?!ExcludesFact)\w*(?:Fact|Theory)\b/.test(line)) {
      assert.ok(!attributed, file + ' has an unrecognised declaration before line ' + (i + 1))
      attributed = true
    }
    if (!attributed && !shared) continue
    const method = /\bpublic\s+(?:(?:static|async|override)\s+)*(?:void|Task|ValueTask)\s+(\w+)\s*\(/.exec(line)
    if (!method || (shared && !line.includes('static '))) continue
    methods.set(file + ':' + (i + 1), suite + '.' + method[1])
    attributed = false
  }
  assert.ok(!attributed, file + ' has an unrecognised declaration')
}

const declarations = new Map<string, string[]>()
const links: { position: string; title: string; live: boolean; method: string }[] = []
const counts = new Map<string, number>()
for (const row of lines(join(import.meta.dirname, 'port.tsv')).slice(1).filter(Boolean)) {
  const fields = row.split('\t')
  assert.ok(fields.length === 5 && fields.every(Boolean), row)
  const [source, method, status, positions, examples] = fields as [string, string, string, string, string]
  assert.equal(methods.get(source), method, source + ' ' + method)
  methods.delete(source)
  assert.ok(['added', 'pass', 'contract', 'live', 'n/a'].includes(status), row)
  counts.set(status, (counts.get(status) ?? 0) + 1)
  if (status === 'n/a') {
    assert.equal(positions, '-')
    continue
  }
  const titles = examples.split(' | '), targets = positions.split(' | ')
  assert.equal(titles.length, targets.length, method)
  for (const [i, position] of targets.entries()) {
    const [file, number] = position.split(':')
    assert.ok(file && /^test\/[\w./-]+\.ts$/.test(file) && !file.includes('..') && number, position)
    if (!declarations.has(file)) declarations.set(file, lines(join(root, file)))
    const line = declarations.get(file)![Number(number) - 1]
    assert.ok(line?.trim(), position)
    links.push({ position, title: titles[i]!, live: status === 'live', method })
  }
}
assert.deepEqual([...methods], [], 'Unlisted reference methods')
console.log('Reference methods', Object.fromEntries(counts))

const passed = new Map<string, Set<string>>(), skipped = new Set<string>()
const tests = files(import.meta.dirname, '.test.ts').sort().map(file => join(import.meta.dirname, file))
for await (const { type, data } of run({ files: tests, concurrency: 6 })) {
  if (type === 'test:fail') {
    console.error(data.name, data.details.error)
    process.exitCode = 1
  }
  if (type !== 'test:pass' || data.details.type !== 'test') continue
  if (data.skip || data.todo) {
    skipped.add(data.name)
    continue
  }
  if (!passed.has(data.name)) passed.set(data.name, new Set())
  passed.get(data.name)!.add(relative(root, data.file!).replaceAll('\\', '/') + ':' + data.line)
}

for (const { method, position, title, live } of links) {
  if (live && skipped.has(title)) continue
  const locations = passed.get(title)
  assert.ok(locations, method + ' has no passing test named ' + title)
  if (locations.has(position)) continue
  // Shared tests report the line in the wrapper that calls test(). Check the mapped call site as well.
  const [file, number] = position.split(':')
  const line = declarations.get(file!)![Number(number) - 1]!
  assert.match(line, /\b(?:fact|timed|scenario|eachStore|overEach|probe|\w+StoreContract)\(/, position + ' ' + method)
}
console.log('Verified ' + links.length + ' links, including ' + links.filter(l => l.live && skipped.has(l.title)).length + ' skipped live links.')
