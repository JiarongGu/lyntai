// Runs of walks as Markdown, whose tables also line up in a terminal. The conclusion is left to whoever reads it.

import { contentKey } from '../../src/core/keys.ts'
import { chanceText } from './statistics.ts'
import { comparisonsIn, walkMetrics, type WalkComparison, type WalkRun } from './walk-comparison.ts'
import { cosineLift, type WalkReading } from './walks.ts'

const fixed = (value: number, digits = 3): string => (Object.is(value, -0) ? '-' : '') + value.toFixed(digits)
/** Rounded by the decimal digits, half away from 0, and with a sign unless that leaves 0. */
function signed(value: number, { digits = 3, shift = 0, plus = '+' } = {}): string {
  const [mantissa, exponent] = Math.abs(value).toExponential(14).split('e') as [string, string], all = mantissa.replace('.', ''), kept = Number(exponent) + 1 + shift + digits
  const units = kept < 0 ? 0n : BigInt(`0${all.slice(0, kept).padEnd(kept, '0')}`) + (all.charAt(kept) >= '5' ? 1n : 0n), text = `${units}`.padStart(digits + 1, '0')
  return `${units === 0n ? '' : value < 0 ? '-' : plus}${text.slice(0, -digits)}.${text.slice(-digits)}`
}
const share = (value: number): string => `${signed(value, { digits: 1, shift: 2, plus: '' })}%`

function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]!.map((_, column) => Math.max(4, ...rows.map((row) => row[column]!.length)))
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |\n`, padded = (cells: readonly string[]): string => line(cells.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))))
  return padded(rows[0]!) + line(widths.map((width, i) => (i === 0 ? '-'.repeat(width) : `${'-'.repeat(width - 1)}:`))) + rows.slice(1).map(padded).join('')
}

export function walkReport(title: string, run: WalkRun, comparisons: readonly WalkComparison[]): string {
  const averaged = (readings: readonly WalkReading[], of: (reading: WalkReading) => number | undefined, format: (value: number) => string): string => {
    const values = readings.flatMap((reading) => of(reading) ?? [])
    return values.length === 0 ? '–' : format(values.reduce((sum, value) => sum + value, 0) / values.length)
  }
  let text = `# ${title}\n\n`
  if (!run.isEvidence) text += '**Not evidence:** a stand-in embedder ran this, so the numbers only show that the instrument works.\n\n'
  text += `- model: ${run.model}\n- corpus: ${run.corpus}\n- settings: ${run.settings}\n- commit: ${run.commit ?? 'unknown'}\n`
  if (run.holds !== undefined) text += `- holds: ${run.holds}\n`
  if (run.command !== undefined) text += `- again: \`${run.command}\`\n`
  text += `\n${table([
    ['arm', 'questions', 'first page', 'reached', 'cosine − store', 'near overlap', 'ground / entry', 'ground / step', 'on hubs'],
    ...run.arms.map(({ name, readings }) => [
      `\`${name}\``, `${readings.length}`, averaged(readings, (r) => (r.firstPageHit === undefined ? undefined : Number(r.firstPageHit)), share), averaged(readings, (r) => r.reached, (value) => fixed(value, 1)), averaged(readings, cosineLift, signed),
      averaged(readings, (r) => r.nearOverlap, share), averaged(readings, (r) => r.groundPerEntry, (value) => fixed(value, 2)), averaged(readings, (r) => r.groundPerStep, (value) => fixed(value, 2)), averaged(readings, (r) => r.hubShare, share),
    ]),
  ])}${whatArmsDid(run)}`
  for (const c of comparisons) {
    text += `\n## \`${c.on}\` against \`${c.off}\`\n\n${c.questions} paired question(s), ${c.unpaired} unpaired. First page ${share(c.firstPageOff)} → ${share(c.firstPageOn)} over ${c.firstPagePairs}: lost ${c.onlyOff}, gained ${c.onlyOn}, ${chanceText(c.firstPageChance)}; `
    text += `the drop could be as large as ${share(Math.max(0, -c.firstPageLow))}. Reached ${fixed(c.reachedOff, 1)} → ${fixed(c.reachedOn, 1)}.${c.walksChanged === undefined ? '' : ` The walks differ in ${c.walksChanged}.`}\n\n`
    text += table([['metric', 'pairs', 'off', 'on', 'difference', 'interval', 'reads'], ...c.changes.map((m) => [m.metric, `${m.pairs}`, fixed(m.off), fixed(m.on), signed(m.mean), `[${fixed(m.low)}, ${fixed(m.high)}]`, m.move])])
    if (c.unmet !== undefined) text += `\n**Not measured:** ${c.unmet}.\n`
    text += `\nBy the rule: **${run.isEvidence ? c.verdict : 'nothing, this run is not evidence'}**.\n`
  }
  return `${text}\n## Conclusion\n\n_Left blank for whoever reads the numbers._\n`
}

