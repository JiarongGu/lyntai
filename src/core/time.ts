import { ArgumentRangeError } from './errors.ts'

export function checkedTime(date: Date): number {
  const year = date.getUTCFullYear()
  if (!(year >= 1 && year <= 9999)) throw new ArgumentRangeError('Invalid date. The year must be between 1 and 9999.')
  return date.getTime()
}

export function expiry(now: Date, ttl?: number): Date | undefined {
  const at = checkedTime(now)
  if (ttl === undefined) return undefined
  const end = new Date(at + ttl)
  checkedTime(end)
  return end
}

const months = 'january february march april may june july august september october november december'.split(' ')
const days = 'sunday monday tuesday wednesday thursday friday saturday'.split(' ')
const named = (names: string[], word: string) => names.findIndex(name => name === word || name.slice(0, 3) === word)

/** Invariant calendar dates accepted from tools and hand-edited records. Files assume local time, tools assume UTC. */
export function instantOf(text: string, local = false): Date | undefined {
  let value = text.trim().toLowerCase()
  let weekday = -1
  value = value.replace(/^([a-z]+),\s+/, (all, name: string) => {
    weekday = named(days, name)
    return weekday < 0 ? all : ''
  })
  let zone = ''
  value = value.replace(/(?:\s+gmt|z|[+-]\d\d?(?::?\d\d)?)$/, (suffix, at: number) => {
    if (!suffix.includes('gmt') && suffix !== 'z' && !value.slice(0, at).includes(':') && !/^\d{4}-\d\d?-\d\d?$/.test(value.slice(0, at))) return suffix
    zone = suffix.trim()
    return ''
  }).trim()
  const time = /(^|t|\s+)(\d\d?):(\d\d)(?::(\d\d)(?:[.,](\d+))?)?\s*(am|pm)?$/.exec(value)
  let hour = Number(time?.[2] ?? 0)
  const minute = Number(time?.[3] ?? 0), second = Number(time?.[4] ?? 0), ms = Number((time?.[5] ?? '').slice(0, 3).padEnd(3, '0'))
  if (time) {
    if (time[1] === 't' && time[2]!.length !== 2) return undefined
    if (time[6]) {
      if (hour > 12) return undefined
      hour = hour % 12 + (time[6] === 'pm' ? 12 : 0)
    }
    value = value.slice(0, time.index).trim()
  }
  if (hour > 23 || minute > 59 || second > 59) return undefined
  let year: number, month: number, day: number
  if (!value && time) {
    const today = new Date()
    year = local ? today.getFullYear() : today.getUTCFullYear()
    month = (local ? today.getMonth() : today.getUTCMonth()) + 1
    day = local ? today.getDate() : today.getUTCDate()
  } else {
    value = value.replace(/^(\d{4})年(\d\d?)月(\d\d?)日$/, '$1-$2-$3')
    const ymd = /^(\d{4})[-/.](\d\d?|[a-z]+)(?:[-/.](\d\d?))?$/.exec(value)
    const mdy = /^(\d\d?|[a-z]+)[-/. ](?:(\d\d?),?[-/. ])?(\d{4})$/.exec(value)
    const dmy = /^(\d\d?)[- ]([a-z]+)[- ](\d{4})$/.exec(value)
    if (!ymd && !mdy && !dmy) return undefined
    const token = (ymd?.[2] ?? mdy?.[1] ?? dmy?.[2])!
    month = /^[a-z]/.test(token) ? named(months, token) + 1 : Number(token)
    day = Number(ymd?.[3] ?? mdy?.[2] ?? dmy?.[1] ?? 1)
    year = Number(ymd?.[1] ?? mdy?.[3] ?? dmy?.[3])
  }
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  if (!year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || (weekday >= 0 && date.getUTCDay() !== weekday)) return undefined
  if (!zone && local) {
    date.setFullYear(year, month - 1, day)
    date.setHours(hour, minute, second, ms)
  } else {
    const offset = /^([+-])(\d\d?)(?::?(\d\d))?$/.exec(zone)
    const minutes = Number(offset?.[3] ?? 0), shift = Number(offset?.[2] ?? 0) * 60 + minutes
    if (minutes > 59 || shift > 840) return undefined
    date.setUTCHours(hour, minute - (offset?.[1] === '-' ? -shift : shift), second, ms)
  }
  return date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999 ? date : undefined
}
