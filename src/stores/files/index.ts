// Stores in a folder of text files that a person can read and correct. The .NET library reads and writes the same files.

import { evictionOf } from '../../core/eviction.ts'
import type { Log } from '../../core/models.ts'
import { onlyKnown, requireCount } from '../../core/options.ts'
import type { CuratedStore, Eviction, WordStore } from '../../core/stores.ts'
import type { AtOnce, EntryStoreAtOnce } from '../graph-state.ts'
import { curatedIn } from './curated.ts'
import { FileGraph } from './graph.ts'
import { FileRoot } from './root.ts'
import { wordsIn } from './words.ts'

export interface FileOptions {
  /** Defaults to the time of the system. */
  now?: () => Date
  /** Receives which files were skipped or couldn't be written. Defaults to a process warning. */
  log?: Log
}

const rootFor = (folder: string, part: string, { log }: FileOptions): FileRoot => new FileRoot(folder, { part, ...(log && { log }) })

/**
 * A graph in a folder, with a file for each entry. The folder is made if it isn't there.
 *
 * One process owns a folder until `close`, since everything is held in memory and written through. Another one is refused, except
 * on Linux where the other uses the .NET library and opens the folder later. The files can be read at any time. Edit them only
 * while no process owns the folder. A file that can't be read is skipped with a warning and never written over.
 */
export function fileGraph(folder: string, options: FileOptions = {}): EntryStoreAtOnce {
  onlyKnown('fileGraph', options, ['now', 'log'])
  return new FileGraph(rootFor(folder, 'graph', options), { now: options.now }).store()
}

/** Texts in a folder, found by their words. What `fileGraph` says of the folder holds here too, and both can have the same one. */
export function fileWords(folder: string, options: FileOptions & { eviction?: Eviction; recallLimit?: number } = {}): AtOnce<WordStore> {
  onlyKnown('fileWords', options, ['now', 'log', 'eviction', 'recallLimit'])
  requireCount(options.recallLimit ?? 20, 0, 'fileWords', 'recallLimit', 'a recall returns whole texts')
  const rules = evictionOf(options.eviction)
  return wordsIn(rootFor(folder, 'memory', options), rules, options.now, options.recallLimit)
}

/** Rules and facts in a folder. What `fileGraph` says of the folder holds here too, and both can have the same one. */
export function fileCurated(folder: string, options: FileOptions = {}): AtOnce<CuratedStore> {
  onlyKnown('fileCurated', options, ['now', 'log'])
  return curatedIn(rootFor(folder, 'curated', options), options.now)
}
