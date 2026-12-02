# Curiosity on the simulated user

Date: 2026-12-02. **This is a simulation, not a result about a real agent.** No GPU, no model calls.

## What was tested

The Lab loop ([lib/loop.ts](../lib/loop.ts)) on the simulated user "Correct, Fast, Cheap" ([envs/sim/index.ts](../envs/sim/index.ts)), with the
curiosity loop off and on, 500 runs per arm from the same seeds. Script:
[compareCuriosityOnSimulatedUser.ts](../exp/curiositySimulation/compareCuriosityOnSimulatedUser.ts); table in `exp/curiositySimulation/results/`.

Outcome: the **true fitness** of the champion, its mean over 400 fixed episodes the loop never sees. Start 0.4375; the loop without curiosity
reaches 0.684 after 2,400 batches (the Lab's 10 seconds at full speed).

The simulated user has no agent, so a stand-in makes the predictions an LLM would make. Three stand-ins bracket it:

- **learning**: predicts the mean effect that direction had on that KR in its last 10 edits.
- **constant**: always predicts +0.1 and never learns (the weakest possible agent).
- **oracle**: knows the hidden user model and predicts the true effect (the strongest possible agent).

Tested: the learning-progress bonus in the Q-learning reward, and directed exploration on a plateau.
**Not tested: hypotheses and lessons.** They need a real agent that reads and writes text.

## Results: true fitness against curiosity off (paired by seed, ± standard error)

| Arm | 150 batches | 600 batches | 2,400 batches | Runs worse than off at the end | Mean prediction error |
|---|---|---|---|---|---|
| off | 0.6506 | 0.6711 | 0.6840 | | |
| oracle, weight 0.5 | 0.0000 ± 0.0008 | +0.0003 ± 0.0006 | 0.0000 ± 0.0003 | 50% | 0.034 |
| learning, weight 0.5 | -0.0014 ± 0.0010 | -0.0023 ± 0.0008 | -0.0029 ± 0.0007 | 50% | 0.071 |
| learning, weight 1.0 | -0.0023 ± 0.0009 | -0.0026 ± 0.0008 | -0.0029 ± 0.0007 | 54% | 0.071 |
| constant, weight 0.5 | -0.0062 ± 0.0009 | -0.0142 ± 0.0009 | -0.0207 ± 0.0009 | 89% | 0.136 |

For scale: the whole climb is 0.25 (0.4375 to 0.684). The learning stand-in loses about 1% of it, the constant one about 8%.

## What it shows

1. **No benefit in this environment, with any stand-in.** Even perfect predictions gain nothing.
2. **With predictions that do not improve, curiosity hurts.** The constant stand-in spends 87% of its edits on `prune`, the direction with
   the largest prediction error (0.29) and almost no promotions (0.1%). "Least understood" turns out to mean "most surprising", and here the
   most surprising direction is the most harmful one. Its error never falls, so the loop never leaves it.
3. **With predictions that do improve, the mechanism switches itself off.** Errors fall below the "understood" threshold after two to four
   trials per direction, and the loop then behaves like the old one. That is why the oracle equals off and the learning stand-in nearly so.
4. **The weight of the bonus (0.5 or 1.0) makes no measurable difference.**

## Follow-up: is the plateau detector holding the base loop back? No.

The plateau flag is on during **99% of the run** with the default settings: fitness steps here are smaller than the CUSUM alarm needs, so
tau sits near its cap of 4 and the choice between directions is nearly uniform (each gets 15 to 19% of the edits, although `tighten` is
promoted 16% of the time and `prune` 0.9%). I expected this to be a larger lever than curiosity. **It is not.** Script:
[comparePlateauDetectorSettingsOnSimulatedUser.ts](../exp/curiositySimulation/comparePlateauDetectorSettingsOnSimulatedUser.ts),
500 runs per arm, curiosity off, difference in true fitness against the default (standard error 0.0003 at the end):

| Setting | Plateau flag on | Mean tau | After 150 batches | After 2,400 batches |
|---|---|---|---|---|
| default (tau 0.5 to 4, patience 5) | 99% | 3.58 | 0.6506 | 0.6840 |
| tau fixed at 0.1 (nearly greedy) | | 0.10 | -0.0007 | -0.0002 |
| tau fixed at 0.5 | | 0.50 | +0.0003 | 0.0000 |
| tau fixed at 4 (nearly uniform) | | 4.00 | 0.0000 | -0.0004 |
| patience 60 | 89% | 3.35 | +0.0003 | -0.0004 |
| finer alarm (k 0.002, h 0.01) | 58% | 3.21 | +0.0001 | -0.0001 |
| finer alarm, patience 60 | 0% | 0.51 | +0.0003 | 0.0000 |

Every difference is within two standard errors of zero. Fixing the detector (last row: flag never on, tau stays at 0.5) changes nothing.

**What this means.** In this environment the outcome does not depend on how the next direction is chosen, anywhere between greedy and
uniform. Q-learning over directions therefore adds nothing measurable here, and neither can anything else that works by steering the choice of
direction, curiosity included. Only a strongly bad choice shows up (the constant stand-in's 87% `prune`). So the null result for curiosity
above is weaker evidence than it looks: this environment could not have shown a benefit from better steering.

## Limits

One environment, with 6 directions and a ceiling near 0.70 that the old loop already almost reaches, so there is little room to gain. The
stand-ins are not an LLM. The two parts most likely to matter with a real agent (hypotheses that add new directions, lessons that improve
the proposals themselves) cannot be simulated here. The result says: the bonus and directed exploration do not help in this simulation and
can hurt when predictions are poor. It does not say curiosity is useless with a real agent.
