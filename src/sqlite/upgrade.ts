// What earlier versions of this package have written, brought into today's form: once, when a file is first opened by this one, within the transaction that adds what it
// lacks; and in a copy in memory where the file may not be written. Nothing that anybody said is lost by it. All of this can go once no such file is left.
//
// They kept the record of a dream as a row of its own, wrote into the metadata of what a dream made what the memory had to know of it, and could put one entry in the
// place of others. Of an entry whose words had been deleted for that, a row without words had stayed. No dream puts away today what somebody said: where the words are there they hold
// again, and what had stood in their place stands on them, as all does that a dream makes. Where words are gone it is all there is of them, and has become an entry like any other. And
// where somebody has replaced or ended since what stood in their place, that was said of them as well, and they stay history. Whichever it is: a dream had written it, so it goes with any of
// those it was made of.

import type { DatabaseSync } from 'node:sqlite'

/** The tables that nothing asks for any more. */
export const outgrown = ['claim', 'dreamt', 'scrub', 'scrub_mark'].map((name) => `lyntai_memory_${name}`)

const placed = "lyntai_memory_claim c WHERE c.what = 'placed'"
/** That an entry holds, or was put away itself, in the end for one that does. */
const holds = (id: string): string => `EXISTS (WITH RECURSIVE up(id, successor) AS (
    SELECT s.id, s.superseded_by FROM lyntai_memory_node s WHERE s.id = ${id} AND COALESCE(s.ended_reason, s.valid_to) IS NULL
    UNION SELECT s.id, s.superseded_by FROM up JOIN ${placed.replace(' WHERE ', ' ON ')} AND c.about = up.id AND c.successor = up.successor
      JOIN lyntai_memory_node s ON s.id = up.successor WHERE COALESCE(s.ended_reason, s.valid_to) IS NULL)
  SELECT 1 FROM up WHERE successor IS NULL)`
/** That a dream had put it away, for one that holds, and its words are there. */
const putAway = `(n.superseded_by IS NOT NULL AND COALESCE(n.standing, '') <> 'gone' AND EXISTS (SELECT 1 FROM ${placed} AND c.about = n.id AND c.successor = n.superseded_by)
  AND ${holds('n.superseded_by')})`
/** That it had stood in the place of others and holds, and none of the words it was made of are gone. */
const stoodFor = `(EXISTS (SELECT 1 FROM ${placed} AND c.successor = n.id) AND ${holds('n.id')}
  AND NOT EXISTS (SELECT 1 FROM (SELECT c.about AS id FROM ${placed} AND c.successor = n.id UNION SELECT value FROM json_each(json_extract(n.metadata, '$."dream.holds"'))) h
    LEFT JOIN lyntai_memory_node o ON o.id = h.id WHERE o.id IS NULL OR o.standing = 'gone'))`

/** What the metadata of an entry held for the memory alone. */
const inner = ['dream.what', 'dream.holds', 'dream.through', 'dream.heard', 'dream.own', 'dream.out', 'dream.again', 'dream.anew', 'dream.kept', 'dream.said', 'dream.unsure', 'from.over']

/**
 * What version 0.2 wrote into tables that are today's: the number of an entry among the words that say why a guess had ended, and the account of an understanding among the metadata, where a filter told it
 * to anybody. `of` is the part of the file, for one that is read alone has a copy beside it.
 */
const named = "ended_reason GLOB 'entry [0-9]* says otherwise'"
const guesses = (of = '') => `FROM ${of}lyntai_memory_note t, json_each(CASE WHEN json_valid(t.value) THEN t.value ELSE '{}' END, '$.corrected') c JOIN ${of}lyntai_memory_node n ON n.id = c.value WHERE t.name GLOB 'dreaming/*' AND n.derived = 1 AND n.${named}`
const accounts = (of = '') => `FROM ${of}lyntai_memory_node_meta m JOIN ${of}lyntai_memory_node n ON n.id = m.node_id WHERE m.key = 'understanding' AND n.recheck GLOB 'rests-on *' AND json_extract(n.metadata, '$."said.internal"') IS NULL`
/** Whether a file whose tables are today's holds any of that. */
export const isBehind = (database: DatabaseSync): boolean => [guesses('main.'), accounts('main.')].some((from) => database.prepare(`SELECT 1 ${from} LIMIT 1`).get() !== undefined)

