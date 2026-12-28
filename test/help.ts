import type { TestContext } from 'node:test'
import { TestFolder } from './stores/folder.ts'

export const folder = (t: TestContext): string => new TestFolder(t).path
