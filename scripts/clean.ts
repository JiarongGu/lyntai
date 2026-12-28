import { rmSync } from 'node:fs'
import { join } from 'node:path'

// TypeScript emits current modules but leaves the output of removed modules behind.
rmSync(join(import.meta.dirname, '..', 'dist'), { recursive: true, force: true })
