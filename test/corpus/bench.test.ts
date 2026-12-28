// The benchmark harness used by the corpus tests stays outside the package.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { graphMemory, memoryGraph, sequenceLinking, similarityLinking, subjectLinking, threadLinking } from '../../src/index.ts'
import { coreOf } from '../../src/core/graph/engine.ts'
import { folder } from '../help.ts'

function argument(args: string[], flag: string) {
  const at = args.indexOf(flag)
  if (at < 0) return undefined
  if (args.lastIndexOf(flag) !== at || !args[at + 1]) throw new Error('Expected one value for ' + flag)
  return args[at + 1]!
}

function shard(args: string[]) {
  const spec = argument(args, '--shard')
  if (!spec) return
  const [part, count] = spec.split('/').map(Number)
  if (!/^\d+\/\d+$/.test(spec) || part! < 1 || part! > count! || count! > 2_147_483_647) throw new Error('Invalid part')
  return (position: number) => position % count! === part! - 1
}

function option(args: string[]) {
  const given = argument(args, '--with')
  if (!given) return
  const match = /^(hub-correction|mutual-nearest|max-incoming)=(\d+)$/.exec(given)
  if (!match || !Number(match[2]) || Number(match[2]) > 2_147_483_647) throw new Error('Invalid setting')
  const n = Number(match[2]), spec = match[1] + '=' + n
  if (match[1] === 'hub-correction') return { spec, hubCorrection: n }
  return { spec, hubLimit: match[1] === 'mutual-nearest' ? { mutual: n } : { most: n } }
}

function configuration(args: string[], applied?: string, part?: ReturnType<typeof shard>) {
  const kept = [...args]
  for (const flag of [applied && '--with', part && '--shard']) if (flag && kept.includes(flag)) kept.splice(kept.indexOf(flag), 2)
  const environment = Object.keys(process.env).filter(key => /^LYNTAI_/i.test(key)).sort().map(key => key + '=' + process.env[key])
  return createHash('sha256').update(['b', ...kept, ...environment].join('\n')).digest('hex').slice(0, 12)
}

test('each read option reaches its setting', () => {
  assert.equal(option(['--locomo', '--retrieval']), undefined)
  assert.deepEqual(option(['--with', 'hub-correction=10']), { spec: 'hub-correction=10', hubCorrection: 10 })
  assert.deepEqual(option(['--with', 'mutual-nearest=8'])?.hubLimit, { mutual: 8 })
  assert.deepEqual(option(['--with', 'max-incoming=12'])?.hubLimit, { most: 12 })
})

for (const args of [[], ['hub-correction'], ['hub-correction=0'], ['kind-shares=1'], ['hub-correction=10', '--with', 'max-incoming=10']]) {
  test('reject --with ' + args.join(' '), () => assert.throws(() => option(['--with', ...args])))
}

test('only an applied option is removed from the configuration', () => {
  const off = ['--locomo', '--retrieval'], on = ['--locomo', '--with', 'hub-correction=10', '--retrieval']
  assert.equal(configuration(off), configuration(on, option(on)?.spec))
  assert.notEqual(configuration(off), configuration(on))
  assert.notEqual(configuration(off), configuration([...off, '--full']))
})

test('the linking set used for the comparison matches the engine defaults', () => {
  const engine = graphMemory('e', memoryGraph())
  const policies = [similarityLinking(), subjectLinking(), sequenceLinking(), threadLinking()]
  assert.deepEqual(policies.map(p => p.kinds), coreOf(engine).linking.map(p => p.kinds))
})

for (const count of [1, 3, 4]) test('every unit is covered once by ' + count + ' parts', () => {
  const parts = Array.from({ length: count }, (_, i) => shard(['--shard', (i + 1) + '/' + count])!)
  for (let i = 0; i < 10; i++) assert.equal(parts.filter(p => p(i)).length, 1)
})

for (const args of [[], ['2'], ['0/3'], ['4/3'], ['1/2/3'], ['1/2', '--shard', '2/2']]) {
  test('reject --shard ' + args.join(' '), () => assert.throws(() => shard(['--shard', ...args])))
}

test('all parts of a run have the same configuration', () => {
  const whole = ['--sweep', '--seeds', '30']
  const part = (spec: string, setting?: string) => configuration(
    [...whole, ...(setting ? ['--with', setting] : []), '--shard', spec], setting, shard(['--shard', spec]))
  assert.equal(configuration(whole), part('1/3'))
  assert.equal(part('1/3'), part('2/3', 'hub-correction=10'))
  assert.notEqual(part('1/3'), configuration([...whole, '--shard', '1/3']))
})

