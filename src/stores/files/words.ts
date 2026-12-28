// Texts in files, one each: `memory/<task>/<scope>/000001.md`.

import { basename } from 'node:path'
import type { EvictionRules } from '../../core/eviction.ts'
import { InvalidDataError } from '../../core/errors.ts'
import type { WordStore } from '../../core/stores.ts'
import type { AtOnce } from '../graph-state.ts'
import { codePoints, EntryLog, logEntryOf } from '../memory.ts'
import type { LogRow } from '../memory.ts'
import { nameOf, recordText, timeText } from './record.ts'
import { CopiedFiles, foldersIn, idFile, isRefusal, numberedIds } from './root.ts'
import type { FileRoot } from './root.ts'

/** A folder that can't be read, or a file of a newer version. A recall finds nothing then, and doesn't fail its caller. */
export const isUnreadableFolder = (error: unknown): boolean => isRefusal(error) || error instanceof InvalidDataError

export function wordsIn(root: FileRoot, rules: EvictionRules, now: () => Date = () => new Date(), recallLimit = 20): AtOnce<WordStore> {
  const folder = root.join('memory')
  const files = new CopiedFiles()
  let held: EntryLog | undefined

  function load(): EntryLog {
    const scopes = foldersIn(folder).flatMap(foldersIn)
    const found = scopes.flatMap((scope) => root.load(scope, (file, fields, content) => {
      const createdAt = fields.required('created', 'time')
      const expiresAt = fields.time('expires')
      const row: LogRow = {
        id: fields.required('id', 'number'), taskKey: fields.required('task', 'string'), scope: fields.required('scope', 'string'), content, createdAt: new Date(createdAt), lastAccessedAt: new Date(fields.time('accessed') ?? createdAt),
        ...(expiresAt !== undefined && { expiresAt: new Date(expiresAt) }), length: codePoints(content),
      }
      return { file, id: row.id, row }
    }))
    const log = new EntryLog(rules)
    for (const { row } of files.take(found)) log.apply(row)
    // past every numbered file, also one that can't be read, and past what a deleted entry leaves behind
    for (const id of [root.readHighWater(folder), ...[folder, ...foldersIn(folder), ...scopes].flatMap(numberedIds)]) log.reserve(id)
    return log
  }
  const logOf = (): EntryLog => held ??= load()

  const fileOf = ({ id, taskKey, scope }: LogRow): string => files.of(id) ?? root.join('memory', nameOf(taskKey), nameOf(scope), idFile(id))
  function write(log: EntryLog, row: LogRow): void {
    // a write that fails after this loses the number, and never gives it to two texts
    if (row.id > log.highest) root.writeHighWater(folder, row.id)
    root.write(fileOf(row), recordText({
      id: row.id, task: row.taskKey, scope: row.scope, created: timeText(row.createdAt.getTime()), accessed: timeText(row.lastAccessedAt.getTime()), expires: row.expiresAt && timeText(row.expiresAt.getTime()),
    }, row.content))
    log.apply(row)
  }
  /** The file first: a text whose file can't be deleted is still there, and doesn't come back later. */
  function remove(log: EntryLog, ids: readonly number[]): void {
    for (const id of ids) {
      const row = log.get(id)
      if (!row) continue
      files.delete(id, fileOf(row))
      log.remove(id)
    }
  }

  return {
    remember(taskKey, scope, content, ttl) {
      const log = logOf()
      const { write: row, evicted } = log.planRemember(taskKey, scope, content, ttl, new Date(now()))
      write(log, row)
      remove(log, evicted)
    },
    recall(taskKey, scope, query, limit = recallLimit) {
      const at = new Date(now())
      try {
        const log = logOf()
        const hits = log.recall(taskKey, scope, query, limit, at)
        if (log.touches(query)) {
          for (const hit of hits) {
            // it only decides which text goes first, so it may not cost the recall
            try { write(log, { ...hit, lastAccessedAt: at }) } catch (error) {
              if (!isRefusal(error)) throw error
              root.log({ level: 'warning', message: `could not record when ${basename(fileOf(hit))} was read`, error })
            }
          }
        }
        return hits.map(logEntryOf)
      } catch (error) {
        if (!isUnreadableFolder(error)) throw error
        root.log({ level: 'warning', message: 'a recall of texts failed and returns none', error })
        return []
      }
    },
    forget(taskKey, scope) {
      const log = logOf()
      remove(log, log.forgetIds(taskKey, scope))
    },
    prune(taskKey, olderThan) {
      const log = logOf()
      const ids = log.pruneIds(taskKey, olderThan, new Date(now()))
      remove(log, ids)
      return ids.length
    },
    close: () => root.close(),
  }
}
