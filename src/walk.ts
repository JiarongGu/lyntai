import type { MemoryItem, MemoryRecall, WalkOptions, WalkStep } from './types.ts'

/** A recall, then step after step what is tied to the last one's finds, until nothing new comes or the reader stops. */
export async function* walk(
  find: () => Promise<{ recall: MemoryRecall; behind: number[] }>,
  open: (id: number) => MemoryRecall,
  { seedsPerStep = 3, maxItems, choose = (step) => step.newItems.slice(0, seedsPerStep) }: WalkOptions,
): AsyncGenerator<WalkStep, void> {
  const { recall: { items }, behind } = await find()
  // what matches and is not to be shown is a way in as well, though nobody can choose it
  const unseen = behind.slice(0, seedsPerStep)
  const most = maxItems ?? (items.length + unseen.length) * 2
  const held = new Map(items.slice(0, most).map((i) => [i.id, i]))
  let step: WalkStep = { number: 1, items: [...held.values()], newItems: [...held.values()], opened: 0 }
  yield step

  for (let number = 2; ; number++) {
    const newItems: MemoryItem[] = []
    let opened = 0
    const chosen: Pick<MemoryItem, 'id' | 'reach'>[] = [...choose(step)]
    if (number === 2 && (chosen.length > 0 || step.newItems.length === 0)) chosen.push(...unseen.map((id) => ({ id })))
    for (const seed of chosen) {
      for (const item of open(seed.id).items) {
        const had = held.get(item.id)
        if (had) {
          if (had.content !== undefined || item.content === undefined) continue
          held.set(item.id, { ...item, reach: had.reach })
          opened++
        } else if (held.size < most) {
          held.set(item.id, fromTheStart(item, seed))
          newItems.push(held.get(item.id)!)
        }
      }
    }
    if (newItems.length === 0 && opened === 0) return
    step = { number, items: [...held.values()], newItems, opened }
    yield step
  }
}

/** Counts the way to an item from where the walk began, rather than from the entry that was opened. */
const fromTheStart = (item: MemoryItem, { reach: before }: Pick<MemoryItem, 'reach'>): MemoryItem =>
  item.reach && before ? { ...item, reach: { ...item.reach, steps: before.steps + item.reach.steps, origin: before.origin } } : item
