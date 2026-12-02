// Offline simulation of Learnabolic's gate on noisy session scores. No GPU, no model calls.
// It uses the real statistics from skills/learnabolic/scripts/core.mjs and mirrors the pick / score / decide flow of cli.mjs.
// One "session" = one pick + one score. Scores are in units of sigma (see gateSimulationScenarios.json).
// IMPORTANT: this is a simulation under stated assumptions (Gaussian noise, assumed edit effects), not an experimental result.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { rng, winRate, thompson, sprt, sprtStep, mean } from '../../skills/learnabolic/scripts/core.mjs';

// WARNING: copies of constants that cli.mjs does not export. If cli.mjs changes them, change them here too.
const MAX_CHALLENGERS = 3, WARMUP = 3, KEEP = 50;

const config = JSON.parse(readFileSync(new URL('./gateSimulationScenarios.json', import.meta.url), 'utf8'));
const gauss = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

// Draws the true effect of one proposed edit from a scenario's mixture.
function drawDelta(mixture, rand) {
  let r = rand();
  for (const part of mixture) if ((r -= part.share) < 0) return part.delta;
  return mixture.at(-1).delta;
}

// One optimisation run with a fixed session budget. Returns what a real run would log, plus the hidden truth.
function simulateRun(mixture, budget, rand) {
  const newChallenger = (parentMean) => { const delta = drawDelta(mixture, rand); return { delta, trueMean: parentMean + delta, a: 1, b: 1, llr: 0, n: 0, raw: [] }; };
  let champion = { trueMean: 0, raw: [] }, open = [];
  const run = { promoted: 0, rejected: 0, falseKeeps: 0, harmfulKeeps: 0, servedSum: 0 };
  for (let session = 0; session < budget; session++) {
    while (open.length < MAX_CHALLENGERS) open.push(newChallenger(champion.trueMean)); // the agent always answers PROPOSE
    const serveChampion = champion.raw.length < WARMUP || rand() < 0.5;
    if (serveChampion) {
      champion.raw = [...champion.raw, champion.trueMean + gauss(rand)].slice(-KEEP);
      run.servedSum += champion.trueMean;
      continue;
    }
    const index = Number(thompson(open.map((c, i) => ({ id: String(i), a: c.a, b: c.b })), rand)), c = open[index];
    const score = c.trueMean + gauss(rand), s = winRate(score, champion.raw, false);
    Object.assign(c, { a: c.a + s, b: c.b + 1 - s, llr: sprtStep(c.llr, s), n: c.n + 1, raw: [...c.raw, score].slice(-KEEP) });
    run.servedSum += c.trueMean;
    const decision = sprt(c.llr, c.n);
    if (decision === 'promote') {
      run.promoted += 1;
      if (c.delta <= 0) run.falseKeeps += 1;
      if (c.delta < 0) run.harmfulKeeps += 1;
      champion = { trueMean: c.trueMean, raw: c.raw };
      open = []; // the other challengers were edits of the old champion: superseded
    } else if (decision === 'reject') {
      run.rejected += 1;
      open.splice(index, 1);
    }
  }
  return { ...run, finalGain: champion.trueMean, onlineGain: run.servedSum / budget };
}

const round = (x) => Math.round(x * 1000) / 1000;
const rows = [];
for (const [scenario, mixture] of Object.entries(config.scenarios)) {
  for (const budget of config.budgetsInSessions) {
    const rand = rng(1000 + budget), runs = Array.from({ length: config.repeats }, () => simulateRun(mixture, budget, rand));
    const total = (key) => runs.reduce((sum, r) => sum + r[key], 0);
    rows.push({
      method: 'learnabolic', scenario, budget,
      decisionsPerRun: round((total('promoted') + total('rejected')) / runs.length),
      keptPerRun: round(total('promoted') / runs.length),
      falseKeepsPerRun: round(total('falseKeeps') / runs.length),
      harmfulKeepsPerRun: round(total('harmfulKeeps') / runs.length),
      falseKeepShare: total('promoted') ? round(total('falseKeeps') / total('promoted')) : null,
      finalGain: round(mean(runs.map((r) => r.finalGain))),
      shareOfRunsEndingWorse: round(runs.filter((r) => r.finalGain < 0).length / runs.length),
      onlineGain: round(mean(runs.map((r) => r.onlineGain))),
    });
  }
}
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL('./results/learnabolicGate.json', import.meta.url), `${JSON.stringify(rows, null, 2)}\n`);
console.table(rows);
