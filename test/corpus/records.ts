// Reads what a project notes about itself, to measure a memory with texts that people wrote: decisions, a log of fixes and an
// archive of tasks. They are told by the shape of their headings, and a heading that can't be read is skipped.

export interface RecordSection {
  /** First word of what it starts with, such as `why`, `rejected`, `amended` or `symptom`. `body` if there is none. */
  label: string
  /** What names the section, and what it states in one line. */
  tag: string
  headline: string
  body: string
}

export interface ProjectRecord {
  key: string
  kind: 'decision' | 'fix' | 'archive'
  title: string
  /** As `2026-03-01`. */
  date?: string
  /** Decisions that the heading names, and those that the record says it amends. */
  cites: readonly string[]
  amends: readonly string[]
  sections: readonly RecordSection[]
}

/** A later change to the record it is in. */
export const isAmendment = ({ label }: RecordSection): boolean => label === 'amended' || label === 'note'

const decisionHeading = /^##\s+D(?<n>\d+)\s+[—–-]\s+(?<title>.+?)(?:\s+\((?<date>\d{4}-\d{2}-\d{2})\))?\s*$/
const fixHeading = /^##\s+(?<date>\d{4}-\d{2}-\d{2})\s+[—–-]\s+(?<title>.+?)(?:\s+\((?<id>[A-Za-z0-9._-]+)\))?\s*$/
const isoDate = /\d{4}-\d{2}-\d{2}/

const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)]
const decisionsIn = (text: string): string[] => Array.from(text.matchAll(/\bD\d+\b/g), ([key]) => key)
const firstWord = (text: string): string => /[a-z]+/.exec(text.toLowerCase())?.[0] ?? 'body'
const numbered = (letter: string, i: number): string => letter + `${i + 1}`.padStart(4, '0')
const trimEnd = (text: string, chars: string): string => { let end = text.length; while (end > 0 && chars.includes(text[end - 1]!)) end--; return text.slice(0, end) }

/** Absent for a day that isn't in the calendar. */
function dateOf(text = ''): string | undefined {
  const date = isoDate.exec(text)?.[0], at = new Date(`${date}T00:00:00Z`)
  return date !== undefined && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(date) ? date : undefined
}

/** Headings of the second level with what stands below each. A `##` within a block of code is none. */
function headingsOf(markdown: string): { heading: string; body: string }[] {
  const all: { heading: string; body: string }[] = []
  let isFenced = false
  for (const line of markdown.replaceAll('\r\n', '\n').split('\n')) {
    if (line.startsWith('```')) isFenced = !isFenced
    if (!isFenced && line.startsWith('## ')) all.push({ heading: line, body: '' })
    else if (all.length > 0) all.at(-1)!.body += `${line}\n`
  }
  return all
}

/** One decision, `## D<n> — title (date)`: its paragraphs that start in bold, and each later `## Note`. */
export function decisionOf(markdown: string): ProjectRecord | undefined {
  const parts = headingsOf(markdown), first = parts.find(({ heading }) => decisionHeading.test(heading))
  if (!first) return undefined
  const { n, title, date } = decisionHeading.exec(first.heading)!.groups!, key = `D${n}`, sections = paragraphsOf(first.body)
  for (const { heading, body } of parts) {
    if (heading === first.heading || !heading.startsWith('## Note')) continue
    const head = heading.slice(3).trim(), cut = head.indexOf(': ')
    sections.push({ label: 'note', tag: cut < 0 ? head : head.slice(0, cut), headline: cut < 0 ? '' : head.slice(cut + 2).trim(), body: body.trim() })
  }
  const amending = sections.filter(({ label }) => label === 'amends'), at = dateOf(date)
  // the start of a long paragraph, for further down it names others for other reasons
  const amends = unique([...amending.flatMap(({ tag, body }) => decisionsIn(`${tag} ${body}`.slice(0, 400))), ...amending.flatMap(({ tag }) => decisionsIn(tag))].filter((other) => other !== key))
  return { key, kind: 'decision', title: title!.trim(), ...(at && { date: at }), cites: [], amends, sections }
}

/** All decisions of one file. */
export function decisionsOf(markdown: string): ProjectRecord[] {
  const files: string[] = []
  for (const { heading, body } of headingsOf(markdown)) {
    if (decisionHeading.test(heading)) files.push('')
    if (files.length > 0) files[files.length - 1] += `${heading}\n${body}`
  }
  return files.flatMap((file) => decisionOf(file) ?? [])
}

