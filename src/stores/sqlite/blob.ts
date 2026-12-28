// A vector in a column: as bytes, four to a number with the lowest first, and beside them as text for whoever reads the file.

import { trim } from '../../core/text/search-terms.ts'

export const blobOf = (vector: Float32Array): Uint8Array => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength)

/** `undefined` if the bytes are no whole number of numbers. The bytes of a row are nobody else's, so they needn't be copied. */
export function vectorOf(blob: Uint8Array): Float32Array | undefined {
  if (blob.byteLength % 4 !== 0) return undefined
  return blob.byteOffset % 4 === 0 ? new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4) : new Float32Array(Uint8Array.from(blob).buffer)
}

/** With no more digits than it takes to read the same number again, as the .NET library writes it. */
export function textOf(vector: Float32Array): string {
  return `[${Array.from(vector, (value) => {
    if (Number.isInteger(value)) return String(value)
    let digits = 6
    while (Math.fround(Number(value.toPrecision(digits))) !== value) digits++
    return String(Number(value.toPrecision(digits)))
  }).join(',')}]`
}

const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i

/** The numbers between the brackets, or `undefined` for a text that is no list of numbers. */
export function vectorIn(text: string): Float32Array | undefined {
  const open = text.indexOf('[')
  const close = text.lastIndexOf(']')
  if (open < 0 || close < open) return undefined
  const inner = text.slice(open + 1, close)
  if (inner === '') return new Float32Array()
  // a comma at the end is let pass
  const values = (inner.endsWith(',') ? inner.slice(0, -1) : inner).split(',').map(trim)
  return values.every((value) => number.test(value)) ? Float32Array.from(values, Number) : undefined
}