function whatArmsDid({ arms }: WalkRun): string {
  if (arms.every(({ store }) => !store)) return ''
  const counts = (of: Readonly<Record<string, number>>, digits: number): string => Object.entries(of).filter(([, count]) => count > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([kind, count]) => `${kind || 'untyped'} ${fixed(count, digits)}`).join(', ')
  return `\nWhat each arm was seen doing:\n\n${table([
    ['arm', 'links in its store', 'weight', 'taught', 'reached along, per walk', 'seen acting'],
    ...arms.map(({ name, store, readings, unmet }) => {
      const along: Record<string, number> = {}
      for (const [kind, count] of readings.flatMap((reading) => Object.entries(reading.along ?? {}))) along[kind] = (along[kind] ?? 0) + count
      const perWalk = Object.fromEntries(Object.entries(along).map(([kind, count]) => [kind, count / readings.length]))
      return [`\`${name}\``, counts(store?.edges ?? {}, 0), fixed(Object.values(store?.weights ?? {}).reduce((sum, weight) => sum + weight, 0), 0), store ? `${store.taught}` : '', counts(perWalk, 1), unmet === undefined ? 'yes' : 'NO']
    }),
  ])}`
}

/** Each comparison in every slice of a pooled run. */
export function slicesReport(runs: readonly WalkRun[]): string {
  const bySlice = runs.map(comparisonsIn)
  return `\n## Slice by slice\n\n_A difference marked \`*\` is past noise in that slice alone._\n${bySlice[0]!.map(({ on, off }, at) => `\n\`${on}\` against \`${off}\`:\n\n${table([
    ['slice', 'questions', 'first page lost / gained', ...walkMetrics.map(({ name }) => name), 'verdict'],
    ...bySlice.map((comparisons, i) => {
      const { questions, onlyOff, onlyOn, changes, verdict } = comparisons[at]!
      return [runs[i]!.corpus, `${questions}`, `${onlyOff} / ${onlyOn}`, ...changes.map(({ mean, move }) => signed(mean) + (move === 'unresolved' ? '' : '*')), verdict]
    }),
  ])}`).join('')}`
}

const perQuestion = 10

/**
 * Some of what the walks brought back, for a person to read, since no number says whether it was worth meeting. What each arm
 * found is told in a key at the end only. `questions` has the text of each one, and `entries` that of each position.
 */
export function walkSheet({ corpus, settings, arms }: WalkRun, questions: Readonly<Record<string, string>>, entries: readonly string[], count: number): string {
  const line = (text: string, most: number): string => { const flat = text.split(/\s+/).filter(Boolean).join(' ').replaceAll('|', '\\|'); return flat.length <= most ? flat : `${flat.slice(0, most)}…` }
  const asked = [...new Set(arms.flatMap(({ readings }) => readings.filter(({ path }) => path).map(({ question }) => question)))], shown = Math.min(count, asked.length)
  let text = `# What the walks brought back\n\n- corpus: ${corpus}\n- settings: ${settings}\n\nWrite what each entry brought before reading the key at the end.\n`, key = '\n## Key: the arms that reached each row\n\n', row = 0
  for (let i = 0; i < shown; i++) {
    const question = asked[Math.trunc(i * asked.length / shown)]!, found = new Map<number, string[]>()
    for (const { name, readings } of arms) for (const entry of new Set(readings.filter((reading) => reading.question === question).flatMap(({ path }) => path?.slice(1).flat() ?? []))) found.set(entry, [...(found.get(entry) ?? []), name])
    text += `\n## ${line(questions[question]!, 400)}\n\n| row | entry | what it brought |\n| --: | --- | --- |\n`
    // in the order of a hash, so that neither the order nor what is left out tells an arm or a distance
    for (const [entry, names] of [...found].map((one) => ({ one, by: contentKey(`${question}/${one[0]}`) })).sort((a, b) => (a.by < b.by ? -1 : 1)).slice(0, perQuestion).map(({ one }) => one)) {
      text += `| ${++row} | ${line(entries[entry]!, 240)} |  |\n`
      key += `- ${row}: ${names.join(', ')}\n`
    }
  }
  return text + key
}
