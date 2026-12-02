"""Loop driver: three keep rules (Karpathy, SkillOpt, Learnabolic) on Karpathy's autoresearch loop, 4 repeats, interleaved.

Each of the 12 (repeat, arm) combinations gets ONE training run in turn, so every arm sees the same machine conditions over time
and all of them reach a checkpoint together. At each checkpoint (100 and 300 runs per arm) the champions are scored on held-out
seeds. About 37.5 s per run: the first checkpoint takes about 14 hours, the second about 39 hours in total.

Run from your own terminal (the Claude sandbox cannot reach the GPU), on MAINS POWER, with ANTHROPIC_API_KEY set there:

  caffeinate -i /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/runThreeKeepRulesOnAutoresearchLoop.py

Add --smoke for a 15-minute check of the plumbing first (separate logs, never analysed as a result).

Pausing: unplug or close the lid whenever you like. On battery the loop waits; a run that was interrupted is thrown away and
redone; back on mains it continues by itself. After Ctrl-C, a crash or a restart, the same command continues where it stopped:
every finished run and every proposal is already on disk (exp/logs/keepRules/).
What costs money: one Claude Haiku 5.5 call per new proposal, about $4 in total (see proposeEditToTrainingScriptWithClaudeHaiku.py).
"""

import argparse
import json
import random
import time
from datetime import datetime

from decideKeepOrDiscardForEachArm import ARMS
from proposeEditToTrainingScriptWithClaudeHaiku import EFFORT, MODEL, ClaudeHaikuProposer
from runTrainingScriptOnMainsPowerOnly import (
    STARTING_SCRIPT, ScriptStore, describe_machine_and_commit, refuse_low_power_mode, run_on_mains_power, verify_frozen_files,
)
from scoreChampionsOnHeldOutSeeds import read_held_out_rows, score_champions
from settingsAndSavedStateOfKeepRulesExperiment import REAL, SMOKE, Experiment, save_state


def start_session(experiment: Experiment) -> int:
    """Append one line to sessions.jsonl with the commit, hardware and settings of this start; every run refers to it by number."""
    path = experiment.logs / "sessions.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    session = len(path.read_text(encoding="utf-8").splitlines()) + 1 if path.exists() else 1
    record = {"session": session, "startedAt": datetime.now().isoformat(timespec="seconds"), **describe_machine_and_commit(),
              "experiment": experiment.name, "repeats": experiment.repeats, "checkpoints": experiment.checkpoints,
              "heldOutSeeds": experiment.held_out_seeds, "proposerModel": MODEL, "proposerEffort": EFFORT}
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record) + "\n")
    return session


def steps_of_recorded_runs(experiment: Experiment) -> dict[str, list[int]]:
    """script -> step counts of all its recorded runs, for the check that the machine still runs at the same speed."""
    steps: dict[str, list[int]] = {}
    rows = read_held_out_rows(experiment)
    for path in sorted((experiment.logs / "state").glob("repeat*_*.json")):
        rows += json.loads(path.read_text(encoding="utf-8"))["runs"]
    for row in rows:
        if row["num_steps"]:
            steps.setdefault(row["script"], []).append(int(row["num_steps"]))
    return steps


def load_or_create_arms(experiment: Experiment, scripts: ScriptStore) -> list:
    """One arm object per (repeat, arm), continued from its saved state when there is one."""
    starting_script, arms = scripts.put(STARTING_SCRIPT), []
    for repeat, name in experiment.instances():
        path = experiment.state_path(repeat, name)
        state = json.loads(path.read_text(encoding="utf-8")) if path.exists() else ARMS[name].new_state(starting_script, repeat)
        proposer = ClaudeHaikuProposer(experiment.logs / "proposals" / f"repeat{repeat}", scripts)
        arms.append(ARMS[name](state, proposer.propose))
    return arms


def run_one_turn(experiment: Experiment, arm, scripts: ScriptStore, steps_by_script: dict[str, list[int]], session: int, budget: int) -> None:
    """One training run for one arm: ask the arm what to run, run it, let the arm decide, save. Nothing is saved for an interrupted run.

    IMPORTANT (fairness): a call to Claude takes several seconds in which the GPU cools down, and the Karpathy arm needs a new
    proposal far more often than the others. So the proposal for an arm's NEXT run is fetched right after its own run, and the
    order of the arms is reshuffled every round: the cooler machine then benefits whichever arm happens to come next, not always
    the arm that asked.
    """
    state = arm.state
    run = arm.next_run()
    index = len(state["runs"]) + 1
    log_path = experiment.logs / "runLogs" / f"repeat{state['repeat']}_{state['arm']}_{index:03d}.log"
    result = run_on_mains_power(scripts.get(run["script"]), run["seed"], experiment.logs / "work", log_path, steps_by_script)
    decisions_before = len(state["decisions"])
    arm.record(run, result)
    state["runs"].append({"index": index, "session": session, "finishedAt": datetime.now().isoformat(timespec="seconds"), **run, **result,
                          "championAfter": state["champion"]})
    save_state(experiment, state)
    verdict = ""
    if len(state["decisions"]) > decisions_before:
        verdict = " -> KEPT" if state["decisions"][-1]["kept"] else " -> discarded"
    print(f"[{index}/{budget} repeat {state['repeat']} {state['arm']}] {run['role']} seed {run['seed']}: {result['status']} {result['val_bpb']} "
          f"({result['num_steps']} steps){verdict}", flush=True)
    if index < experiment.checkpoints[-1]:
        arm.next_run()  # fetches the next proposal now when one is needed; the saved state does not depend on this call


def run_until(experiment: Experiment, arms: list, budget: int, scripts: ScriptStore, steps_by_script: dict[str, list[int]], session: int) -> None:
    """Rounds of one run per arm, in an order reshuffled every round, until every arm has `budget` runs."""
    while True:
        round_number = min(len(arm.state["runs"]) for arm in arms)
        if round_number >= budget:
            return
        order = arms[:]
        random.Random(round_number).shuffle(order)  # fixed by the round number, so a restart continues the same round
        for arm in order:
            if len(arm.state["runs"]) == round_number:  # after a restart: skip the arms that already ran in this round
                run_one_turn(experiment, arm, scripts, steps_by_script, session, budget)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--smoke", action="store_true", help="15-minute check of the plumbing: 1 repeat, 5 runs per arm, 2 held-out seeds")
    experiment = SMOKE if parser.parse_args().smoke else REAL
    verify_frozen_files()
    refuse_low_power_mode()
    scripts = ScriptStore(experiment.logs / "scripts")
    arms = load_or_create_arms(experiment, scripts)
    steps_by_script = steps_of_recorded_runs(experiment)
    session, started = start_session(experiment), time.time()
    done = sum(len(arm.state["runs"]) for arm in arms)
    print(f"{len(arms)} arms x {experiment.checkpoints[-1]} runs = {len(arms) * experiment.checkpoints[-1]} runs, {done} already finished. "
          f"Session {session}.", flush=True)
    for checkpoint in experiment.checkpoints:
        run_until(experiment, arms, checkpoint, scripts, steps_by_script, session)
        score_champions(experiment, checkpoint, scripts, steps_by_script, session)
        flag = " --smoke" if experiment is SMOKE else ""
        print(f"== Checkpoint {checkpoint} is complete after {(time.time() - started) / 3600:.1f} h in this session. Tell Claude, or see the result with:\n"
              f"   /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/compareKeepRulesOnHeldOutSeeds.py "
              f"--checkpoint {checkpoint}{flag}", flush=True)
    print("== Done.", flush=True)


if __name__ == "__main__":
    main()
