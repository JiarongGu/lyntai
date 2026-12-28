// Which policies computed what is stored, one bit each. As BigInt, since the operators of numbers see 32 bits only.

import { ArgumentError } from './errors.ts'

/** A signed 64-bit column. Values above the safe integer range use bigint. */
export type Provenance = number | bigint
const validBits = (1n << 63n) - 1n

/** Read a driver value without rounding a combination of high and low bits. */
export function readBits(value: string | Provenance): Provenance {
  const exact = BigInt(value)
  return Number.isSafeInteger(Number(exact)) ? Number(exact) : exact
}

/** Combine policy contributions. Bit 63 is the sign bit and never stored. */
export function packProvenance(bits: Iterable<Provenance>): Provenance {
  let packed = 0n
  for (const bit of bits) packed |= BigInt(bit)
  return readBits(packed & validBits)
}

/** Read a stored set of policy bits. */
export const unpackProvenance = (stored: Provenance): Provenance => readBits(BigInt(stored) & validBits)

/** Whether all of these policies had part in what is stored. */
export const fitsProvenance = (stored: Provenance, required: Provenance): boolean => (BigInt(stored) & validBits & BigInt(required)) === BigInt(required)

/** A JSON reviver for the integer columns of portable graph records and journal lines. */
export function reviveBits(key: string, value: unknown, context?: { source?: string }): unknown {
  // Signals may have the same names as the journal's bit fields. They are always doubles.
  if (key === 'signals' && value && typeof value === 'object') {
    for (const [name, signal] of Object.entries(value)) if (typeof signal === 'bigint') Reflect.set(value, name, Number(signal))
  }
  if (typeof value !== 'number' || Number.isSafeInteger(value)) return value
  if (key !== 'provenanceRetrievability' && key !== 'provenanceSalience' && key !== 'retrievability' && key !== 'salience') return value
  const raw = context?.source
  if (!raw || !/^-?\d{1,19}$/.test(raw)) return value
  return BigInt(raw)
}

/**
 * Refuse bits that couldn't be told apart later: none, several in one, one past 62, or one shared by policies of different names.
 * Two policies of one name can share theirs. `describe` names the policy at an index.
 */
export function checkProvenance(bits: readonly Provenance[], describe: (i: number) => string): void {
  const seen = new Map<bigint, string>()
  bits.forEach((bit, i) => {
    const name = describe(i)
    const hex = `0x${bit.toString(16).toUpperCase()}`
    if (bit === 0 || bit === 0n) throw new ArgumentError(`${name} declares provenance 0, which is None: nothing computed this. Every policy must declare its own bit.`)
    if ((typeof bit === 'number' && !Number.isInteger(bit)) || bit < 0 || (BigInt(bit) & (BigInt(bit) - 1n)) !== 0n) throw new ArgumentError(`${name} declares provenance ${hex}, which is not a single bit, so it could not be told from several policies at once.`)
    if (bit > validBits) throw new ArgumentError(`${name} declares provenance bit ${BigInt(bit).toString(2).length - 1}, which is never stored, so the policy would always read as None. Declare a bit from 32 to 62.`)
    const earlier = seen.get(BigInt(bit))
    if (earlier !== undefined && earlier !== name) throw new ArgumentError(`${name} and ${earlier} both declare provenance ${hex}, but they are different policies. It could not be told which of them ran.`)
    seen.set(BigInt(bit), name)
  })
}
