"""Ground truth for the gate experiment: how good is each candidate edit really, averaged over fresh seeds?

Runs the unchanged starting script ("baseline") and each of the 30 single edits, each with the same set of fresh seeds.
One ROUND = all 31 variants with one seed, in shuffled order, so the machine slowing down as it warms up hits every
variant equally. Safe to stop (Ctrl-C) and restart: finished runs are skipped.

About 40 s per run: 10 rounds = 310 runs, roughly 3.5 hours. No agent, no model calls, no downloads.
Run from your own terminal (the Claude sandbox cannot reach the GPU); caffeinate keeps the Mac awake:

  caffeinate -i /Users/avandermei/Applications/venv_prompt/bin/python exp/gateOnArchitectureEdits/measureTrueEffectOfEachCandidateEdit.py

Results: exp/logs/trueEffect/runs.tsv (one line per run) and one log per run.
IMPORTANT: run everything on mains power, with nothing else heavy running. Every run gets 30 s of training, so a faster or
slower machine changes the loss by itself: on 2026-12-02 plugging in the charger mid-round raised the steps from 110 to 146
and lowered val_bpb by about 0.06, more than most edits do. Those runs are set aside in exp/logs/trueEffectOnBatterySetAside/.
WARNING: seeds 2001.. are reserved for this measurement. The gates must use other seeds, or they would be judged on runs they already saw.
"""

import argparse
import csv
import random
import time

from runStartingScriptWithEditsAndSeed import EXP, SUMMARY_FIELDS, load_candidate_edits, run_once, verify_frozen_files

LOGS = EXP / "logs" / "trueEffect"
RUNS_TSV = LOGS / "runs.tsv"
FIRST_SEED = 2001
BASELINE = "baseline"
COLUMNS = ("round", "seed", "position", "variant", "status", *SUMMARY_FIELDS)
# The same variant must get about the same number of steps in every round. Heat moves it by up to 5%; battery vs mains by 33%.
MAX_STEP_RATIO_BETWEEN_ROUNDS = 1.10


def steps_of_finished_runs() -> dict[tuple[str, str], str]:
    """(variant, seed) -> num_steps of every recorded run ('' for a run that failed)."""
    if not RUNS_TSV.exists():
        return {}
    with RUNS_TSV.open(encoding="utf-8", newline="") as handle:
        return {(row["variant"], row["seed"]): row["num_steps"] for row in csv.DictReader(handle, delimiter="\t")}


def stop_if_machine_speed_changed(variant: str, steps: str, done: dict[tuple[str, str], str]) -> None:
    """Raise, before the run is recorded, when this run's step count is far from the same variant's earlier rounds."""
    earlier = [int(value) for (name, _), value in done.items() if name == variant and value]
    if not steps or not earlier:
        return
    low, high = min(int(steps), *earlier), max(int(steps), *earlier)
    if high / low > MAX_STEP_RATIO_BETWEEN_ROUNDS:
        raise RuntimeError(
            f"The machine's speed changed: '{variant}' got {steps} steps now, {sorted(earlier)} in earlier rounds. "
            "This run was NOT recorded. Check power (mains, Low Power Mode off) and other heavy apps, then tell Claude."
        )


def append_run(row: dict[str, str]) -> None:
    is_new = not RUNS_TSV.exists()
    with RUNS_TSV.open("a", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS, delimiter="\t")
        if is_new:
            writer.writeheader()
        writer.writerow(row)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--rounds", type=int, default=10, help="number of seeds per variant (default 10); raise it later to add rounds")
    rounds = parser.parse_args().rounds
    if rounds < 1:
        parser.error("--rounds must be at least 1")

    verify_frozen_files()
    edits = load_candidate_edits()
    variants = [BASELINE, *edits]
    LOGS.mkdir(parents=True, exist_ok=True)
    done = steps_of_finished_runs()
    total, started = rounds * len(variants), time.time()
    print(f"{len(variants)} variants x {rounds} rounds = {total} runs, {len(done)} already finished.", flush=True)

    for round_number in range(1, rounds + 1):
        seed = FIRST_SEED + round_number - 1
        order = variants[:]
        random.Random(seed).shuffle(order)  # the order is fixed by the seed, so a restart continues the same round
        for position, variant in enumerate(order, start=1):
            if (variant, str(seed)) in done:
                continue
            edit_ids = [] if variant == BASELINE else [variant]
            result = run_once(edit_ids, seed, edits, LOGS / "work", LOGS / f"{variant}_seed{seed}.log")
            if variant == BASELINE and result["status"] != "ok":
                raise RuntimeError(f"The unchanged starting script failed ({result['status']}). See {LOGS / f'{variant}_seed{seed}.log'}")
            stop_if_machine_speed_changed(variant, result["num_steps"], done)
            append_run({"round": str(round_number), "seed": str(seed), "position": str(position), "variant": variant, **result})
            done[(variant, str(seed))] = result["num_steps"]
            minutes = (time.time() - started) / 60
            print(f"[{len(done)}/{total}] round {round_number} {variant}: {result['status']} {result['val_bpb']} "
                  f"({result['num_steps']} steps, {minutes:.0f} min so far)", flush=True)
    print("== Done. Tell Claude it finished.")


if __name__ == "__main__":
    main()
