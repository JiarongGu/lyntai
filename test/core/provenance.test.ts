// The bits that tell which policies computed what is stored.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../src/core/errors.ts'
import { dsr, structuralSalience } from '../../src/core/policies/index.ts'
import { checkProvenance, fitsProvenance, packProvenance, unpackProvenance } from '../../src/core/provenance.ts'

/** The bit of a curve that is gone, which entries can still carry. */
const retired = 1

test('a stored value fits if it has every bit that is required', () => {
  assert.equal(fitsProvenance(0b101, 0b100), true)
  assert.equal(fitsProvenance(0b101, 0b101), true)
  assert.equal(fitsProvenance(0b101, 0b010), false)
  assert.equal(fitsProvenance(0, 0), true)
  assert.equal(fitsProvenance(0, 1), false)
  assert.equal(fitsProvenance(0b001, 0b011), false)
  assert.equal(fitsProvenance(0b011, 0b111), false)
  assert.equal(fitsProvenance(2 ** 52 + 2, 2 ** 52), true)
  assert.equal(fitsProvenance(2, 2 ** 33), false)
})

test('packing combines the bits of all', () => {
  assert.equal(packProvenance([0b001, 0b010, 0b100]), 0b111)
  assert.equal(packProvenance([]), 0)
  assert.equal(packProvenance(new Set([0b001, 0b100])), 0b101)
  assert.equal(packProvenance([1, 2 ** 40, 2 ** 40, 2 ** 52]), 2 ** 52 + 2 ** 40 + 1)
})

test('packing never makes a negative number, or one that is not exact', () => {
  assert.equal(packProvenance([-(2 ** 63), -1, 2 ** 62, 2 ** 63]), (1n << 63n) - 1n)
  assert.equal(packProvenance([2 ** 53, 2 ** 63]), 1n << 53n)
  assert.equal(unpackProvenance(-1n), (1n << 63n) - 1n)
  assert.equal(packProvenance([1, 1n << 62n]), (1n << 62n) + 1n)
  assert.ok(fitsProvenance((1n << 62n) + 1n, 1n << 62n))
  assert.equal(fitsProvenance(-1, Number.MAX_SAFE_INTEGER), true)
})

const isSingleBit = (value: number | bigint): boolean => (typeof value === 'bigint' || Number.isInteger(value)) && value > 0 && value.toString(2).replaceAll('0', '') === '1'

test('the curve of this package declares exactly one bit', () => assert.ok(isSingleBit(dsr().provenance)))

test('the curve of this package does not declare the bit of the one that is gone', () => assert.notEqual(dsr().provenance, retired))

test('the salience policy of this package declares exactly one bit', () => assert.ok(isSingleBit(structuralSalience().provenance)))

test('each family of shipped policies has unique single bits and a consumer cannot claim one', () => {
  for (const family of [[dsr()], [structuralSalience()]]) {
    const bits = family.map(policy => policy.provenance)
    assert.ok(bits.every(isSingleBit))
    assert.equal(new Set(bits).size, bits.length)
    assert.throws(() => checkProvenance([3], () => 'invalid'), /single bit/)
    assert.throws(() => checkProvenance([...bits, bits[0]!], i => `policy ${i}`), ArgumentError)
  }
})

test('the bit in use and the one that is gone stay valid beside each other', () => {
  assert.ok(isSingleBit(retired))
  assert.notEqual(retired, dsr().provenance)
  checkProvenance([retired, dsr().provenance], (i) => (i === 0 ? 'halfLife (retired)' : 'dsr'))
})

const refused = (bits: number[], describe: (i: number) => string, ...said: RegExp[]): void => {
  assert.throws(() => checkProvenance(bits, describe), (error) => {
    assert.ok(error instanceof ArgumentError)
    for (const part of said) assert.match(error.message, part)
    return true
  })
}

test('no bit is refused', () => refused([0], () => 'somePolicy', /somePolicy/, /None/))

test('several bits in one are refused', () => {
  refused([0x3], () => 'somePolicy', /somePolicy/, /single bit/)
  for (const bad of [-1, 0.5, 2 ** 40 + 1]) refused([bad], () => 'somePolicy', /single bit/)
})

test('a bit past 62 is refused', () => {
  refused([2 ** 63], () => 'somePolicy', /somePolicy/, /63/)
  checkProvenance([2 ** 52, 2 ** 53, 1n << 62n], () => 'somePolicy')
})

test('a policy of an application that takes a bit in use is refused', () => refused([retired, retired], (i) => (i === 0 ? 'halfLife' : 'someConsumerPolicy'), /halfLife/, /someConsumerPolicy/))

test('two policies of one name can share a bit', () => checkProvenance([retired, retired], () => 'halfLife'))
