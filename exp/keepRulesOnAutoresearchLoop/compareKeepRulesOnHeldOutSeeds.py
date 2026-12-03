"""Analysis: compare the keep rules on the held-out score of each arm's champion at a checkpoint. No GPU, no model calls.

  /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/compareKeepRulesOnHeldOutSeeds.py --checkpoint 100

It stops with an error when anything is missing: an arm with fewer runs than the checkpoint, or a champion without all its
held-out runs. It never fills a gap with a default.

IMPORTANT, how to read the numbers:
- "held-out gain" = val_bpb of the unchanged starting script minus val_bpb of the champion, averaged over the held-out seeds, each
  seed compared with itself. POSITIVE = the champion is really better. This is the only unbiased number in the table.
- "believed gain" = what the rule's own stored scores say (Karpathy: on seed 42; SkillOpt: on its 4 selection seeds). The rule
  picked the champion BECAUSE of these scores, so they are biased upward. believed minus held-out = how much the rule fooled itself.
  Learnabolic stores no score for its champion, so it has no believed gain.
- "kept" counts kept edits, not good edits. Whether each single kept edit is real is NOT measured here (that needs held-out runs
  of every intermediate champion); only the champion as a whole is.
- The p-value is an exact permutation test on the per-repeat held-out gains of two arms. With 4 repeats per arm it cannot go
  below 0.029, and it is reported for both fixed checkpoints (100 and 300 runs), whatever they show.
- `learnabolicFaster` is EXPLORATORY: its setting was chosen after the one-hour test. The planned comparison is between the
  other three arms; with six pairs of arms tested, a single p of 0.029 is weak evidence.
"""

import argparse
import itertools
import json

from decideKeepOrDiscardForEachArm import SOFT_BPB_RANGE
from runTrainingScriptOnMainsPowerOnly import STARTING_SCRIPT, script_hash
from scoreChampionsOnHeldOutSeeds import read_held_out_rows
from settingsAndSavedStateOfKeepRulesExperiment import REAL, Experiment, add_experiment_flags, champion_after, experiment_from_flags, load_state

# Claude Haiku 5.5 list price in US dollars per million tokens (prompts up to 100K tokens), as of 2026-11-03.
HAIKU_DOLLARS_PER_MILLION_INPUT, HAIKU_DOLLARS_PER_MILLION_OUTPUT = 0.10, 0.50


def held_out_bpb_by_script(experiment: Experiment) -> dict[str, dict[int, float | None]]:
    """script -> held-out seed -> val_bpb, or None when that held-out run failed."""
    table: dict[str, dict[int, float | None]] = {}
    for row in read_held_out_rows(experiment):
        table.setdefault(row["script"], {})[int(row["seed"])] = float(row["val_bpb"]) if row["status"] == "ok" else None
    return table


def held_out_gain(experiment: Experiment, script: str, held_out: dict, starting_script: str) -> tuple[float | None, int]:
    """(mean gain over the held-out seeds or None when a run of this script failed, number of failed runs)."""
    for name in (script, starting_script):
        missing = [seed for seed in experiment.held_out_seeds if seed not in held_out.get(name, {})]
        if missing:
            raise RuntimeError(f"Held-out runs are missing for script {name}, seeds {missing}. Run scoreChampionsOnHeldOutSeeds.py first.")
    if any(held_out[starting_script][seed] is None for seed in experiment.held_out_seeds):
        raise RuntimeError("The unchanged starting script failed on a held-out seed; there is nothing to compare against.")
    failed = sum(held_out[script][seed] is None for seed in experiment.held_out_seeds)
    if failed:
        return None, failed
    return sum(held_out[starting_script][seed] - held_out[script][seed] for seed in experiment.held_out_seeds) / len(experiment.held_out_seeds), 0


def believed_gain(state: dict, checkpoint: int) -> float | None:
    """The gain in val_bpb that the rule's own stored scores claim for its champion after `checkpoint` runs."""
    kept = [decision for decision in state["decisions"] if decision["kept"] and decision["afterRun"] <= checkpoint]
    if state["arm"] == "karpathy":
        baseline = float(state["runs"][0]["val_bpb"])
        return baseline - kept[-1]["candidateBpb"] if kept else 0.0
    if state["arm"] == "skillopt":
        baseline_soft = sum(state["baselineSofts"]) / len(state["baselineSofts"])
        return (kept[-1]["candidateScore"] - baseline_soft) * SOFT_BPB_RANGE if kept else 0.0
    return None


