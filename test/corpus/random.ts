// The generator behind `new Random(seed)` in .NET, Knuth's subtractive one. The corpora were first generated and measured with it,
// so another one would make other texts and other numbers.

const most = 2_147_483_647

export interface Random {
  /** From 0 to 2147483646. */
  next(): number
  /** From 0, and below `max`. */
  below(max: number): number
  /** From `min`, and below `max`. */
  between(min: number, max: number): number
}

export function seededRandom(seed: number): Random {
  // 32-bit integers that wrap, as there
  const seeds = new Int32Array(56), kept = (value: number): number => (value < 0 ? value + most : value)
  let mj = (161_803_398 - Math.min(Math.abs(seed), most)) | 0, mk = 1
  seeds[55] = mj
  for (let i = 1, at = 0; i < 55; i++) {
    at = (at + 21) % 55
    seeds[at] = mk
    mk = kept((mj - mk) | 0)
    mj = seeds[at]!
  }
  for (let round = 1; round < 5; round++) for (let i = 1; i < 56; i++) seeds[i] = kept((seeds[i]! - seeds[1 + ((i + 30) % 55)]!) | 0)

  let at = 0, other = 21
  const next = (): number => {
    at = at === 55 ? 1 : at + 1
    other = other === 55 ? 1 : other + 1
    const difference = (seeds[at]! - seeds[other]!) | 0
    return (seeds[at] = kept(difference === most ? difference - 1 : difference))
  }
  const below = (max: number): number => Math.trunc(next() * (1 / most) * max)
  return { next, below, between: (min, max) => below(max - min) + min }
}
