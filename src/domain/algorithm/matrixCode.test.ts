import { describe, expect, test } from 'vitest';
import { calculateMatrixCode, digitalRoot } from './matrixCode';

describe('digitalRoot', () => {
  test.each([
    [0, 0],
    [1, 1],
    [9, 9],
    [10, 1],
    [18, 9],
    [19, 1],
    [27, 9],
    [28, 1],
    [99, 9],
    [100, 1],
  ])('digitalRoot(%s) = %s', (input, expected) => {
    expect(digitalRoot(input)).toBe(expected);
  });

  test('returns values from 1 through 9 for positive integers', () => {
    for (let value = 1; value <= 1000; value += 1) {
      const result = digitalRoot(value);
      expect(result).toBeGreaterThanOrEqual(1);
      expect(result).toBeLessThanOrEqual(9);
    }
  });
});

describe('calculateMatrixCode', () => {
  test.each([
    [[7, 10, 1990], '1 7 1 9'],
    [[15, 8, 2000], '8 6 2 7'],
    [[31, 12, 1999], '3 4 1 8'],
    [[1, 1, 2000], '1 1 2 4'],
  ])('%s -> %s', ([day, month, year], expected) => {
    expect(calculateMatrixCode(day, month, year)).toBe(expected);
  });

  test.each([
    [0, 0, 0],
    [0, 10, 2000],
    [10, 0, 2000],
    [10, 10, 0],
  ])('returns empty output for incomplete input: %s/%s/%s', (day, month, year) => {
    expect(calculateMatrixCode(day, month, year)).toBe('');
  });
});

describe('numerical boundaries and determinism', () => {
  test.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    1.5,
    Number.MIN_VALUE,
    -1,
    Number.MAX_SAFE_INTEGER + 1,
  ])('digitalRoot rejects invalid or unsafe input: %s', (input) => {
    expect(digitalRoot(input)).toBe(0);
  });

  test('digitalRoot handles the largest safe integer', () => {
    const result = digitalRoot(Number.MAX_SAFE_INTEGER);
    expect(Number.isInteger(result)).toBe(true);
    expect(result).toBeGreaterThanOrEqual(1);
    expect(result).toBeLessThanOrEqual(9);
  });

  test.each([
    [[29, 2, 2000], '2 2 2 6'],
    [[29, 2, 2024], '2 2 8 3'],
    [[29, 2, 1900], ''],
    [[29, 2, 2023], ''],
  ])('Gregorian leap-year boundary: %s -> %s', ([day, month, year], expected) => {
    expect(calculateMatrixCode(day, month, year)).toBe(expected);
  });

  test.each([
    [Number.NaN, 10, 2000],
    [10, Number.POSITIVE_INFINITY, 2000],
    [10, 10, Number.NEGATIVE_INFINITY],
    [1.5, 10, 2000],
    [10, 10, Number.MAX_SAFE_INTEGER + 1],
  ])('calculateMatrixCode rejects invalid input: %s/%s/%s', (day, month, year) => {
    expect(calculateMatrixCode(day, month, year)).toBe('');
  });

  test('same valid input always produces the same output', () => {
    const input = [29, 2, 2024] as const;
    const expected = calculateMatrixCode(...input);

    for (let run = 0; run < 1000; run += 1) {
      expect(calculateMatrixCode(...input)).toBe(expected);
    }
  });
});
