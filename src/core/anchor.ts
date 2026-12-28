// Where an imported entry stands, given how far behind it was: as far behind on every store. An age that is no finite number is
// read as 0, and one that is too large as the largest there is, since a file can say anything.

/** A mark this far away can still be subtracted from a head exactly. */
const markRange = Math.floor(Number.MAX_SAFE_INTEGER / 4)

/** For a mark that counts, such as writes. Halves are rounded away from 0. */
export function anchorWhole(head: number, age: number): number {
  if (!Number.isFinite(age)) return head
  const whole = Math.trunc(age) + (Math.abs(age - Math.trunc(age)) >= 0.5 ? Math.sign(age) : 0)
  return Math.abs(whole) <= markRange ? head - whole : whole > 0 ? -markRange : markRange
}

/** For the position, which has fractions. */
export const anchorPosition = (head: number, age: number): number => (Number.isFinite(age) ? head - age : head)

const day = 86_400_000
const earliest = Date.parse('0001-01-01T00:00:00.000Z')
const latest = Date.parse('9999-12-31T23:59:59.999Z')

/** For a time. A negative number of days is a time after the head. From year 1 to year 9999, as far as every store can keep. */
export function anchorTime(head: Date, days: number): Date {
  if (!Number.isFinite(days)) return head
  return new Date(Math.min(Math.max(Math.round(head.getTime() - days * day), earliest), latest))
}
