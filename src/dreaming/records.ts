// What a dream reads, how it is told to, and what it proposes.

import { ArgumentError } from '../core/errors.ts'
import type { Cancel, Prompt } from '../core/models.ts'
import { contentKey } from '../core/keys.ts'
import { onlyKnown, requireCount } from '../core/options.ts'
import type { Grade, Relation } from '../core/records.ts'
import { byteLength } from './json.ts'
import { wordings, type Asked, type DreamWording } from './words.ts'

// ——— what it reads ———

/** An original as a dream reads it. */
export interface DreamSource {
  /** `note/`, `event/`, `log/` or `graph/` and the ID there. */
  key: string
  kind: string
  text: string
  createdAt: Date
  revision?: number
  grade: Grade
  /** Place of an event in its thread. */
  sequence?: number
}

/** An original that a change rests on. */
export interface DreamEvidence {
  key: string
  /** The cited passage. `''` once a fold deleted the original. */
  quote: string
  createdAt?: Date
  revision?: number
}

// ——— what it proposes ———

export type DreamFeedback = 'confirmed' | 'corrected' | 'wrong-answer'

export interface DreamChange {
  /** `confirmation` and `correction` are verdicts on an earlier intuition. */
  kind: 'rule' | 'topic' | 'merge' | 'link' | 'confirmation' | 'correction'
  text: string
  /** `''` if none was given. */
  reason: string
  evidence: readonly DreamEvidence[]
  /** Which of the generation's calls proposed it. Absent for a merge of identical texts, which needs no model. */
  callIndex?: number
  /** Keys of the earlier dreams it cites. */
  parents: readonly string[]
  parentDates: Readonly<Record<string, Date>>
  /** When it was first proposed, once a later generation has taken it over. */
  originDate?: Date
  /** When it was proposed, for an intuition: something in it isn't stated by its sources. */
  intuitionAt?: Date
  /** Key of the earlier dream it takes the place of. */
  revises?: string
  /** Key of the retired dream it was made anew for. */
  rebuilds?: string
  feedback?: DreamFeedback
  /** The model holds this rule to be general, and it is short enough for the context. */
  promote: boolean
  /** Its text is in the context. */
  accepted: boolean
  /** The generation that proposed it. */
  origin?: string
  /** What the first original of a link says of the second, if a host said so. */
  relation?: Relation
}

/** What a dream is known by: its exact text. */
export const keyOf = ({ text }: Pick<DreamChange, 'text'>): string => `dream/${contentKey(text)}`
/** The text as it is told, with the mark of an intuition. */
export const displayText = ({ text, intuitionAt }: Pick<DreamChange, 'text' | 'intuitionAt'>): string => (intuitionAt ? `[intuition] ${text}` : text)

/** The first of those that share a key. */
export function distinctBy<T>(all: readonly T[], keyOf: (one: T) => string): T[] {
  const seen = new Set<string>()
  return all.filter((one) => !seen.has(keyOf(one)) && seen.add(keyOf(one)))
}

export interface DreamUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  costUsd?: number
}

/** Return the model text, or include the attempt that answered and its usage. Use failure for an unsuccessful attempt. */
export type DreamAsk = (prompt: Prompt, cancel?: Cancel) => Promise<string | {
  provider?: string
  model?: string
  usage?: DreamUsage
  text?: string
  failure?: string
}>

export interface DreamCall {
  /** Which function was asked. */
  client: string
  /** Present if the application reported who answered. */
  provider?: string
  model?: string
  usage?: DreamUsage
  /** What was wrong with the call or with some of its proposals. */
  issue?: string
  /** `readable` can still have rejected proposals. `invalid-response` isn't the JSON that was asked for. `failed` is an error of `ask`. */
  status: 'unknown' | 'readable' | 'invalid-response' | 'failed'
  /** How many of its proposals were refused. */
  rejected: number
  /** It checked proposals, or reviewed intuitions. */
  checking: boolean
}

/** A dream that lost what it was built on, to be made anew from these originals. */
export interface DreamRebuild {
  key: string
  sources: readonly string[]
}

