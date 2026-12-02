// Shared measuring code for experiments on the Lab's simulated user ("Correct, Fast, Cheap", envs/sim). No GPU, no model calls.
//
// Runs the Lab loop (lib/loop.ts) once per arm and seed and reports the TRUE fitness of the champion: its mean over a
// fixed set of 400 episodes, which the loop itself never sees. Every arm gets the same seeds, so gains are paired.
// IMPORTANT: the first arm in the list is the reference; every "gainOverReference" is measured against it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fitness, mean, normalize } from '../../skills/learnabolic/scripts/core.mjs';
import { sim } from '../../envs/sim/index.ts';
import { createLoop, type LoopOptions, type View } from '../../lib/loop.ts';

export type Policy = number[];
export type Arm = { name: string; options: () => Omit<LoopOptions<Policy>, 'seed'> }; // a function: predictors carry state per run
const CHECKPOINTS = [150, 300, 600, 1200, 2400]; // batches of 8 paired episodes; 2400 is what the Lab runs in 10 s at full speed
const TRUTH_EPISODES = 400;
const WEIGHTS = Object.fromEntries(sim.goals.map((k) => [k.id, k.weight]));

// True mean normalized score per KR of a policy, over the same fixed episodes for every policy.
const truthCache = new Map<string, Record<string, number>>();
export function trueMeans(policy: Policy): Record<string, number> {
  const key = policy.join();
  if (!truthCache.has(key)) {
    const episodes = Array.from({ length: TRUTH_EPISODES }, (_, i) => sim.episode(policy, (i + 1) * 104729));
    truthCache.set(key, Object.fromEntries(sim.goals.map((k) => [k.id, mean(episodes.map((e) => normalize(e[k.id], k.spec)))])));
  }
  return truthCache.get(key)!;
}
const trueFitness = (policy: Policy) => fitness(trueMeans(policy), WEIGHTS);

type RunResult = { fitnessAt: number[]; generations: number; decisions: number; plateauShare: number; meanTau: number; meanError: number | null };
async function runOnce(arm: Arm, seed: number): Promise<RunResult> {
  const loop = createLoop(sim, { ...arm.options(), seed });
  let view!: View<Policy>;
  loop.subscribe((v) => (view = v));
  const fitnessAt: number[] = [], taus: number[] = [];
  let done = 0, plateaus = 0;
  for (const checkpoint of CHECKPOINTS) {
    while (done < checkpoint) {
      await loop.step(10);
      done += 10;
      plateaus += Number(view.plateau);
      taus.push(view.tau);
    }
    fitnessAt.push(trueFitness(view.champion));
  }
  if (view.error) throw new Error(`arm "${arm.name}", seed ${seed}: ${view.error}`);
  const errors = Object.values(view.predictionErrors).flatMap((r) => r.errors);
  return {
    fitnessAt, generations: view.generation, decisions: view.trace.length, plateauShare: plateaus / taus.length, meanTau: mean(taus),
    meanError: errors.length ? mean(errors) : null,
  };
}

const standardError = (xs: number[]) => Math.sqrt(xs.reduce((t, x) => t + (x - mean(xs)) ** 2, 0) / (xs.length - 1) / xs.length);
const round = (x: number, digits = 4) => Math.round(x * 10 ** digits) / 10 ** digits;

/** Runs every arm from the same seeds, prints one row per arm and checkpoint, and writes them to results/<resultName>.json. */
export async function compareArms(arms: Arm[], resultName: string): Promise<void> {
  const flag = process.argv.indexOf('--runs'), runs = flag < 0 ? 200 : Number(process.argv[flag + 1]);
  if (!Number.isInteger(runs) || runs < 2) throw new Error('--runs needs a whole number of 2 or more, e.g. --runs 200');
  const results: Record<string, RunResult[]> = {};
  for (const arm of arms) {
    results[arm.name] = [];
    for (let i = 0; i < runs; i++) results[arm.name].push(await runOnce(arm, 1000 + i));
    console.error(`${arm.name}: ${runs} runs done`);
  }
  const reference = results[arms[0].name];
  const rows = arms.flatMap((arm) => CHECKPOINTS.map((batches, c) => {
    const mine = results[arm.name], gain = mine.map((r, i) => r.fitnessAt[c] - reference[i].fitnessAt[c]); // paired by seed
    const withError = mine.filter((r) => r.meanError !== null);
    return {
      arm: arm.name, batches, trueFitness: round(mean(mine.map((r) => r.fitnessAt[c]))),
      gainOverReference: round(mean(gain)), gainStandardError: round(standardError(gain)),
      shareOfRunsBetter: round(gain.filter((g) => g > 0).length / runs, 3), shareOfRunsWorse: round(gain.filter((g) => g < 0).length / runs, 3),
      // The five below describe the whole run, so they are the same on every checkpoint row of an arm.
      generations: round(mean(mine.map((r) => r.generations)), 2), decisions: round(mean(mine.map((r) => r.decisions)), 1),
      plateauShare: round(mean(mine.map((r) => r.plateauShare)), 3), meanTau: round(mean(mine.map((r) => r.meanTau)), 2),
      meanPredictionError: withError.length ? round(mean(withError.map((r) => r.meanError!))) : null,
    };
  }));
  const out = join(dirname(fileURLToPath(import.meta.url)), 'results', `${resultName}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ runs, reference: arms[0].name, startFitness: round(trueFitness(sim.seed)), rows }, null, 2)}\n`);
  console.log(Object.keys(rows[0]).join('\t'));
  for (const row of rows) console.log(Object.values(row).join('\t'));
}
