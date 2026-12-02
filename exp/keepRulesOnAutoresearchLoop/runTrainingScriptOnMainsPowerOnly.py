"""Run one training script once, on mains power only, and refuse to record a run the machine did not make at normal speed.

Every arm and the held-out scoring use this one function, so all runs are made and scored in exactly the same way.
The training and the evaluation themselves are done by `run_once` from exp/gateOnArchitectureEdits (not duplicated here).

IMPORTANT: each run trains for a fixed 30 s of wall-clock time, so a slower machine gives a worse val_bpb by itself.
On battery the Mac does about 110 steps per run, on mains about 146, which shifts val_bpb by about 0.06 (measured 2026-12-02).
Therefore: (1) no run starts on battery, the driver waits; (2) a run during which the Mac went to battery or to sleep is thrown
away and redone; (3) a script whose step count differs by more than 10% from its own earlier runs stops everything.
"""

import hashlib
import platform
import re
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXP = HERE.parent
REPOSITORY = EXP.parent
sys.path.insert(0, str(EXP / "gateOnArchitectureEdits"))

from runStartingScriptWithEditsAndSeed import REPO, SEED_CALL, SUMMARY_FIELDS, run_once, verify_frozen_files  # noqa: E402

STARTING_SCRIPT = (REPO / "train.py").read_text(encoding="utf-8")
# WARNING: measured on this Mac (M2 Max): about 146 steps on mains, about 110 on battery or in Low Power Mode.
# The unchanged starting script must reach this many steps, otherwise the machine is not at mains speed.
MIN_STEPS_OF_STARTING_SCRIPT_AT_MAINS_SPEED = 130
# The same script must get about the same number of steps every time. Heat moves it by up to 5%; battery vs mains by 33%.
MAX_STEP_RATIO_FOR_SAME_SCRIPT = 1.10
# A normal run takes about 38 s in total. Karpathy's rule is "more than twice the budget counts as a failure"; same here.
MAX_TOTAL_SECONDS_OF_ONE_RUN = 75
SECONDS_BETWEEN_POWER_CHECKS = 30
RUN_FIELDS = ("status", *SUMMARY_FIELDS, "wall_seconds")


def script_hash(source: str) -> str:
    return hashlib.sha256(source.encode("utf-8")).hexdigest()[:16]


class ScriptStore:
    """Training scripts on disk, named by the hash of their text, so states and logs can refer to a script by its hash."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        folder.mkdir(parents=True, exist_ok=True)

    def put(self, source: str) -> str:
        name = script_hash(source)
        path = self.folder / f"{name}.py"
        if not path.exists():
            write_atomically(path, source)
        return name

    def get(self, name: str) -> str:
        return (self.folder / f"{name}.py").read_text(encoding="utf-8")


def write_atomically(path: Path, text: str) -> None:
    """Write through a temporary file, so a crash or a closed lid never leaves a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    temporary.replace(path)


def command_output(command: list[str]) -> str:
    return subprocess.run(command, capture_output=True, text=True, check=True).stdout


def on_mains_power() -> bool:
    """True when macOS reports that it draws from the power adapter (first line of `pmset -g batt`)."""
    first_line = command_output(["pmset", "-g", "batt"]).splitlines()[0]
    if "AC Power" not in first_line and "Battery Power" not in first_line:
        raise RuntimeError(f"Cannot tell the power source from pmset: {first_line!r}")
    return "AC Power" in first_line


def refuse_low_power_mode() -> None:
    """Low Power Mode slows the Mac like battery does. Stop when it is on; say so when pmset does not report it at all."""
    settings = command_output(["pmset", "-g"])
    match = re.search(r"^\s*lowpowermode\s+(\d)", settings, re.MULTILINE)
    if match is None:
        print("NOTE: pmset does not report Low Power Mode on this Mac. Check System Settings > Battery yourself: it must be off.", flush=True)
    elif match.group(1) != "0":
        raise RuntimeError("Low Power Mode is on. Switch it off in System Settings > Battery (also for 'on power adapter'), then start again.")


def wait_for_mains_power() -> None:
    announced = False
    while not on_mains_power():
        if not announced:
            print(f"PAUSED: on battery. Waiting for mains power (checking every {SECONDS_BETWEEN_POWER_CHECKS} s) ...", flush=True)
            announced = True
        time.sleep(SECONDS_BETWEEN_POWER_CHECKS)
    if announced:
        print("RESUMED: back on mains power.", flush=True)


