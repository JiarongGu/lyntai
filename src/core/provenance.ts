// Which policies computed what is stored, one bit each. As BigInt, since the operators of numbers see 32 bits only.

import { ArgumentError } from './errors.ts'

/** Bits 0 to 52, all that a number holds exactly. */
const validBits = BigInt(Number.MAX_SAFE_INTEGER)

/** Combine the bits of several policies into the one number that is stored. Bits past 52 are left out. */
export const packProvenance = (bits: Iterable<number>): number => Number([...bits].reduce((packed, bit) => packed | BigInt(bit), 0n) & validBits)

/** Read a stored set of policy bits. */
export const unpackProvenance = (stored: number): number => Number(BigInt(stored) & validBits)

/** Whether all of these policies had part in what is stored. */
export const fitsProvenance = (stored: number, required: number): boolean => (BigInt(stored) & validBits & BigInt(required)) === BigInt(required)

/**
 * Refuse bits that couldn't be told apart later: none, several in one, one past 52, or one shared by policies of different names.
 * Two policies of one name can share theirs. `describe` names the policy at an index.
 */
export function checkProvenance(bits: readonly number[], describe: (i: number) => string): void {
  const seen = new Map<number, string>()
  bits.forEach((bit, i) => {
    const name = describe(i)
    const hex = `0x${bit.toString(16).toUpperCase()}`
    if (bit === 0) throw new ArgumentError(`${name} declares provenance 0, which is None: nothing computed this. Every policy must declare its own bit.`)
    if (!Number.isInteger(bit) || bit < 0 || (BigInt(bit) & (BigInt(bit) - 1n)) !== 0n) throw new ArgumentError(`${name} declares provenance ${hex}, which is not a single bit, so it could not be told from several policies at once.`)
    if (bit > Number.MAX_SAFE_INTEGER) throw new ArgumentError(`${name} declares provenance bit ${BigInt(bit).toString(2).length - 1}, which is never stored, so the policy would always read as None. Declare a bit from 32 to 52.`)
    const earlier = seen.get(bit)
    if (earlier !== undefined && earlier !== name) throw new ArgumentError(`${name} and ${earlier} both declare provenance ${hex}, but they are different policies. It could not be told which of them ran.`)
    seen.set(bit, name)
  })
}