test('a results file never replaces another run', async t => {
  const stem = join(folder(t), 'bench-20260101-000000')
  async function save(text: string) {
    for (let n = 1; ; n++) {
      const file = stem + (n === 1 ? '' : '-' + n) + '.jsonl'
      try {
        await writeFile(file, text + '\n', { flag: 'wx' })
        return file
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  }
  const files = [await save('first'), await save('second')]
  assert.deepEqual(await Promise.all(files.map(async f => (await readFile(f, 'utf8')).trim())), ['first', 'second'])
})

type Result = [code: number, out: string, err: string, timeout?: boolean]
type Run = (args: string[], timeout: number) => Promise<Result>
const head: Result = [0, 'abc1234\n', '']
const script = (...answers: Result[]): Run => async () => answers.shift() ?? new Promise<Result>(() => {})

async function commit(run: Run, limit = 30_000) {
  let log = ''
  async function ask(...args: string[]) {
    let timer: NodeJS.Timeout | undefined
    try {
      const unanswered = new Promise<Result>(resolve => { timer = setTimeout(() => resolve([-1, '', '', true]), limit * 1.5) })
      const [code, out, err, timeout] = await Promise.race([run(args, limit), unanswered])
      const tail = err.trim().slice(-200)
      if (timeout) log = 'gave no answer in ' + limit / 1000 + 's'
      else if (code) log = 'exited ' + code + ': ' + tail
      else if (!out.trim() && tail) log = 'listed nothing and warned: ' + tail
      else return out.trim()
    } catch (error) {
      log = 'did not run: ' + (error as Error).message
    } finally { clearTimeout(timer) }
    return undefined
  }
  const hash = await ask('rev-parse', '--short', 'HEAD')
  if (!hash) return [undefined, log]
  const changes = await ask('--no-optional-locks', 'status', '--porcelain', '--', ':/src', ':/bench', ':/tests')
  return [hash + (changes === undefined ? '+unknown' : changes ? '+dirty' : ''), log]
}

test('a clean working tree reports the commit and changes add a dirty mark', async () => {
  assert.deepEqual(await commit(script(head, [0, '', ''])), ['abc1234', ''])
  assert.deepEqual(await commit(script(head, [0, ' M src/a.cs\n', 'warning: something else'])), ['abc1234+dirty', ''])
})

test('an unknown state includes its reason', async () => {
  for (const [answer, reason] of [
    [[128, '', 'fatal: index file corrupt'], 'exited 128: fatal: index file corrupt'],
    [[-1, '', '', true], 'gave no answer in 30s'],
    [[0, '', "warning: could not open directory 'src/x/'"], 'warned: warning: could not open directory'],
  ] as [Result, string][]) {
    const [hash, log] = await commit(script(head, answer))
    assert.equal(hash, 'abc1234+unknown')
    assert.ok(log?.includes(reason) && !log.includes('\n'))
  }
})

test('a missing commit stops the probe before status', async () => {
  assert.deepEqual(await commit(script([128, '', 'fatal: not a git repository'])), [undefined, 'exited 128: fatal: not a git repository'])
  assert.deepEqual(await commit(async () => { throw new Error('no git here') }), [undefined, 'did not run: no git here'])
})

test('the status probe takes no optional locks', async () => {
  const calls: string[][] = []
  await commit(async args => { calls.push(args); return calls.length === 1 ? head : [0, '', ''] })
  assert.deepEqual(calls[1]!.slice(0, 2), ['--no-optional-locks', 'status'])
})

function child(t: TestContext, action: 'sleep' | 'fill'): Run {
  return (_, timeout) => new Promise((resolve, reject) => {
    const processUnderTest = spawn(process.execPath, [join(import.meta.dirname, 'bench-child.ts'), action], { windowsHide: true })
    const pid = processUnderTest.pid
    t.diagnostic('Benchmark child PID ' + pid)
    let stdout = '', stderr = '', expired = false
    processUnderTest.stdout.on('data', chunk => { stdout += chunk })
    processUnderTest.stderr.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => {
      if (pid && processUnderTest.exitCode === null && processUnderTest.signalCode === null) {
        expired = true
        process.kill(pid)
      }
    }, timeout)
    processUnderTest.on('error', reject)
    processUnderTest.on('close', code => {
      clearTimeout(timer)
      resolve([code ?? -1, stdout, stderr, expired])
    })
  })
}
test('a child that never exits is stopped after one second', async t => {
  assert.deepEqual(await commit(child(t, 'sleep'), 1000), [undefined, 'gave no answer in 1s'])
})
test('a runner that never returns is bounded separately', async () => {
  assert.deepEqual(await commit(script(head), 1000), ['abc1234+unknown', 'gave no answer in 1s'])
})
test('a full error stream does not block the result', async t => {
  assert.deepEqual(await commit(child(t, 'fill')), ['abc1234+dirty', ''])
})
