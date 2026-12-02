"""Final scoring: run every arm's champion, and the unchanged starting script, on held-out seeds that no keep rule ever saw.

One ROUND = all scripts to score with one held-out seed, in shuffled order, so the machine warming up hits every script equally.
A script that several arms hold is run once per seed. Finished runs are skipped, so this is safe to stop and restart, and the
scoring at 300 runs reuses the runs made at 100 runs for champions that did not change.

The loop driver calls this at each checkpoint. To run it alone (own terminal, mains power):
  /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/scoreChampionsOnHeldOutSeeds.py --checkpoint 100
"""

import argparse
import csv
import random
from datetime import datetime

from runTrainingScriptOnMainsPowerOnly import STARTING_SCRIPT, ScriptStore, refuse_low_power_mode, run_on_mains_power, verify_frozen_files
from settingsAndSavedStateOfKeepRulesExperiment import HELD_OUT_COLUMNS, REAL, SMOKE, Experiment, champion_after, load_state


def read_held_out_rows(experiment: Experiment) -> list[dict]:
    path = experiment.logs / "heldOut.tsv"
    if not path.exists():
        return []
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle, delimiter="\t"))


def append_held_out_row(experiment: Experiment, row: dict) -> None:
    path = experiment.logs / "heldOut.tsv"
    is_new = not path.exists()
    with path.open("a", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=HELD_OUT_COLUMNS, delimiter="\t")
        if is_new:
            writer.writeheader()
        writer.writerow(row)


def score_champions(experiment: Experiment, checkpoint: int, scripts: ScriptStore, steps_by_script: dict[str, list[int]], session: int) -> None:
    states = [load_state(experiment, repeat, arm) for repeat, arm in experiment.instances()]
    to_score = sorted({scripts.put(STARTING_SCRIPT), *(champion_after(state, checkpoint) for state in states)})
    done = {(row["script"], row["seed"]) for row in read_held_out_rows(experiment)}
    total = len(to_score) * len(experiment.held_out_seeds)
    print(f"== Held-out scoring at {checkpoint} runs per arm: {len(to_score)} different scripts x {len(experiment.held_out_seeds)} seeds.", flush=True)
    for seed in experiment.held_out_seeds:
        order = to_score[:]
        random.Random(seed).shuffle(order)  # fixed by the seed, so a restart continues the same round
        for script in order:
            if (script, str(seed)) in done:
                continue
            log_path = experiment.logs / "runLogs" / f"heldOut_{script}_seed{seed}.log"
            result = run_on_mains_power(scripts.get(script), seed, experiment.logs / "work", log_path, steps_by_script)
            append_held_out_row(experiment, {"session": session, "finishedAt": datetime.now().isoformat(timespec="seconds"), "script": script,
                                             "seed": seed, **result})
            done.add((script, str(seed)))
            finished = sum(key[0] in to_score for key in done)
            print(f"[held-out {finished}/{total}] {script} seed {seed}: {result['status']} {result['val_bpb']}", flush=True)


def main() -> None:
    from runThreeKeepRulesOnAutoresearchLoop import start_session, steps_of_recorded_runs  # here: the driver imports this module too

    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--checkpoint", type=int, required=True, help="runs per arm at which each arm's champion is taken (100 or 300)")
    parser.add_argument("--smoke", action="store_true", help="score the 15-minute plumbing check instead of the real experiment")
    arguments = parser.parse_args()
    experiment = SMOKE if arguments.smoke else REAL
    if arguments.checkpoint not in experiment.checkpoints:
        parser.error(f"--checkpoint must be one of {experiment.checkpoints}")
    verify_frozen_files()
    refuse_low_power_mode()
    scripts = ScriptStore(experiment.logs / "scripts")
    score_champions(experiment, arguments.checkpoint, scripts, steps_of_recorded_runs(experiment), start_session(experiment))


if __name__ == "__main__":
    main()
