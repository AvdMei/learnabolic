"""Run the frozen starting script once, with a list of candidate edits applied and a given random seed.

Shared by the true-effect measurement and (later) the gates, so every arm runs and is scored in exactly the same way.
The evaluation (prepare.py, evaluate_bpb) is copied unchanged; only train.py receives edits.

IMPORTANT: a run that crashes, times out or diverges is a RESULT of the edit (status != "ok", no val_bpb). It is recorded,
never retried and never replaced by a default value. A broken environment (no GPU) is different: that raises and stops everything.
"""

import hashlib
import json
import math
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXP = HERE.parent
REPO = EXP / "autoresearch_local_s"
EDITS_PATH = HERE / "candidateEditsToStartingScript.json"
SEED_CALL = "manual_seed(42)"  # appears twice in train.py (cpu and cuda)
# A normal run takes about 40 s. Deeper or wider edits evaluate more slowly; beyond this the edit counts as failed.
RUN_TIMEOUT_SECONDS = 300
SUMMARY_FIELDS = ("val_bpb", "num_steps", "training_seconds", "total_seconds", "num_params_M")


def verify_frozen_files() -> None:
    """Refuse to run if the evaluation file or the starting script differs from the hashes recorded before any run."""
    for line in (REPO / "FROZEN.sha256").read_text(encoding="utf-8").splitlines():
        expected, relative = line.split()
        actual = hashlib.sha256((EXP / relative).read_bytes()).hexdigest()
        if actual != expected:
            raise RuntimeError(f"Frozen file changed: exp/{relative}. Restore it before running anything.")


def load_candidate_edits() -> dict[str, dict]:
    edits = json.loads(EDITS_PATH.read_text(encoding="utf-8"))["edits"]
    by_id = {edit["id"]: edit for edit in edits}
    if len(by_id) != len(edits):
        raise ValueError(f"Duplicate edit id in {EDITS_PATH}")
    return by_id


def build_training_script(edit_ids: list[str], seed: int, edits: dict[str, dict]) -> str:
    """Starting script + edits (in the given order) + seed. Every replacement must match exactly once (the seed: twice)."""
    source = (REPO / "train.py").read_text(encoding="utf-8")
    for edit_id in edit_ids:
        edit = edits[edit_id]
        if source.count(edit["find"]) != 1:
            # Two edits to the same setting cannot be stacked: the second no longer finds the original line.
            raise ValueError(f"Edit '{edit_id}' does not match exactly one line (found {source.count(edit['find'])}).")
        source = source.replace(edit["find"], edit["replace"])
    if source.count(SEED_CALL) != 2:
        raise ValueError(f"Expected '{SEED_CALL}' twice in train.py, found {source.count(SEED_CALL)}.")
    return source.replace(SEED_CALL, f"manual_seed({seed})")


def read_summary(log_text: str) -> dict[str, str]:
    """The 'name: value' lines train.py prints after the final evaluation."""
    found = {}
    for field in SUMMARY_FIELDS:
        match = re.search(rf"^{field}:\s+(\S+)\s*$", log_text, re.MULTILINE)
        if match:
            found[field] = match.group(1)
    return found


def run_once(edit_ids: list[str], seed: int, edits: dict[str, dict], work_dir: Path, log_path: Path) -> dict[str, str]:
    """Train and evaluate once. Returns status ('ok', 'crashed', 'timeout', 'diverged') plus the summary fields ('' when absent)."""
    work_dir.mkdir(parents=True, exist_ok=True)
    (work_dir / "prepare.py").write_bytes((REPO / "prepare.py").read_bytes())
    (work_dir / "train.py").write_text(build_training_script(edit_ids, seed, edits), encoding="utf-8")
    try:
        with log_path.open("w", encoding="utf-8") as log:
            exit_code = subprocess.run([sys.executable, "train.py"], cwd=work_dir, stdout=log, stderr=subprocess.STDOUT, timeout=RUN_TIMEOUT_SECONDS).returncode
        status = "ok" if exit_code == 0 else "crashed"
    except subprocess.TimeoutExpired:
        status = "timeout"
    log_text = log_path.read_text(encoding="utf-8", errors="replace")
    if "MPS (Metal Performance Shaders) is not available" in log_text:
        raise RuntimeError("The GPU (MPS) is not reachable. Run this from your own terminal, not from the Claude sandbox.")
    summary = read_summary(log_text) if status == "ok" else {}
    if status == "ok":
        if "val_bpb" not in summary:
            raise RuntimeError(f"Run exited normally but printed no val_bpb. See {log_path}")
        if not math.isfinite(float(summary["val_bpb"])):
            status, summary = "diverged", {key: value for key, value in summary.items() if key != "val_bpb"}
    return {"status": status, **{field: summary.get(field, "") for field in SUMMARY_FIELDS}}