/** One dream as it was proposed and approved. */
export interface DreamGeneration {
  id: string
  proposedAt: Date
  /** What each original was when it was read, by its key. */
  inputs: Readonly<Record<string, string>>
  changes: readonly DreamChange[]
  calls: readonly DreamCall[]
  /** How many originals a later dream still has to read. */
  skippedSources: number
  /** Their keys: too large, without a second text beside them, past the limit of calls, or in a window without a usable answer. */
  deferred: readonly string[]
  /** With `bothEnds`, whether the next dream begins with the oldest. */
  oldestNext: boolean
  deleteOriginals: boolean
  /** What it took over from the generation before. */
  retained: readonly DreamChange[]
  rebuilds: readonly DreamRebuild[]
}

/** Everything a generation tells: what it took over and what it added. */
export const outputsOf = ({ retained, changes }: Pick<DreamGeneration, 'retained' | 'changes'>): DreamChange[] => [...retained, ...changes.filter((change) => change.feedback === undefined)]

/** Who answered, each once. `model-free` without a call, `unobserved` where nobody noted it. */
export const tiersOf = ({ calls }: Pick<DreamGeneration, 'calls'>): string[] =>
  (calls.length === 0 ? ['model-free'] : [...new Set(calls.map(({ provider, model }) => (provider === undefined ? 'unobserved' : `${provider}/${model ?? '(default)'}`)))])

// ——— how it is told to ———

/** Switches of a recipe. What is left out is off. */
export interface DreamRecipe {
  /** Rows of number, kind, date and text alone, with what all of them share stated once. Off, a row has every field. */
  compactRows?: boolean
  /** A row names the rows it is linked to already. Needs `compactRows`. */
  linkedRows?: boolean
  /** A link has to say what it is good for. A check that is made anyway judges the links it has room for. */
  linkUse?: boolean
  /** Begin windows only with what wasn't read yet, oldest first. Off, every original is read again by every dream. */
  increment?: boolean
  /**
   * Beside each new original only the three nearest of those that were read, and at most three earlier dreams for every 200 rows,
   * but at least one. Needs `increment`.
   */
  nearestOnly?: boolean
  /** Take turns between the newest and the oldest of what wasn't read. Needs `nearestOnly`. */
  bothEnds?: boolean
  /**
   * What was read before comes back through the dreams that tell of it, each once and by its text alone. Only the nearest read
   * original of each new one is shown itself, for a link needs both its originals. Off, an earlier dream comes with all the originals
   * it rests on, or not at all. Needs `nearestOnly`.
   */
  throughDreams?: boolean
  /**
   * Compare texts by runs of two and three characters too, as a search does, in scripts without spaces. Off, a clause of Chinese is
   * one word, so two of them are hardly ever close.
   */
  characterRuns?: boolean
}
const switches = ['compactRows', 'linkedRows', 'linkUse', 'increment', 'nearestOnly', 'bothEnds', 'throughDreams', 'characterRuns'] as const satisfies (keyof DreamRecipe)[]

/**
 * `incremental` is the default. A dream costs what was added since the last one, and not what the memory holds. `checked` has no
 * switch on. `lean` is `incremental` with earlier dreams in place of most of what they tell of.
 */
export const dreamRecipes = {
  incremental: { compactRows: true, linkedRows: true, linkUse: true, increment: true, nearestOnly: true },
  checked: {},
  lean: { compactRows: true, linkedRows: true, linkUse: true, increment: true, nearestOnly: true, throughDreams: true, characterRuns: true },
} as const satisfies Record<string, DreamRecipe>

/**
 * How hard another call judges each proposal by its sources. `'hard'` audits every claim, and a merge has to keep all that it
 * merges. `'soft'` refuses only what contradicts its sources, or says of one thing what they say of another. With either, what the
 * sources don't state becomes an intuition. `false` makes no such call.
 */
export type DreamCheck = 'hard' | 'soft' | false

const measured = { windowSize: 200, maxTokens: 4096, maxPromptBytes: 240_000, maxCalls: 80 } as const

/**
 * Recipes with the options they were measured with for the .NET library, on one memory of 2,182 entries and 60 questions. None of
 * them has been shown to answer more than the originals alone by more than chance, so measure with your own questions.
 */
