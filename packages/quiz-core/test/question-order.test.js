import { describe, it } from 'node:test';
import assert from 'node:assert';
import { randomInt } from 'node:crypto';
import { createOrderDealer, findCycle, listOrders, numbersIn, predecessorsOf } from '../src/question-order.js';
import { isPermutation } from '../src/ordering.js';

const free = (n) => Array.from({ length: n }, () => []);

/** Whether every question comes after all of its predecessors. */
const respects = (order, predecessors) =>
  predecessors.every((before, index) => before.every((other) => order.indexOf(other) < order.indexOf(index)));

describe('the constraints of an exam', () => {
  it('reads after as one number or a list, and turns numbers into indices', () => {
    assert.deepStrictEqual(numbersIn(undefined), []);
    assert.deepStrictEqual(numbersIn(3), [3]);
    assert.deepStrictEqual(numbersIn([3, 4]), [3, 4]);
    assert.deepStrictEqual(
      predecessorsOf([{ number: 10 }, { number: 20, after: 10 }, {}, { after: [20, 10, 20] }]),
      [[], [0], [], [1, 0]]
    );
    assert.deepStrictEqual(predecessorsOf([{ after: 7 }]), [[]], 'a number nobody has');
  });

  it('finds questions that wait for each other', () => {
    assert.strictEqual(findCycle([[], [0], [0, 1]]), null);
    assert.deepStrictEqual(findCycle([[0]]), [0]);
    assert.deepStrictEqual(findCycle([[], [3], [1], [2]]), [1, 3, 2]);
  });

  it('lists every order that respects them, or says that there are too many', () => {
    assert.strictEqual(listOrders(free(3)).length, 6);
    assert.deepStrictEqual(listOrders([[], [0], [1]]), [[0, 1, 2]]);
    assert.deepStrictEqual(listOrders([[], [0], []]).map(String).sort(), ['0,1,2', '0,2,1', '2,0,1']);
    assert.strictEqual(listOrders(free(5), 119), null);
    assert.strictEqual(listOrders(free(5), 120).length, 120);
    assert.strictEqual(listOrders(free(8)), null);
  });

  it('gives up on orders that are few but expensive to list', () => {
    // 6 free questions, then 194 in a fixed row: 720 orders of 200 steps each.
    const predecessors = [...free(6), ...Array.from({ length: 194 }, (_, i) =>
      (i === 0 ? [0, 1, 2, 3, 4, 5] : [i + 5]))];
    const started = performance.now();
    assert.strictEqual(listOrders(predecessors), null);
    assert.ok(performance.now() - started < 2000);
    const order = createOrderDealer(predecessors, randomInt)();
    assert.ok(isPermutation(order, 200) && respects(order, predecessors));
  });
});

describe('createOrderDealer', () => {
  it('deals every possible order before one comes up again', () => {
    for (const predecessors of [free(4), [[], [0], [], [2]], [[1], [], [], [], [0, 2]]]) {
      const total = listOrders(predecessors).length;
      const deal = createOrderDealer(predecessors, randomInt);
      for (let round = 0; round < 2; round++) {
        const dealt = Array.from({ length: total }, deal);
        assert.strictEqual(new Set(dealt.map(String)).size, total);
        assert.ok(dealt.every((order) => respects(order, predecessors)));
      }
    }
  });

  it('gives a whole hall different orders of a longer exam, each respecting the constraints', () => {
    const predecessors = free(12);
    predecessors[3] = [0, 7];
    predecessors[0] = [11];
    const deal = createOrderDealer(predecessors, randomInt);
    const dealt = Array.from({ length: 500 }, deal);
    assert.strictEqual(new Set(dealt.map(String)).size, 500);
    assert.ok(dealt.every((order) => isPermutation(order, 12) && respects(order, predecessors)));
    // Every question without predecessors comes first for somebody.
    assert.deepStrictEqual(
      [...new Set(dealt.map(([first]) => first))].sort((a, b) => a - b),
      [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]
    );
  });

  it('draws again when an order is taken, and gives up rather than hang', () => {
    // Always the first ready question: the same order every time.
    const deal = createOrderDealer(free(9), () => 0);
    assert.deepStrictEqual(deal(), deal());
  });

  it('hands out copies, so that no student can change the order of another', () => {
    const deal = createOrderDealer([[]], randomInt);
    deal().push(99);
    assert.deepStrictEqual(deal(), [0]);
  });
});
