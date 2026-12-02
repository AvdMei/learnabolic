import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from './core.mjs';
import {
  rng, normalize, winRate, betaSample, thompson, sprt, sprtStep, chooseDirection, qUpdate, cusum, fitness, parseGoals,
  mean, parsePrediction, recordPredictionError, learningProgress, leastUnderstood,
} from './core.mjs';

test('exports exactly the public API', () => {
  assert.deepEqual(Object.keys(core).sort(), [
    'betaSample', 'chooseDirection', 'cusum', 'fitness', 'learningProgress', 'leastUnderstood', 'mean', 'normalize', 'parseGoals', 'parsePrediction',
    'qUpdate', 'recordPredictionError', 'rng', 'sprt', 'sprtStep', 'thompson', 'winRate',
  ]);
});

test('rng is deterministic per seed', () => {
  const a = rng(7), b = rng(7);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test('normalize handles higher, lower, target and auto', () => {
  assert.equal(normalize(5, '0..10 higher'), 0.5);
  assert.equal(normalize(9, '0..10 higher target 8'), 1);
  assert.equal(normalize(4, '0..10 higher target 8'), 0.5);
  assert.equal(normalize(250, '0..1000 lower'), 0.75);
  assert.equal(normalize(500, '0..2000 lower target 500'), 1);
  assert.equal(normalize(1250, '0..2000 lower target 500'), 0.5);
  assert.equal(normalize(3, 'auto higher', [1, 2, 4, 5]), 0.5);
  assert.equal(normalize(6, 'auto higher', [1, 2, 4, 5]), 1);
  assert.equal(normalize(6, 'auto lower', [1, 2, 4, 5]), 0);
  assert.equal(normalize(6, 'auto higher', []), 0.5);
  assert.throws(() => normalize(1, '10..0 higher'), /min must be below max/);
});

test('winRate counts ties as half and respects direction', () => {
  assert.equal(winRate(5, [4, 5, 6, 7], false), 0.375);
  assert.equal(winRate(5, [4, 5, 6, 7], true), 0.625);
  assert.throws(() => winRate(1, [], false));
});

test('betaSample mean is close to a / (a + b)', () => {
  const rand = rng(1);
  for (const [a, b] of [[2, 5], [0.5, 0.5], [30, 10]]) {
    let sum = 0;
    for (let i = 0; i < 20000; i++) sum += betaSample(a, b, rand);
    assert.ok(Math.abs(sum / 20000 - a / (a + b)) < 0.01, `Beta(${a}, ${b})`);
  }
});

test('thompson prefers the challenger with the stronger posterior', () => {
  const rand = rng(3), counts = { strong: 0, weak: 0 };
  for (let i = 0; i < 1000; i++) counts[thompson([{ id: 'strong', a: 20, b: 5 }, { id: 'weak', a: 5, b: 20 }], rand)]++;
  assert.ok(counts.strong > 950);
});

const runSprt = (s) => {
  let llr = 0;
  for (let n = 1; ; n++) {
    llr = sprtStep(llr, s);
    const decision = sprt(llr, n);
    if (decision !== 'continue') return { decision, n };
  }
};

test('SPRT promotes on 0.8s, rejects on 0.3s, and rejects at the cap', () => {
  assert.equal(runSprt(0.8).decision, 'promote');
  assert.equal(runSprt(0.3).decision, 'reject');
  assert.deepEqual(runSprt(0.55), { decision: 'reject', n: 200 });
});

test('CUSUM flags a plateau on a flat series and resets on a climb', () => {
  let state = {};
  for (let i = 0; i < 5; i++) state = cusum(state, 0);
  assert.equal(state.plateau, true);
  state = cusum(state, 0.1);
  assert.deepEqual([state.plateau, state.drift], [false, 'up']);
});

test('Q-learning converges toward the direction with the higher reward', () => {
  const rand = rng(11), directions = ['tighten', 'prune', 'explore'];
  const reward = { tighten: 1.2, prune: -0.8, explore: -0.6 };
  let q = {};
  for (let i = 0; i < 300; i++) {
    const d = chooseDirection(q, 'quality|flat', directions, 0.5, rand);
    q = qUpdate(q, 'quality|flat', d, reward[d], 'quality|flat');
  }
  const best = directions.reduce((x, y) => (q['quality|flat'][x] > q['quality|flat'][y] ? x : y));
  assert.equal(best, 'tighten');
});

test('fitness is the weighted mean over KRs with data', () => {
  assert.ok(Math.abs(fitness({ quality: 0.8, speed: 0.2 }, { quality: 3, speed: 1 }) - 0.65) < 1e-12);
  assert.ok(Number.isNaN(fitness({}, { quality: 1 })));
});

const GOALS = `north-star: Do the task the way this user actually wants it.
directions: tighten, add-example, prune
owner: someone-later
# a comment
- quality (w=1): 0..10 higher target 8
- speed (w=0.3): 0..2000 lower target 500
- tests (w=0.5): auto higher
`;

test('parseGoals round-trips and preserves unknown keys', () => {
  const goals = parseGoals(GOALS);
  assert.equal(goals.keys.owner, 'someone-later');
  assert.deepEqual(goals.krs[1], { id: 'speed', weight: 0.3, spec: '0..2000 lower target 500' });
  const text = Object.entries(goals.keys).map(([k, v]) => `${k}: ${v}`)
    .concat(goals.krs.map((kr) => `- ${kr.id} (w=${kr.weight}): ${kr.spec}`)).join('\n');
  assert.deepEqual(parseGoals(text), goals);
  assert.throws(() => parseGoals('- bad (w=1): fast please'), /Invalid KR spec/);
});

test('parsePrediction accepts <kr>:<delta> within [-1, 1] and nothing else', () => {
  assert.deepEqual(parsePrediction('quality:+0.1'), { kr: 'quality', delta: 0.1 });
  assert.deepEqual(parsePrediction('speed:-.25'), { kr: 'speed', delta: -0.25 });
  assert.deepEqual(parsePrediction(' weakest-kr:0 '), { kr: 'weakest-kr', delta: 0 });
  for (const bad of [undefined, '', 'quality', 'quality:', 'quality:+2', 'quality:better', ':0.1']) assert.equal(parsePrediction(bad), null, String(bad));
});

test('recordPredictionError keeps the recent errors and counts every resolved challenger', () => {
  let record;
  for (const error of [0.3, null, 0.1]) record = recordPredictionError(record, error);
  assert.deepEqual(record, { errors: [0.3, 0.1], n: 3 });
  for (let i = 0; i < 20; i++) record = recordPredictionError(record, i / 100);
  assert.deepEqual([record.errors.length, record.errors.at(-1), record.n], [10, 0.19, 23]);
});

test('learningProgress is the relative drop in prediction error, clipped to [-1, 1]', () => {
  assert.equal(learningProgress([]), 0);
  assert.equal(learningProgress([0.4]), 0);
  assert.equal(learningProgress([0.2, 0.1]), 0.5); // error halved
  assert.equal(learningProgress([0.1, 0.2]), -1); // error doubled: clipped
  assert.equal(learningProgress([0.2, 0.2, 0.2, 0.2]), 0);
  assert.ok(Math.abs(learningProgress([0.4, 0.4, 0.4, 0.4, 0.4, 0.2, 0.2, 0.2, 0.2, 0.2]) - 0.5) < 1e-12); // 5 against 5
  assert.ok(Math.abs(learningProgress([0.3, 0.2, 0.1]) - 0.5) < 1e-12); // odd count: the last 2 against the 1 before
  assert.ok(Math.abs(learningProgress([0.01, 0.03]) + 0.4) < 1e-12); // below the 0.05 noise floor a change counts for less
});

test('a learning-progress bonus steers Q-learning toward the direction that teaches more', () => {
  const rand = rng(5), directions = ['tighten', 'prune'], curiosity = 0.5;
  const progress = { tighten: learningProgress([0.3, 0.3]), prune: learningProgress([0.3, 0.1]) }; // both are rejected equally often
  let q = {};
  for (let i = 0; i < 300; i++) {
    const d = chooseDirection(q, 'quality|flat', directions, 0.5, rand);
    q = qUpdate(q, 'quality|flat', d, -1.05 + curiosity * progress[d], 'quality|flat');
  }
  assert.ok(q['quality|flat'].prune > q['quality|flat'].tighten);
});

test('leastUnderstood picks untried directions first, then the highest error plus c / sqrt(n)', () => {
  const rand = rng(9), directions = ['tighten', 'prune', 'explore'];
  const untried = new Set();
  for (let i = 0; i < 50; i++) untried.add(leastUnderstood({ tighten: { errors: [0.1], n: 1 } }, directions, rand).direction);
  assert.deepEqual([...untried].sort(), ['explore', 'prune']); // ties are broken by the seeded RNG, never by 'tighten'
  const records = { tighten: { errors: [0.05, 0.05], n: 9 }, prune: { errors: [0.21, 0.21], n: 2 }, explore: { errors: [0.3], n: 25 } };
  assert.deepEqual(leastUnderstood(records, directions, rand), { direction: 'prune', error: 0.21, n: 2 });
  // A direction with open trials but no measured error is assumed to be as hard to predict as the average one.
  assert.deepEqual(leastUnderstood({ ...records, prune: { errors: [], n: 2 } }, directions, rand), { direction: 'explore', error: 0.3, n: 25 });
  const understood = Object.fromEntries(directions.map((d) => [d, { errors: [0.05], n: 16 }]));
  assert.equal(leastUnderstood(understood, directions, rand), null); // every score is below 0.25: nothing left to investigate
  assert.equal(mean([1, 2, 3]), 2);
});