function paragraphsOf(body: string): RecordSection[] {
  const sections: RecordSection[] = []
  for (const paragraph of body.trim().split(/\r?\n\s*\r?\n/).map((raw) => raw.trim()).filter(Boolean)) {
    const lead = /^\*\*(?<lead>.+?)\*\*\s*(?<rest>.*)$/s.exec(paragraph)?.groups, last = sections.at(-1)
    if (!lead) {
      if (last) last.body += `\n\n${paragraph}`
      else sections.push({ label: 'body', tag: '', headline: '', body: paragraph })
      continue
    }
    const text = lead.lead!.trim(), cut = text.startsWith('Amended') ? text.indexOf(': ') : -1
    sections.push({ label: /^(this )?amends/i.test(text) ? 'amends' : firstWord(text), tag: cut < 0 ? trimEnd(text, '.:') : text.slice(0, cut), headline: cut < 0 ? '' : trimEnd(text.slice(cut + 2), '.'), body: lead.rest!.trim() })
  }
  return sections
}

/** A log of fixes whose fields are paragraphs in the form that `fixesOf` reads. */
export const leadsAsFields = (markdown: string): string => markdown.replace(/^\*\*([^*\r\n]+?)\.\*\* /gm, '- **$1:** ')

/** A log of fixes, `## date - title (ID)` each, with `- **Field:**` for its sections. */
export function fixesOf(markdown: string): ProjectRecord[] {
  const titled = headingsOf(markdown).flatMap(({ heading, body }) => {
    const exact = fixHeading.exec(heading)?.groups, date = isoDate.exec(heading)?.[0]
    const title = exact ? exact.title!.trim() : date === undefined ? '' : heading.slice(3).replace(/\s*\((since )?\d{4}-\d{2}-\d{2}\)\s*$/, '').trim()
    return title ? [{ title, date: dateOf(exact?.date ?? date), body }] : []
  })
  return titled.map(({ title, date, body }, i) => ({ key: numbered('F', i), kind: 'fix', title, ...(date && { date }), cites: [], amends: [], sections: fieldsOf(body) }))
}

function fieldsOf(body: string): RecordSection[] {
  const fields: { label: string; text: string }[] = []
  for (const line of body.split('\n')) {
    const field = /^-\s+\*\*(?<label>[^*:]+):\*\*\s*(?<rest>.*)$/s.exec(line)?.groups
    if (field) fields.push({ label: /^root/i.test(field.label!) ? 'root' : firstWord(field.label!), text: field.rest! })
    else if (fields.length > 0) fields.at(-1)!.text += `\n${line}`
    else if (line.trim()) fields.push({ label: 'body', text: line })
  }
  return fields.map(({ label, text }) => ({ label, tag: label, headline: '', body: text.trim() })).filter((section) => section.body)
}

/** An archive of tasks: every heading that ends in a date, and the decisions named beside it. */
export function archiveOf(markdown: string): ProjectRecord[] {
  const dated = headingsOf(markdown).flatMap(({ heading, body }) => {
    const head = heading.slice(3).trim(), end = /\((?<date>\d{4}-\d{2}-\d{2})(?<rest>[^)]*)\)\s*$/.exec(head)
    return end && head && body.trim() ? [{ head: head.slice(0, end.index).trim(), date: dateOf(end.groups!.date), rest: end.groups!.rest!, body: body.trim() }] : []
  })
  return dated.map(({ head, date, rest, body }, i) => {
    const dash = head.indexOf(' — '), title = dash > 0 && !head.slice(0, dash).includes(' ') ? head.slice(dash + 3).trim() : head
    return { key: numbered('A', i), kind: 'archive', title, ...(date && { date }), cites: unique(decisionsIn(rest)), amends: [], sections: [{ label: 'body', tag: '', headline: '', body }] }
  })
}

/** Every decision that a record names, but not itself. */
export const namesIn = ({ key, amends, cites, sections }: ProjectRecord): string[] =>
  unique([...amends, ...cites, ...sections.flatMap(({ tag, headline, body }) => decisionsIn(`${tag} ${headline} ${body}`))].filter((other) => other !== key))
