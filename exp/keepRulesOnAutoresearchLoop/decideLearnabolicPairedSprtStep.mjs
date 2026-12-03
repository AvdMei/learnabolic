// Bridge from the Python loop driver to Learnabolic's real gate statistics in skills/learnabolic/scripts/core.mjs.
// Reads ONE JSON request on stdin and prints ONE JSON answer, so the Python side never re-implements the gate.
// It mirrors two steps of cli.mjs in "compare: paired" mode:
//   {"op": "pick",  "seed": n, "challengers": [{"id", "a", "b"}]}            -> {"id", "nextSeed"}
//   {"op": "score", "a", "b", "llr", "n", "challengerBpb", "championBpb"}     -> {"s", "a", "b", "llr", "n", "decision"}
// "score" takes an optional "p1" (win share under H1). Left out, core.mjs uses its shipped default of 0.6.
// IMPORTANT: val_bpb is lower-is-better, so the challenger wins the pair when its val_bpb is LOWER (winRate(..., true)).
// A pair in which one run failed has no two numbers to compare; the caller then passes "s" itself (0 = challenger lost,
// 1 = challenger won, 0.5 = both failed) and this script only applies the SPRT step.
import { readFileSync } from 'node:fs';
import { rng, thompson, winRate, sprtStep, sprt } from '../../skills/learnabolic/scripts/core.mjs';

const request = JSON.parse(readFileSync(0, 'utf8'));
let answer;
if (request.op === 'pick') {
  // cli.mjs pick(): rand = rng(state.seed); id = thompson(open challengers); state.seed = floor(rand() * 2 ** 32)
  const rand = rng(request.seed);
  const id = thompson(request.challengers, rand);
  answer = { id, nextSeed: Math.floor(rand() * 2 ** 32) };
} else if (request.op === 'score') {
  // cli.mjs score() with --paired: s = winRate(raw, [championRaw], lowerIsBetter), then one SPRT step and a decision.
  const s = request.s ?? winRate(request.challengerBpb, [request.championBpb], true);
  if (!(s >= 0 && s <= 1)) throw new Error(`s must lie in [0, 1], got ${s}`);
  const llr = sprtStep(request.llr, s, request.p1 === undefined ? {} : { p1: request.p1 }), n = request.n + 1;
  answer = { s, a: request.a + s, b: request.b + 1 - s, llr, n, decision: sprt(llr, n) };
} else {
  throw new Error(`Unknown op "${request.op}". Use "pick" or "score".`);
}
process.stdout.write(`${JSON.stringify(answer)}\n`);
