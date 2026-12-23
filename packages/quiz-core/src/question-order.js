/**
 * The order an exam (`"mode": "exam"`) puts its questions in.
 *
 * Every student gets the questions in an order of their own, so that a glance
 * at the neighbour's screen shows another question. Some questions only make
 * sense after others. For those the author gives the earlier question a
 * `number` and names it in the later one:
 *
 *   { "number": 1, "text": "What is a hash function?", … },
 *   { "after": 1, "text": "Which property makes it one-way?", … }
 *
 * `after` is a number or a list of numbers, and means "at some point after",
 * not "right after": everything it does not say is left to chance. Together
 * the constraints are a partial order, and an order handed out here is a random
 * one that respects it.
 *
 * In here a question is its index in `questions`, and the constraints are its
 * predecessors: `predecessors[i]` lists the questions that come before `i`.
 *
 * Pure JavaScript, no Node imports, like ordering.js: the validator and the
 * authoring advice run in the browser as well.
 */

/** Numbers are labels, not positions; the bound only keeps them readable. */
export const MAX_QUESTION_NUMBER = 9999;

/** Up to this many possible orders (7 questions in any order), all are listed. */
const MAX_LISTED_ORDERS = 5040;

/**
 * How many steps the search for them may take: over three times what 7 free
 * questions need. A long quiz can hide a few thousand orders behind hundreds of
 * forced steps each, and the search runs while other rooms wait.
 */
const MAX_LISTING_STEPS = 50_000;

/** How often a random order that somebody already has is drawn again. */
const MAX_REDRAWS = 20;

/** The numbers in a question's `after`, as a list. */
export function numbersIn(after) {
  if (after === undefined) return [];
  return Array.isArray(after) ? after : [after];
}

/**
 * For each question, the indices of the questions that must come before it.
 * For questions that passed the validator; a number nobody has is skipped.
 *
 * @param {object[]} questions
 * @returns {number[][]}
 */
export function predecessorsOf(questions) {
  const indexOf = new Map();
  questions.forEach((question, index) => {
    if (question.number !== undefined) indexOf.set(question.number, index);
  });
  return questions.map((question) => {
    const before = numbersIn(question.after).map((number) => indexOf.get(number));
    return [...new Set(before.filter((index) => index !== undefined))];
  });
}

/**
 * Questions that wait for each other in a circle, or null: `[a, b, c]` means
 * that a comes after b, b after c, and c after a again. No order exists then.
 *
 * @param {number[][]} predecessors
 * @returns {number[]|null}
 */
export function findCycle(predecessors) {
  const done = new Set();
  const path = [];
  const visit = (index) => {
    if (done.has(index)) return null;
    const seenAt = path.indexOf(index);
    if (seenAt !== -1) return path.slice(seenAt);
    path.push(index);
    for (const before of predecessors[index]) {
      const cycle = visit(before);
      if (cycle) return cycle;
    }
    path.pop();
    done.add(index);
    return null;
  };
  for (let index = 0; index < predecessors.length; index++) {
    const cycle = visit(index);
    if (cycle) return cycle;
  }
  return null;
}

/** The questions not yet placed whose predecessors all are. */
function readyQuestions(predecessors, placed) {
  const ready = [];
  predecessors.forEach((before, index) => {
    if (!placed.has(index) && before.every((other) => placed.has(other))) ready.push(index);
  });
  return ready;
}

/**
 * Every order that respects the constraints, or null if there are more than
 * `limit` -- or so many steps to them that it is not worth it. Without a cycle every beginning can be completed, so the search
 * never turns back empty-handed and stops soon after the limit.
 *
 * @param {number[][]} predecessors
 * @param {number} [limit]
 * @returns {number[][]|null}
 */
export function listOrders(predecessors, limit = MAX_LISTED_ORDERS) {
  const orders = [];
  const placed = new Set();
  let steps = 0;
  const extend = () => {
    if (++steps > MAX_LISTING_STEPS) return false;
    if (placed.size === predecessors.length) {
      orders.push([...placed]);
      return orders.length <= limit;
    }
    for (const index of readyQuestions(predecessors, placed)) {
      placed.add(index); // a Set keeps the order of insertion
      const goOn = extend();
      placed.delete(index);
      if (!goOn) return false;
    }
    return true;
  };
  return extend() ? orders : null;
}

/** A function that draws a random order that respects the constraints. */
function randomOrders(predecessors, randomInt) {
  const successors = predecessors.map(() => []);
  predecessors.forEach((before, index) => {
    for (const other of before) successors[other].push(index);
  });
  return () => {
    const waitingFor = predecessors.map((before) => before.length);
    const ready = [];
    waitingFor.forEach((count, index) => { if (count === 0) ready.push(index); });
    const order = [];
    while (ready.length > 0) {
      const [index] = ready.splice(randomInt(ready.length), 1);
      order.push(index);
      for (const next of successors[index]) {
        if (--waitingFor[next] === 0) ready.push(next);
      }
    }
    return order;
  };
}

/**
 * Hands out one order per student, no order twice as long as there is another.
 *
 * With few possible orders they are dealt like a shuffled deck of cards: all of
 * them come up before one repeats. With many, orders are drawn at random and
 * drawn again if somebody has the same one already.
 *
 * @param {number[][]} predecessors
 * @param {(max: number) => number} randomInt returns an integer in [0, max);
 *   the server passes crypto's, so that nobody can work out from the orders
 *   they saw which one somebody else has
 * @returns {() => number[]}
 */
export function createOrderDealer(predecessors, randomInt) {
  const all = listOrders(predecessors);
  if (all) {
    let deck = [];
    return () => {
      if (deck.length === 0) deck = [...all];
      const [order] = deck.splice(randomInt(deck.length), 1);
      return [...order];
    };
  }

  const draw = randomOrders(predecessors, randomInt);
  const dealt = new Set();
  return () => {
    let order = draw();
    for (let i = 0; i < MAX_REDRAWS && dealt.has(order.join()); i++) order = draw();
    dealt.add(order.join());
    return order;
  };
}
