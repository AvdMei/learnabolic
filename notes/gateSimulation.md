# Offline gate simulation: Learnabolic vs SkillOpt

Date: 2026-12-02. **This is a simulation, not an experimental result.** No GPU, no model calls.

## What was simulated

- Learnabolic: the real `rng`, `winRate`, `thompson`, `sprtStep` and `sprt` from `skills/learnabolic/scripts/core.mjs`, in the pick / score /
  decide flow of `cli.mjs` (champion served half the time, up to 3 challengers, README defaults).
  Script: [simulateLearnabolicGate.mjs](../exp/simulation/simulateLearnabolicGate.mjs).
- SkillOpt: the real `evaluate_gate` from `third_party/SkillOpt/skillopt/evaluation/gate.py` (commit `8e17c25`), with the trainer's cached
  incumbent score. Script: [simulateSkillOptGate.py](../exp/simulation/simulateSkillOptGate.py).
- Shared input: [gateSimulationScenarios.json](../exp/simulation/gateSimulationScenarios.json). 2,000 runs per cell.
  Full tables: `exp/simulation/results/`.

Assumptions: one session's score is the skill's true mean plus Gaussian noise with standard deviation sigma; every number below is in units of
sigma. Each proposed edit shifts the true mean by a delta drawn from the scenario; deltas add up without a ceiling. Both methods are offered
edits of the same quality, so only the gate differs. A kept edit with no effect costs nothing (no penalty for a longer skill). SkillOpt's slow
update is left out. The scenario mixtures are assumptions, to be replaced by the edit effects the pilot measures.

Scenarios: **null** = every edit does nothing. **mixed** = 60% nothing, 15% +0.5, 10% +1, 15% -0.5. **strong** = half +1, half nothing.
**mostlyHarmful** = 50% nothing, 10% +0.5, 40% -0.5.

## Results at 120 sessions per arm (SkillOpt: train batch 4, selection 4)

| Scenario | Method | Decisions | Edits kept | Kept edits that are null or harmful | True gain of final skill | Runs ending worse than the start |
|---|---|---|---|---|---|---|
| null | Learnabolic | 0.01 | 0.004 | all (4 in 1,000 runs keep one) | 0 | 0% |
| null | SkillOpt | 14 | 2.3 | all | 0 | 0% |
| mixed | Learnabolic | 0.30 | 0.29 | 1% | +0.26 | 0% |
| mixed | SkillOpt | 14 | 4.1 | 50% | +1.47 | 2% |
| strong | Learnabolic | 0.79 | 0.79 | 0% | +0.79 | 0% |
| strong | SkillOpt | 14 | 8.0 | 28% | +5.80 | 0% |
| mostlyHarmful | Learnabolic | 0.10 | 0.06 | 4% | +0.03 | 0% |
| mostlyHarmful | SkillOpt | 14 | 2.3 | 73% | +0.16 | 17% |

## Results at the pilot size, 10 sessions per arm (SkillOpt: train batch 2, selection 2)

| Scenario | Method | Decisions | Edits kept | True gain of final skill | Runs ending worse than the start |
|---|---|---|---|---|---|
| any | Learnabolic | 0 | 0 | 0 | 0% |
| null | SkillOpt | 2 | 0.84 | 0 | 0% |
| mixed | SkillOpt | 2 | 0.93 | +0.23 | 5% |
| mostlyHarmful | SkillOpt | 2 | 0.72 | -0.04 | 17% |

## What it predicts

1. **Fewer false keeps: yes, clearly.** Of the edits Learnabolic keeps, 0 to 5% are null or harmful. For SkillOpt it is 28% to 73%, and in
   the null scenario it keeps 2.3 do-nothing edits in 14 decisions (the analytic prediction was 2.3).
2. **Better final result per unit of compute: no.** With the README defaults Learnabolic is 5 to 7 times slower than SkillOpt's gate in every
   scenario that contains good edits, at every budget up to 480 sessions. At 480 sessions in the mixed scenario: +0.82 against +5.39.
3. **Where statistical gating pays is safety, not speed.** Learnabolic never ended a run worse than it started. SkillOpt did in 2% of mixed
   runs and 11 to 25% of mostly-harmful runs, and at 10 to 30 sessions its average gain in that scenario is slightly negative.
4. **SkillOpt's own validation score is optimistic.** The stored selection score of its final skill overstates the true mean by 0.4 to 1.2 sigma.
5. **The pilot cannot separate the gates**, as expected: zero Learnabolic decisions at 10 or 30 sessions.

## What this does not show

Real edits may be worse or better than assumed, kept do-nothing edits may hurt through skill bloat, improvements cannot add up without limit,
and SkillOpt's optimizer and Learnabolic's proposer may not produce edits of equal quality. The real noise may also not be Gaussian. The pilot
measures the first and last of these; the scripts can then be rerun with measured values.