export const dreamPresets = {
  /**
   * The default recipe and check, with larger prompts than the default ones. Over six dreams of a growing memory it took 38 % of the
   * input of `increment` alone. It gave 1.60 to 1.95 right answers per 1,000 tokens, depending on the model that dreamt, against
   * 1.82 to 1.95 for the originals. That was before the instructions held a rule to the occasion it came from.
   */
  incremental: { ...measured, recipe: dreamRecipes.incremental, check: 'soft' },
  /** Every original in full rows with the hard check, in the words of today. Measured only as `v7`. */
  checked: { ...measured, recipe: dreamRecipes.checked, check: 'hard' },
  /**
   * The second version: full rows, no check, and a reason for every proposal. One generation. By lookup 96.4 % of the answers were
   * right with 2.13 per 1,000 tokens, against 93.7 % and 1.96 for the originals. By wander 88.1 % and 1.68 against 88.2 % and 1.36.
   * With the check of `v7` on it, all of these were lower.
   */
  v2: { ...measured, recipe: dreamRecipes.checked, check: false, instructions: 'v2' },
  /**
   * The seventh version: full rows, and a check of every claim and speaker. Three generations. By lookup 91.4 to 94.9 % of the
   * answers were right with 1.96 to 2.01 per 1,000 tokens, by wander 88.0 to 92.7 % with 1.48 to 1.63.
   */
  v7: { ...measured, recipe: dreamRecipes.checked, check: 'hard', instructions: 'v7' },
} as const satisfies Record<string, Omit<DreamOptions, 'preset' | 'deleteOriginals'>>
export type DreamPreset = keyof typeof dreamPresets

/**
 * Who does each kind of work of a dream, by the names in `clients`. What is left out is done by the `client` of the dream, or by
 * `ask`, but for `shorten`, which is then not done.
 */
export interface DreamJobs {
  /**
   * Picks the passages that matter from each long original that a window is about to show, for `connect` to read in its place. It has
   * to understand one text at a time and to copy exactly, and what isn't in the original is left out. Each is asked for once, see
   * `headline` and `keepHeadline` of the policy.
   */
  shorten?: string
  /** Finds what belongs together among many rows and writes it down. It has to hold all of them in mind and to infer. */
  connect?: string
  /** Compares one proposal at a time with the few originals it cites. It has to read closely, and needs nothing beyond them. */
  check?: string
  /** Compares earlier guesses with what is new. `false` asks nobody, and a guess is then settled by a later dream or by you. */
  review?: string | false
}
const jobNames = ['shorten', 'connect', 'check', 'review'] as const satisfies (keyof DreamJobs)[]

export interface DreamOptions {
  /** Select a named model function for this generation, including checks and reviews. Defaults to the journal's ask. */
  client?: string
  /** Give some of the work to other named functions, or leave it out. */
  jobs?: DreamJobs
  /** Start from the options of a measured recipe. Others given here take precedence. */
  preset?: DreamPreset
  /** Most rows of a prompt, with those of earlier dreams. Defaults to 12. */
  windowSize?: number
  /** Most tokens of a reply. Defaults to 1,536. Passed on to `ask`. */
  maxTokens?: number
  /** Most UTF-8 bytes of a prompt with its instructions and schema. Defaults to 32,768. An original that doesn't fit is never cut. */
  maxPromptBytes?: number
  /** Most calls of one dream, with checks and failures. Defaults to 8. */
  maxCalls?: number
  /** Defaults to `dreamRecipes.incremental`. */
  recipe?: DreamRecipe
  /** Defaults to `'soft'`. */
  check?: DreamCheck
  /** Defaults to `'current'`. */
  instructions?: DreamWording
  /** Ask once more for an unreadable answer, within the same budgets. */
  retryInvalid?: boolean
  /** Return the individual rejected proposals on the plan. */
  explainRejections?: boolean
  /** Delete what was summarized once the dream is applied. That can't be undone. Needs a check. Defaults to false. */
  deleteOriginals?: boolean
}
const optionNames = ['client', 'jobs', 'preset', 'windowSize', 'maxTokens', 'maxPromptBytes', 'maxCalls', 'recipe', 'check', 'instructions', 'deleteOriginals', 'retryInvalid', 'explainRejections'] as const satisfies (keyof DreamOptions)[]

