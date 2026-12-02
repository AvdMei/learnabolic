// Does the curiosity loop help on the Lab's simulated user ("Correct, Fast, Cheap", envs/sim)? No GPU, no model calls.
//
// Runs the Lab loop with curiosity off and on, from the same seeds, and compares the true fitness of the champion
// (see measureTrueFitnessOfLabLoopArms.ts).
//
// IMPORTANT: this is a simulation. The sim has no agent, so a stand-in predictor makes the predictions an LLM would make,
// and three stand-ins bracket it (see PREDICTORS). It tests two of the curiosity loop's four parts: the learning-progress
// bonus in the Q-learning reward and directed exploration on a plateau. Hypotheses and lessons need a real agent and are
// NOT tested here.
//
// Run:  node exp/curiositySimulation/compareCuriosityOnSimulatedUser.ts [--runs 200]
import { mean } from '../../skills/learnabolic/scripts/core.mjs';
import type { Predictor } from '../../lib/loop.ts';
import { compareArms, trueMeans, type Policy } from './measureTrueFitnessOfLabLoopArms.ts';

const FIRST_GUESS = 0.1; // the "+0.1" the CLI suggests for a first prediction

// Three stand-ins for the agent's prediction of an edit's effect on the weakest KR.
const PREDICTORS: Record<string, () => Predictor<Policy>> = {
  // Learns from experience: predicts the mean effect this direction had on this KR in its last 10 resolved edits.
  learning() {
    const seen: Record<string, number[]> = {};
    return {
      predict({ direction, weakestKr }) {
        const effects = seen[`${direction}|${weakestKr}`];
        return { kr: weakestKr, delta: effects ? mean(effects) : FIRST_GUESS };
      },
      learn(direction, prediction, realised) {
        const key = `${direction}|${prediction.kr}`;
        seen[key] = [...(seen[key] ?? []), realised].slice(-10);
      },
    };
  },
  // Never learns: always expects +0.1. The weakest agent one could have.
  constant: () => ({ predict: ({ weakestKr }) => ({ kr: weakestKr, delta: FIRST_GUESS }), learn() {} }),
  // Knows the hidden user model: predicts the true effect. The strongest agent one could have.
  oracle: () => ({
    predict: ({ champion, candidate, weakestKr }) => ({ kr: weakestKr, delta: trueMeans(candidate)[weakestKr] - trueMeans(champion)[weakestKr] }),
    learn() {},
  }),
};

await compareArms([
  { name: 'off', options: () => ({}) },
  { name: 'learning 0.5', options: () => ({ curiosity: { weight: 0.5, predictor: PREDICTORS.learning() } }) },
  { name: 'learning 1.0', options: () => ({ curiosity: { weight: 1, predictor: PREDICTORS.learning() } }) },
  { name: 'constant 0.5', options: () => ({ curiosity: { weight: 0.5, predictor: PREDICTORS.constant() } }) },
  { name: 'oracle 0.5', options: () => ({ curiosity: { weight: 0.5, predictor: PREDICTORS.oracle() } }) },
], 'curiosityOnSimulatedUser');