def describe_machine_and_commit() -> dict:
    """What is needed to reproduce a session: commit, hardware, software and the frozen files' hashes."""
    import torch  # imported here so the offline tests do not need it

    def git(*arguments: str) -> str:
        return command_output(["git", "-C", str(REPOSITORY), *arguments]).strip()

    return {
        "commit": git("rev-parse", "HEAD"),
        "uncommittedChangesInExp": bool(git("status", "--porcelain", "--", "exp/keepRulesOnAutoresearchLoop", "exp/autoresearch_local_s", "skills")),
        "machine": command_output(["sysctl", "-n", "hw.model"]).strip(),
        "chip": command_output(["sysctl", "-n", "machdep.cpu.brand_string"]).strip(),
        "memoryBytes": int(command_output(["sysctl", "-n", "hw.memsize"]).strip()),
        "macOS": platform.mac_ver()[0],
        "python": platform.python_version(),
        "torch": torch.__version__,
        "frozenFiles": (REPO / "FROZEN.sha256").read_text(encoding="utf-8").split(),
    }


def stop_if_machine_speed_changed(name: str, steps: int, steps_by_script: dict[str, list[int]], starting_script: str) -> None:
    """Raise, before the run is recorded, when this run's step count shows the machine is not at its normal mains speed."""
    if name == starting_script and steps < MIN_STEPS_OF_STARTING_SCRIPT_AT_MAINS_SPEED:
        raise RuntimeError(
            f"The machine is too slow: the unchanged starting script got {steps} steps, below {MIN_STEPS_OF_STARTING_SCRIPT_AT_MAINS_SPEED}. "
            "This run was NOT recorded. Check mains power, Low Power Mode and other heavy apps, then start the same command again."
        )
    earlier = steps_by_script.get(name, [])
    if earlier and max(steps, *earlier) / min(steps, *earlier) > MAX_STEP_RATIO_FOR_SAME_SCRIPT:
        raise RuntimeError(
            f"The machine's speed changed: script {name} got {steps} steps now, {sorted(earlier)} in its earlier runs. "
            "This run was NOT recorded. Check mains power, Low Power Mode and other heavy apps, then start the same command again."
        )


def run_on_mains_power(source: str, seed: int, work_dir: Path, log_path: Path, steps_by_script: dict[str, list[int]]) -> dict[str, str]:
    """Train and evaluate `source` once with `seed`. Returns status and the summary fields; never returns an interrupted run.

    status: 'ok', 'crashed', 'timeout', 'diverged' (from run_once) or 'tooSlow' (finished, but took more than the allowed time).
    A failed run is a RESULT of the script: it is returned, never retried and never replaced by a default value.
    """
    name, starting_script = script_hash(source), script_hash(STARTING_SCRIPT)
    # run_once builds its script from the frozen starting script plus a list of find/replace edits. One edit that replaces
    # the whole file gives it any script, so the seed handling, the subprocess call and the log parsing are not duplicated.
    whole_file_edit = {"find": STARTING_SCRIPT, "replace": source}
    edit_ids = [] if source == STARTING_SCRIPT else ["wholeFile"]
    log_path.parent.mkdir(parents=True, exist_ok=True)
    while True:
        wait_for_mains_power()
        wall_start, awake_start = time.time(), time.monotonic()
        result = run_once(edit_ids, seed, {"wholeFile": whole_file_edit}, work_dir, log_path)
        wall_seconds, awake_seconds = time.time() - wall_start, time.monotonic() - awake_start
        # time.monotonic() stands still while the Mac sleeps and time.time() does not: a gap means the lid was closed mid-run.
        if wall_seconds - awake_seconds > 2:
            print("DISCARDED: the Mac slept during this run. Redoing it.", flush=True)
            continue
        if not on_mains_power():
            print("DISCARDED: the Mac went to battery during this run. Redoing it once mains power is back.", flush=True)
            continue
        break
    if result["status"] == "ok" and wall_seconds > MAX_TOTAL_SECONDS_OF_ONE_RUN:
        result = {**result, "status": "tooSlow", "val_bpb": ""}
    if result["num_steps"]:
        stop_if_machine_speed_changed(name, int(result["num_steps"]), steps_by_script, starting_script)
        steps_by_script.setdefault(name, []).append(int(result["num_steps"]))
    return {**result, "wall_seconds": f"{wall_seconds:.1f}"}


__all__ = [
    "EXP", "HERE", "REPO", "RUN_FIELDS", "SEED_CALL", "STARTING_SCRIPT", "ScriptStore", "describe_machine_and_commit",
    "refuse_low_power_mode", "run_on_mains_power", "script_hash", "verify_frozen_files", "write_atomically",
]
