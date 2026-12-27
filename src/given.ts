// What a model gives to a tool, and how it is told of a mistake: in words it can act on, for it cannot see what went on.

/** What a model is told where what it wrote is hidden from it as such: that has no number for it. */
export const keptUnseen = 'It is kept, and is not among what you can read here, so there is no \'id\' to give you.'

/** Something the model has to give in another way. */
export class Mistake extends Error {}

export class Given {
  readonly #all: Record<string, unknown>

  /** As an object, or as the text of one, which is how some programs hand it on. */
  constructor(given: unknown) {
    let all = given
    if (typeof given === 'string' && given.trim() !== '') try { all = JSON.parse(given) } catch { throw new Mistake('give one JSON object') }
    if (all === undefined || all === null || all === '') all = {}
    if (typeof all !== 'object' || Array.isArray(all)) throw new Mistake('give one JSON object')
    this.#all = all as Record<string, unknown>
  }

  has(name: string): boolean {
    return this.#all[name] !== undefined && this.#all[name] !== null
  }

  /** Nothing where it is missing or blank: a model leaves out so what it does not want to say. */
  text(name: string, most = Infinity): string | undefined {
    const value = this.#all[name]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string') throw new Mistake(`'${name}' is a text`)
    if (value.length > most) throw new Mistake(`'${name}' has ${value.length} characters, and ${most} are the most that is kept; say it shorter`)
    return value.trim() || undefined
  }

  needed(name: string, why: string, most?: number): string {
    return this.text(name, most) ?? fail(`say in '${name}' ${why}`)
  }

  number(name: string): number | undefined {
    const value = this.#all[name]
    if (value === undefined || value === null || value === '') return undefined
    const number = Number(typeof value === 'string' ? value.replace(/^\[(.*)\]$/, '$1') : value)
    return Number.isInteger(number) ? number : fail(`'${name}' is a whole number, and not ${JSON.stringify(value)}`)
  }

  /** One that cannot be read is said to be so. Taken for none, it would be thought to have been noted. A day by itself is a day here, where it begins, as every day is that is told. */
  date(name: string): Date | undefined {
    const text = this.text(name)
    if (text === undefined) return undefined
    const [, year, month, day = '01', time = ''] = /^(\d{4})-(\d\d)(?:-(\d\d))?(?!\d)([^]*)$/.exec(text) ?? [], own = [Number(year), Number(month) - 1, Number(day)] as const
    // where there is no such month, or no such day in it, JavaScript goes on counting into the next
    const there = new Date(Date.UTC(...own)), isThere = there.getUTCFullYear() === own[0] && there.getUTCMonth() === own[1] && there.getUTCDate() === own[2], date = time === '' ? new Date(...own) : new Date(text)
    return isThere && !Number.isNaN(date.getTime()) ? date : fail(`'${name}' is '${text.slice(0, 64)}', and no date such as 2026-11-15 or 2026-11-15T09:30:00Z; put it right or leave it out`)
  }

  list(name: string, most: number): unknown[] {
    const value = this.#all[name] ?? []
    if (!Array.isArray(value)) throw new Mistake(`'${name}' is a list`)
    if (value.length > most) throw new Mistake(`'${name}' names ${value.length}, and ${most} are the most; name fewer`)
    return value
  }
}

const fail = (message: string): never => { throw new Mistake(message) }

/** Runs what a tool does. What the model has to know of a mistake, or of a refusal of the memory, it is told; what went wrong with the file is no matter of the model's. */
export async function answered(work: () => Promise<unknown>): Promise<string> {
  try {
    const answer = await work()
    return typeof answer === 'string' ? answer : JSON.stringify(answer)
  } catch (error) {
    if (!(error instanceof Error) || (!(error instanceof Mistake) && (error as { code?: string }).code !== undefined)) throw error
    return JSON.stringify({ error: error.message })
  }
}