/** `lacking` names the columns of an entry that the file had not until now: by these one sees who wrote it. */
export function upgrade(database: DatabaseSync, lacking: string[]): void {
  // Neither the .NET library nor the first version knew of dreams: there every key of the metadata is the application's, whatever it is called
  if (lacking.includes('derived') && !lacking.includes('entry_kind')) dreams(database)
  numbers(database)
}

function numbers(database: DatabaseSync): void {
  const all = (sql: string) => database.prepare(sql).all() as Record<string, any>[]
  database.exec(`UPDATE lyntai_memory_node SET metadata = json_set(json_remove(metadata, '$.understanding'), '$."said.internal"', json_extract(metadata, '$.understanding')) WHERE id IN (SELECT n.id ${accounts()})`)

  const say = database.prepare('UPDATE lyntai_memory_node SET ended_reason = ? WHERE id = ?'), note = database.prepare('UPDATE lyntai_memory_note SET value = ? WHERE engine = ? AND task_key = ? AND name = ?')
  const tie = database.prepare(`INSERT OR IGNORE INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects, derived)
    SELECT id, ?, 'disputes', 1, last_recalled_position, 1, 1 FROM lyntai_memory_node WHERE id = ? AND engine = ? AND task_key = ? AND derived IS NULL`)
  for (const { engine, task_key, name, value } of all(`SELECT DISTINCT t.engine, t.task_key, t.name, t.value ${guesses()}`)) {
    const { read = [], tied = [], corrected, ...record } = JSON.parse(value) as { read?: number[]; tied?: [number, number, string][]; corrected: number[] }, own = [...tied]
    for (const { id, ended_reason } of all(`SELECT id, ended_reason FROM lyntai_memory_node WHERE id IN (SELECT value FROM json_each('${JSON.stringify(corrected.map(Number))}')) AND ${named}`)) {
      const other = Number(String(ended_reason).split(' ')[1])
      say.run('something said later speaks against it', id)
      // in a task that was carried since it may be the number of another: the one that is meant had been read then, and was said after the guess
      if (other > id && read.includes(other) && Number(tie.run(id, other, engine, task_key).changes) > 0) own.push([other, id, 'disputes'])
    }
    note.run(JSON.stringify({ ...record, read, tied: own, corrected }), engine, task_key, name)
  }
}

