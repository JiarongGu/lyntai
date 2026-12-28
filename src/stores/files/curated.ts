// Rules and facts in files, one each: `curated/000001.md`. By their number alone, since a change of kind or scope would otherwise
// have to move the file too.

import type { CuratedEntry, CuratedStore } from '../../core/stores.ts'
import type { AtOnce } from '../graph-state.ts'
import { CuratedCatalog, entryOf } from '../memory.ts'
import { recordText, timeText } from './record.ts'
import { CopiedFiles, idFile, numberedIds } from './root.ts'
import type { FileRoot } from './root.ts'
import { isUnreadableFolder } from './words.ts'

export function curatedIn(root: FileRoot, now: () => Date = () => new Date()): AtOnce<CuratedStore> {
  const folder = root.join('curated')
  const files = new CopiedFiles()
  let held: CuratedCatalog | undefined

  function load(): CuratedCatalog {
    const found = root.load(folder, (file, fields, content) => {
      const createdAt = fields.required('created', 'time')
      const entry = entryOf({
        id: fields.required('id', 'number'), kind: fields.required('kind', 'string'), content, enabled: fields.boolean('enabled') ?? true, createdAt: new Date(createdAt), updatedAt: new Date(fields.time('updated') ?? createdAt),
        taskKey: fields.string('task'), scope: fields.string('scope'), metadata: fields.metadata('metadata'), revision: fields.number('revision') ?? 1,
      })
      return { file, id: entry.id, entry }
    })
    const catalog = new CuratedCatalog()
    for (const { entry } of files.take(found)) catalog.apply(entry)
    // past every numbered file, also one that can't be read, and past what a deleted entry leaves behind
    for (const id of [root.readHighWater(folder), ...numberedIds(folder)]) catalog.reserve(id)
    return catalog
  }
  const catalogOf = (): CuratedCatalog => held ??= load()

  /** A file that somebody renamed is written where it is, and not beside it. */
  const fileOf = (id: number): string => files.of(id) ?? root.join('curated', idFile(id))
  function write(catalog: CuratedCatalog, e: CuratedEntry): void {
    // a write that fails after this loses the number, and never gives it to two entries
    if (e.id > catalog.highest) root.writeHighWater(folder, e.id)
    root.write(fileOf(e.id), recordText({
      id: e.id, kind: e.kind, enabled: e.enabled, task: e.taskKey, scope: e.scope, created: timeText(e.createdAt.getTime()), updated: timeText(e.updatedAt.getTime()), revision: e.revision, metadata: e.metadata,
    }, e.content))
    catalog.apply(e)
  }

  return {
    add(entry) {
      const catalog = catalogOf()
      const { entry: planned, isNew } = catalog.planAdd(entry, now())
      if (isNew) write(catalog, planned)
      return planned.id
    },
    update(id, change, expectedRevision) {
      const catalog = catalogOf()
      const { outcome, entry } = catalog.planUpdate(id, change, expectedRevision, now())
      if (entry) write(catalog, entry)
      return outcome
    },
    remove(id) {
      const catalog = catalogOf()
      if (!catalog.get(id)) return false
      files.delete(id, fileOf(id))
      return catalog.remove(id)
    },
    get(id) {
      const entry = catalogOf().get(id)
      return entry && entryOf(entry)
    },
    list: (filter) => catalogOf().list(filter).map(entryOf),
    search(query, filter) {
      try { return catalogOf().search(query, filter).map(entryOf) } catch (error) {
        if (!isUnreadableFolder(error)) throw error
        root.log({ level: 'warning', message: 'a search of curated entries failed and returns none', error })
        return []
      }
    },
    forComposition: (taskKey, scopes, enabledOnly) => catalogOf().forComposition(taskKey, scopes, enabledOnly).map(entryOf),
    close: () => root.close(),
  }
}
