import { describe, it } from 'node:test';
import assert from 'node:assert';
import { randomInt } from 'node:crypto';
import { invertOrder, isIdentity, isPermutation, randomPermutation, shuffledOrder } from '../src/ordering.js';

/** A small seeded generator, so that a failure can be reproduced. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('shuffledOrder', () => {
  it('is a permutation, and never the correct order', () => {
    const random = seeded(42);
    for (let n = 2; n <= 10; n++) {
      for (let run = 0; run < 500; run++) {
        const order = shuffledOrder(n, random);
        assert.ok(isPermutation(order, n), JSON.stringify(order));
        assert.ok(!isIdentity(order), `n=${n}: ${JSON.stringify(order)}`);
      }
    }
  });

  it('rotates a shuffle that came out as the identity', () => {
    // A generator that always returns 0.999... swaps nothing: the identity.
    assert.deepStrictEqual(shuffledOrder(4, () => 0.9999), [1, 2, 3, 0]);
    assert.deepStrictEqual(shuffledOrder(2, () => 0.9999), [1, 0]);
  });

  it('reaches every other order', () => {
    const random = seeded(7);
    const seen = new Set();
    for (let run = 0; run < 2000; run++) seen.add(shuffledOrder(3, random).join());
    // 3! = 6 orders, less the correct one.
    assert.deepStrictEqual([...seen].sort(), ['0,2,1', '1,0,2', '1,2,0', '2,0,1', '2,1,0']);
  });
});

describe('randomPermutation', () => {
  it('is a permutation of every size', () => {
    for (let n = 0; n <= 10; n++) {
      assert.ok(isPermutation(randomPermutation(n, randomInt), n));
    }
  });

  it('draws every order, the identity included, about equally often', () => {
    // 3 items, 6 orders, 6000 draws: each order about 1000 times.
    const counts = new Map();
    for (let run = 0; run < 6000; run++) {
      const key = randomPermutation(3, randomInt).join();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    assert.strictEqual(counts.size, 6);
    assert.ok(counts.has('0,1,2'));
    for (const count of counts.values()) assert.ok(count > 800 && count < 1200, String(count));
  });
});

describe('isPermutation', () => {
  it('accepts each index exactly once', () => {
    assert.strictEqual(isPermutation([2, 0, 1], 3), true);
    assert.strictEqual(isPermutation([0], 1), true);
  });

  it('rejects anything else a participant might send', () => {
    for (const value of [
      [], [0, 1], [0, 1, 2, 3], [0, 0, 1], [0, 1, 3], [0, 1, -1], [0, 1, 1.5],
      ['0', '1', '2'], [0, 1, null], null, undefined, 42, '012', { 0: 0, 1: 1, 2: 2, length: 3 }
    ]) {
      assert.strictEqual(isPermutation(value, 3), false, JSON.stringify(value));
    }
  });
});

describe('invertOrder', () => {
  it('says where each item is shown', () => {
    // Position 0 shows item 2, position 1 item 0, position 2 item 1.
    assert.deepStrictEqual(invertOrder([2, 0, 1]), [1, 2, 0]);
    assert.deepStrictEqual(invertOrder(invertOrder([3, 1, 0, 2])), [3, 1, 0, 2]);
  });
});