function dreams(database: DatabaseSync): void {
  const all = (sql: string) => database.prepare(sql).all() as Record<string, any>[]
  const has = (table: string) => all(`SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = '${table}'`).length > 0

  database.exec("UPDATE lyntai_memory_node SET derived = 1 WHERE entry_kind IN ('dream', 'dream-note')")
  if (has('lyntai_memory_claim')) {
    database.exec(`UPDATE lyntai_memory_node AS n SET derived = 1 WHERE ${stoodFor}`)
    // first all of them are found, for one that is put back changes how another stands
    const back = all(`SELECT n.id FROM lyntai_memory_node n WHERE ${putAway}`).map((row) => Number(row.id))
    database.exec(`UPDATE lyntai_memory_node SET superseded_by = NULL, superseded_at = NULL WHERE id IN (SELECT value FROM json_each('${JSON.stringify(back)}'))`)
  }

  // what had ended by the time something was written from it is no news to that
  const seen = database.prepare("UPDATE lyntai_memory_edge SET seen = ? WHERE from_id = ? AND to_id = ? AND kind = 'comes-from'")
  for (const { id, over } of all(`SELECT node_id AS id, value AS over FROM lyntai_memory_node_meta WHERE key = 'from.over'`)) {
    for (const [source, by] of overIn(over)) seen.run(`${by ?? 'over'}|`, id, source)
  }

  // a place without words stood for what tells them now: whatever had to do with it has to do with that
  const places = "(SELECT id FROM lyntai_memory_node WHERE standing = 'gone')"
  while (all(`SELECT 1 FROM lyntai_memory_node n JOIN lyntai_memory_node g ON g.id = n.superseded_by WHERE g.standing = 'gone' AND g.superseded_by IS NOT NULL LIMIT 1`).length > 0) {
    database.exec(`UPDATE lyntai_memory_node AS n SET superseded_by = (SELECT g.superseded_by FROM lyntai_memory_node g WHERE g.id = n.superseded_by)
      WHERE n.superseded_by IN (SELECT id FROM lyntai_memory_node WHERE standing = 'gone' AND superseded_by IS NOT NULL)`)
  }
  const teller = (end: string) => `COALESCE((SELECT g.superseded_by FROM lyntai_memory_node g WHERE g.id = e.${end} AND g.standing = 'gone'), e.${end})`
  database.exec(`INSERT OR IGNORE INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects)
    SELECT f, t, kind, weight, strengthened_position, connects FROM (SELECT ${teller('from_id')} AS f, ${teller('to_id')} AS t, e.* FROM lyntai_memory_edge e WHERE e.from_id IN ${places} OR e.to_id IN ${places})
    WHERE f <> t AND f NOT IN ${places} AND t NOT IN ${places}`)
  // what a dream wrote is made of what it came from, also where it is told by itself, and what it had tied nobody had
  database.exec(`UPDATE lyntai_memory_edge SET derived = 1 WHERE kind = 'dreamt' OR (kind = 'comes-from' AND from_id IN (SELECT node_id FROM lyntai_memory_node_meta WHERE key = 'dream.id'))`)

  // the record of a dream says which entries it had read and written, and what it had tied
  const records = all(`SELECT id, replace(engine, '/own', '') AS engine, task_key, content AS direction, metadata FROM lyntai_memory_node WHERE standing = 'dreaming'`)
  const keep = database.prepare('INSERT OR IGNORE INTO lyntai_memory_note (engine, task_key, name, value) VALUES (?, ?, ?, ?)')
  for (const { id, engine, task_key, direction, metadata } of records) {
    const { 'dream.read': read = '[]', 'dream.wrote': wrote = '[]' } = JSON.parse(metadata ?? '{}') as Record<string, string>
    const own = all(`SELECT id FROM lyntai_memory_node WHERE derived = 1 AND id IN (SELECT value FROM json_each('${JSON.stringify((JSON.parse(wrote) as unknown[]).map(Number))}'))`).map((row) => row.id)
    const tied = has('lyntai_memory_claim') ? all(`SELECT about, successor FROM lyntai_memory_claim WHERE what = 'linked' AND dream = ${Number(id)}`).flatMap((c) => [[c.about, c.successor, 'dreamt'], [c.successor, c.about, 'dreamt']]) : []
    keep.run(engine, task_key, `dreaming/${id}`, JSON.stringify({ id, direction, read: JSON.parse(read), wrote: own, tied }))
  }

  database.exec(`DELETE FROM lyntai_memory_node WHERE standing IN ('gone', 'dreaming')`)
  database.exec(`UPDATE lyntai_memory_node SET metadata = NULLIF(json_remove(metadata, ${inner.map((key) => `'$."${key}"'`).join(', ')}), '{}')
    WHERE id IN (SELECT node_id FROM lyntai_memory_node_meta WHERE key IN (${inner.map((key) => `'${key}'`).join(', ')}))`)
}

/** The sources of an entry that had ended when it was written, each with what had taken its place, if anything had. */
function overIn(text: string): [number, number | null][] {
  let over: unknown
  try { over = JSON.parse(text) } catch { return [] }
  if (over === null || typeof over !== 'object') return []
  return (Array.isArray(over) ? over.map((id) => [id, null]) : Object.entries(over)).map(([id, by]) => [Number(id), by as number | null])
}
