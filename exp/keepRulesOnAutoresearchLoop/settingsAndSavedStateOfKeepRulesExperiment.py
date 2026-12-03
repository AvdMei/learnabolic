"""Settings of the keep-rules experiment (decided with the user on 2026-12-02) and where its saved state lives.

Budget: every arm gets the same number of training runs. A crashed run counts as a run. Held-out scoring is outside the budget.
IMPORTANT: the two checkpoints (100 and 300 runs per arm) were fixed before any run and BOTH are reported, whatever they show.
The number of repeats is not extended after looking at results.
Seeds: Karpathy 42; SkillOpt 3001..3004; Learnabolic 100000 (faster arm: 200000) + 10000 * repeat + pair number; held-out 9001..9008.
IMPORTANT: the arm `learnabolicFaster` was added on 2026-12-03 after the one-hour test, before any run of the real experiment.
It is exploratory: the three planned arms are the main comparison (see LearnabolicFasterArm).
WARNING: seeds 42, 1001..1006 (noise measurement) and 2001..2010 (true-effect measurement) were used before; the held-out seeds
9001..9008 are seen by no keep rule and by no earlier measurement.
"""

import argparse
import json
from dataclasses import dataclass
from pathlib import Path

from decideKeepOrDiscardForEachArm import ARMS
from runTrainingScriptOnMainsPowerOnly import EXP, write_atomically


@dataclass(frozen=True)
class Experiment:
    name: str
    repeats: int
    checkpoints: tuple[int, ...]
    held_out_seeds: tuple[int, ...]
    arms: tuple[str, ...] = tuple(ARMS)
    flag: str = ""  # command-line flag that selects this experiment; empty for the real one

    @property
    def logs(self) -> Path:
        return EXP / "logs" / self.name

    def state_path(self, repeat: int, arm: str) -> Path:
        return self.logs / "state" / f"repeat{repeat}_{arm}.json"

    def instances(self) -> list[tuple[int, str]]:
        return [(repeat, arm) for repeat in range(1, self.repeats + 1) for arm in self.arms]


REAL = Experiment(name="keepRules", repeats=4, checkpoints=(100, 300), held_out_seeds=tuple(range(9001, 9009)))
# A 15-minute check of the plumbing (GPU, API key, pause and resume). Its logs are separate and are never analysed as results.
SMOKE = Experiment(name="keepRulesSmoke", repeats=1, checkpoints=(5,), held_out_seeds=(9001, 9002), flag="--smoke")
# A one-hour test (asked for by the user on 2026-12-03, before the real run): 3 arms x 25 runs + at most 8 held-out runs, about 37.5 s each.
# WARNING: NOT a result. One repeat cannot separate the rules, and in 25 runs (12 pairs) the Learnabolic rule cannot promote at all:
# it needs at least 13 wins in a row. The test shows whether everything works, how good and how varied the proposals are, how
# stable the step counts are and what the proposer costs. Its logs are separate and are never mixed with the real experiment.
ONE_HOUR_TEST = Experiment(name="keepRulesOneHourTest", repeats=1, checkpoints=(25,), held_out_seeds=(9001, 9002), flag="--one-hour-test",
                           arms=("karpathy", "skillopt", "learnabolic"))  # as it was run on 2026-12-03, before the fourth arm existed
HELD_OUT_COLUMNS = ("session", "finishedAt", "script", "seed", "status", "val_bpb", "num_steps", "training_seconds", "total_seconds",
                    "num_params_M", "wall_seconds")


def add_experiment_flags(parser: argparse.ArgumentParser) -> None:
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--smoke", action="store_true", help="the 15-minute plumbing check: 1 repeat, 5 runs per arm, 2 held-out seeds (NOT a result)")
    group.add_argument("--one-hour-test", action="store_true", help="the one-hour test: 1 repeat, 25 runs per arm, 2 held-out seeds (NOT a result)")


def experiment_from_flags(arguments: argparse.Namespace) -> Experiment:
    if arguments.smoke:
        return SMOKE
    return ONE_HOUR_TEST if arguments.one_hour_test else REAL


def load_state(experiment: Experiment, repeat: int, arm: str) -> dict:
    path = experiment.state_path(repeat, arm)
    if not path.exists():
        raise FileNotFoundError(f"No saved state for repeat {repeat}, arm '{arm}': {path}. Has the loop been run?")
    return json.loads(path.read_text(encoding="utf-8"))


def save_state(experiment: Experiment, state: dict) -> None:
    write_atomically(experiment.state_path(state["repeat"], state["arm"]), json.dumps(state, indent=1) + "\n")


def champion_after(state: dict, runs: int) -> str:
    """The script an arm held as champion after its first `runs` training runs."""
    if len(state["runs"]) < runs:
        raise ValueError(f"Repeat {state['repeat']}, arm '{state['arm']}' has only {len(state['runs'])} runs; {runs} are needed.")
    return state["runs"][runs - 1]["championAfter"]
