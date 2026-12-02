// Is the base loop held back by its plateau detector on the Lab's simulated user? No GPU, no model calls. Curiosity is off in every arm.
//
// Background (notes/curiositySimulation.md): with the default settings the plateau flag is on during 99% of a run, so the
// exploration temperature tau sits at its cap of 4 and the Boltzmann choice between edit directions is nearly uniform.
// The arms answer three questions:
//   1. Does it matter at all? Fix tau at one value (base = cap) and see how true fitness depends on it.
//   2. Is the detector too impatient? It calls a plateau after 5 decisions without an upward alarm; only 1 edit in 20 is promoted.
//   3. Is the alarm too coarse? Slack k = 0.01 per decision and threshold h = 0.05, while one promotion adds about 0.01 fitness.
//
// Run:  node exp/curiositySimulation/comparePlateauDetectorSettingsOnSimulatedUser.ts [--runs 200]
import type { Exploration } from '../../lib/loop.ts';
import { compareArms } from './measureTrueFitnessOfLabLoopArms.ts';

const arm = (name: string, exploration: Exploration) => ({ name, options: () => ({ exploration }) });
const fixedTau = (tau: number) => arm(`tau fixed ${tau}`, { tauBase: tau, tauCap: tau });

await compareArms([
  arm('default (tau 0.5..4, patience 5)', {}),
  fixedTau(0.1), fixedTau(0.25), fixedTau(0.5), fixedTau(1), fixedTau(2), fixedTau(4),
  arm('patience 20', { patience: 20 }),
  arm('patience 60', { patience: 60 }),
  arm('fine alarm (k 0.002, h 0.01)', { k: 0.002, h: 0.01 }),
  arm('fine alarm, patience 20', { k: 0.002, h: 0.01, patience: 20 }),
  arm('fine alarm, patience 60', { k: 0.002, h: 0.01, patience: 60 }),
], 'plateauDetectorSettingsOnSimulatedUser');