/** What of a prompt is counted, and how much there is room for. */
export interface Room {
  sizeOf(text: string): number
  /** Beside these instructions. */
  beside(asked: Asked): number
}

/** Options once all of them are known. */
export interface PlanOptions extends Required<Omit<DreamOptions, 'client' | 'preset' | 'maxPromptBytes' | 'recipe'>> {
  recipe: Required<DreamRecipe>
  room: Room
}

export const withinBytes = (most: number): Room => ({ sizeOf: byteLength, beside: ({ instructions, schema }) => most - byteLength(instructions) - byteLength(schema) - 2 })

const present = <T extends object>(some: T): T => Object.fromEntries(Object.entries(some).filter(([, value]) => value !== undefined)) as T

export function planOptions(given: DreamOptions): PlanOptions {
  onlyKnown('dream', given, optionNames)
  const { preset } = given
  if (preset !== undefined && !Object.hasOwn(dreamPresets, preset)) throw new ArgumentError(`There is no preset '${preset}'. There are ${Object.keys(dreamPresets).join(', ')}.`)
  const { windowSize = 12, maxTokens = 1536, maxPromptBytes = 32_768, maxCalls = 8, check = 'soft', instructions = 'current', deleteOriginals = false, recipe: chosen = dreamRecipes.incremental }: DreamOptions =
    { ...(preset === undefined ? {} : dreamPresets[preset]), ...present(given) }
  for (const [name, value] of Object.entries({ windowSize, maxTokens, maxPromptBytes, maxCalls })) requireCount(value, 1, 'dream', name, 'without it a dream could read nothing.')
  onlyKnown('recipe', chosen, switches)
  for (const name of switches) {
    if (chosen[name] !== undefined && typeof chosen[name] !== 'boolean') throw new ArgumentError(`recipe.${name} must be a boolean.`)
  }
  const recipe = Object.fromEntries(switches.map((name) => [name, chosen[name] === true])) as Required<DreamRecipe>
  if ((recipe.linkedRows && !recipe.compactRows) || (recipe.nearestOnly && !recipe.increment) || (recipe.bothEnds && !recipe.nearestOnly) || (recipe.throughDreams && !recipe.nearestOnly)) {
    throw new ArgumentError('A switch that would change nothing is refused: linkedRows needs compactRows, nearestOnly needs increment, and bothEnds and throughDreams need nearestOnly.')
  }
  if (check !== 'hard' && check !== 'soft' && check !== false) throw new ArgumentError(`check is 'hard', 'soft' or false, and not '${String(check)}'`)
  if (!Object.hasOwn(wordings, instructions)) throw new ArgumentError(`There are no instructions '${instructions}'. There are ${Object.keys(wordings).join(', ')}.`)
  if (deleteOriginals && !check) throw new ArgumentError('What takes the place of originals that are deleted has to be checked.')
  const { retryInvalid = false, explainRejections = false, jobs = {} } = given
  onlyKnown('jobs', jobs, jobNames)
  if (deleteOriginals && (recipe.throughDreams || jobs.shorten !== undefined)) throw new ArgumentError('A fold has to read all that it replaces, so it goes without throughDreams and jobs.shorten.')
  for (const name of jobNames) {
    const by = jobs[name]
    if (by !== undefined && typeof by !== 'string' && !(name === 'review' && by === false)) throw new ArgumentError(`jobs.${name} is the name of a client${name === 'review' ? ' or false' : ''}, and not '${String(by)}'.`)
  }
  for (const [name, value] of Object.entries({ retryInvalid, explainRejections })) {
    if (typeof value !== 'boolean') throw new ArgumentError(`dream.${name} must be a boolean.`)
  }
  return { jobs, windowSize, maxTokens, maxCalls, check, instructions, deleteOriginals, retryInvalid, explainRejections, recipe, room: withinBytes(maxPromptBytes) }
}