def permutation_p_value(first: list[float], second: list[float]) -> float:
    """Exact two-sided permutation test on the difference of means: the share of all regroupings at least as extreme as observed."""
    pooled, size = first + second, len(first)
    observed = abs(sum(first) / size - sum(second) / len(second))
    extreme = total = 0
    for chosen in itertools.combinations(range(len(pooled)), size):
        group = [pooled[index] for index in chosen]
        rest = [pooled[index] for index in range(len(pooled)) if index not in chosen]
        extreme += abs(sum(group) / size - sum(rest) / len(rest)) >= observed - 1e-12
        total += 1
    return extreme / total


def proposer_usage(experiment: Experiment) -> tuple[int, int, int]:
    calls = input_tokens = output_tokens = 0
    for path in (experiment.logs / "proposals").glob("repeat*/*.json"):
        usage = json.loads(path.read_text(encoding="utf-8"))["usage"]
        calls, input_tokens, output_tokens = calls + 1, input_tokens + usage["input_tokens"], output_tokens + usage["output_tokens"]
    return calls, input_tokens, output_tokens


def signed(value: float | None) -> str:
    return "n/a" if value is None else f"{value:+.4f}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--checkpoint", type=int, required=True, help="runs per arm at which each arm's champion is taken (100 or 300)")
    add_experiment_flags(parser)
    arguments = parser.parse_args()
    experiment = experiment_from_flags(arguments)
    if arguments.checkpoint not in experiment.checkpoints:
        parser.error(f"--checkpoint must be one of {experiment.checkpoints}")
    checkpoint, starting_script, held_out = arguments.checkpoint, script_hash(STARTING_SCRIPT), held_out_bpb_by_script(experiment)

    print(f"# Keep rules at {checkpoint} runs per arm ({experiment.name}; val_bpb, positive gain = better than the starting script)\n")
    if experiment is not REAL:
        print("WARNING: this is a test of the plumbing with one repeat, NOT a result.\n")
    print("| arm | repeat | decisions | kept | champion unchanged | believed gain | held-out gain | fooled itself by | failed held-out runs |")
    print("|---|---|---|---|---|---|---|---|---|")
    gains: dict[str, list[float | None]] = {arm: [] for arm in experiment.arms}
    for arm in experiment.arms:
        for repeat in range(1, experiment.repeats + 1):
            state = load_state(experiment, repeat, arm)
            champion = champion_after(state, checkpoint)
            decisions = [decision for decision in state["decisions"] if decision["afterRun"] <= checkpoint]
            gain, failed = held_out_gain(experiment, champion, held_out, starting_script)
            believed = believed_gain(state, checkpoint)
            optimism = believed - gain if believed is not None and gain is not None else None
            gains[arm].append(gain)
            print(f"| {arm} | {repeat} | {len(decisions)} | {sum(decision['kept'] for decision in decisions)} | "
                  f"{'yes' if champion == starting_script else 'no'} | {signed(believed)} | {signed(gain)} | {signed(optimism)} | {failed} |")

    print("\n| arm | mean held-out gain | repeats ending worse than the start |")
    print("|---|---|---|")
    complete = {arm: values for arm, values in gains.items() if all(value is not None for value in values)}
    for arm, values in gains.items():
        if arm in complete:
            print(f"| {arm} | {signed(sum(values) / len(values))} | {sum(value < 0 for value in values)} of {len(values)} |")
        else:
            print(f"| {arm} | n/a | n/a |")
            print(f"\nWARNING: a champion of '{arm}' FAILED on a held-out seed (crashed, diverged or too slow). That is a result in itself: "
                  "the rule kept a script that does not run reliably. Its mean gain is not computed and it is left out of the tests below.\n")

    if "learnabolicFaster" in experiment.arms:
        print("\nNOTE: learnabolicFaster is exploratory (setting chosen after the one-hour test); the planned comparison is the other three arms.")
    print("\n| comparison | difference in mean held-out gain | exact permutation p |")
    print("|---|---|---|")
    for first, second in itertools.combinations(complete, 2):
        difference = sum(complete[first]) / len(complete[first]) - sum(complete[second]) / len(complete[second])
        print(f"| {first} minus {second} | {signed(difference)} | {permutation_p_value(complete[first], complete[second]):.3f} |")

    calls, input_tokens, output_tokens = proposer_usage(experiment)
    dollars = input_tokens / 1e6 * HAIKU_DOLLARS_PER_MILLION_INPUT + output_tokens / 1e6 * HAIKU_DOLLARS_PER_MILLION_OUTPUT
    print(f"\nProposer so far (whole experiment, not only up to this checkpoint): {calls} stored proposals, {input_tokens:,} input and "
          f"{output_tokens:,} output tokens, about ${dollars:.2f} at list price.")


if __name__ == "__main__":
    main()
