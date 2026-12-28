// A process with the two failure modes exercised by BenchCommitTests.
import { writeSync } from 'node:fs'

if (process.argv[2] === 'sleep') setTimeout(() => {}, 60_000)
else {
  writeSync(2, 'e'.repeat(1 << 20))
  console.log('abc1234')
}
