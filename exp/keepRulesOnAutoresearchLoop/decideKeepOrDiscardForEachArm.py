"""The keep rules, each as a small state machine that asks for ONE training run at a time and records its result.

All arms run Karpathy's loop (propose an edit to the champion, train, decide) and differ only in the decision:

- KarpathyArm:    one run of the candidate on seed 42; kept when its val_bpb is lower than the champion's stored val_bpb.
- SkillOptArm:    the candidate's mean score on 4 fixed selection seeds must beat the champion's CACHED mean (never re-measured),
                  decided by the real `evaluate_gate` of microsoft/SkillOpt (commit 8e17c25, third_party/SkillOpt).
- LearnabolicArm: "compare: paired" mode. Challenger and champion both train on the same fresh seed; the challenger wins or loses
                  that pair; Learnabolic's real SPRT (core.mjs: 60% vs 50%, alpha = beta = 0.1, cap 200) promotes or rejects.
- LearnabolicFasterArm: the same, with the SPRT asking "75% vs 50%". EXPLORATORY, added after the one-hour test (see the class).

The state of an arm is a plain dict (saved as JSON after every run), so a stopped loop continues exactly where it was.
IMPORTANT: val_bpb is LOWER-is-better everywhere in this file. Only SkillOpt's "soft" score is higher-is-better (see to_soft).
WARNING: "champion" is the script an arm currently builds on. Its stored score is what the RULE believes, measured on the seeds
the rule saw; the unbiased quality of a champion comes only from scoreChampionsOnHeldOutSeeds.py.
"""

import importlib.util
import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
SKILLOPT_GATE = HERE.parents[1] / "third_party" / "SkillOpt" / "skillopt" / "evaluation" / "gate.py"
LEARNABOLIC_BRIDGE = HERE / "decideLearnabolicPairedSprtStep.mjs"

KARPATHY_SEED = 42  # hard-coded in Karpathy's train.py; his loop never changes it
SKILLOPT_SELECTION_SEEDS = (3001, 3002, 3003, 3004)
# Linear map of val_bpb onto SkillOpt's 0..1 "soft" score. Linear, so it never changes which mean is higher.
SOFT_BPB_RANGE = 4.0
LEARNABOLIC_MAX_CHALLENGERS = 3  # MAX_CHALLENGERS in cli.mjs (not exported there)
LEARNABOLIC_FIRST_PAIR_SEED = 100_000  # + 10_000 * repeat + pair number; far from 42, 1001.., 2001.., 3001.. and the held-out 9001..

# propose(champion, k) -> {"script": hash, "description": text}: the k-th proposed edit (0-based) to that champion script.
Propose = Callable[[str, int], dict]


def bpb_of(result: dict) -> float | None:
    """val_bpb of a finished run, or None when the run failed (crashed, timed out, diverged or was too slow)."""
    return float(result["val_bpb"]) if result["status"] == "ok" else None


def load_skillopt_evaluate_gate():
    """Load SkillOpt's gate.py by path, so its package imports (model backends, API clients) are not needed."""
    if not SKILLOPT_GATE.exists():
        raise FileNotFoundError(f"{SKILLOPT_GATE} not found. Clone microsoft/SkillOpt at commit 8e17c25 into third_party/SkillOpt first.")
    spec = importlib.util.spec_from_file_location("skillopt_gate", SKILLOPT_GATE)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses needs the module registered while it is being executed
    spec.loader.exec_module(module)
    return module.evaluate_gate


def ask_learnabolic(request: dict) -> dict:
    """One call to Learnabolic's real statistics (core.mjs) through the Node bridge."""
    done = subprocess.run(["node", str(LEARNABOLIC_BRIDGE)], input=json.dumps(request), capture_output=True, text=True)
    if done.returncode != 0:
        raise RuntimeError(f"Learnabolic bridge failed for {request}: {done.stderr.strip()}")
    return json.loads(done.stdout)


def to_soft(bpb: float | None) -> float:
    """SkillOpt's per-item score in 0..1, higher is better. A failed run scores 0, as a failed rollout does in SkillOpt."""
    return 0.0 if bpb is None else min(1.0, max(0.0, 1.0 - bpb / SOFT_BPB_RANGE))


class KarpathyArm:
    """Keep-if-lower on one run with the fixed seed, against the champion's one stored run."""

    name = "karpathy"

    @staticmethod
    def new_state(starting_script: str, repeat: int) -> dict:
        return {"arm": "karpathy", "repeat": repeat, "champion": starting_script, "championBpb": None, "proposalsForChampion": 0, "pending": None,
                "decisions": [], "runs": []}

    def __init__(self, state: dict, propose: Propose) -> None:
        self.state, self.propose = state, propose

    def next_run(self) -> dict:
        s = self.state
        if s["championBpb"] is None:
            return {"script": s["champion"], "seed": KARPATHY_SEED, "role": "baseline"}
        if s["pending"] is None:
            s["pending"] = self.propose(s["champion"], s["proposalsForChampion"])
        return {"script": s["pending"]["script"], "seed": KARPATHY_SEED, "role": "candidate"}

    def record(self, run: dict, result: dict) -> None:
        s, bpb = self.state, bpb_of(result)
        if run["role"] == "baseline":
            if bpb is None:
                raise RuntimeError(f"The unchanged starting script failed ({result['status']}); nothing can be compared against it.")
            s["championBpb"] = bpb
            return
        kept = bpb is not None and bpb < s["championBpb"]  # Karpathy: "if val_bpb improved (lower)"; equal or worse is discarded
        s["decisions"].append({"afterRun": len(s["runs"]) + 1, "candidate": run["script"], "parent": s["champion"], "kept": kept,
                               "candidateBpb": bpb, "championBpb": s["championBpb"], "description": s["pending"]["description"]})
        if kept:
            s.update(champion=run["script"], championBpb=bpb, proposalsForChampion=0)
        else:
            s["proposalsForChampion"] += 1
        s["pending"] = None


class SkillOptArm:
    """SkillOpt's validation gate on a fixed selection split, with the incumbent's score cached as in its trainer."""

    name = "skillopt"

    @staticmethod
    def new_state(starting_script: str, repeat: int) -> dict:
        return {"arm": "skillopt", "repeat": repeat, "champion": starting_script, "championScore": None, "best": starting_script, "bestScore": None,
                "bestStep": 0, "step": 0, "baselineSofts": [], "proposalsForChampion": 0, "pending": None, "decisions": [], "runs": []}

    def __init__(self, state: dict, propose: Propose) -> None:
        self.state, self.propose, self.evaluate_gate = state, propose, load_skillopt_evaluate_gate()

    def next_run(self) -> dict:
        s = self.state
        if s["championScore"] is None:
            return {"script": s["champion"], "seed": SKILLOPT_SELECTION_SEEDS[len(s["baselineSofts"])], "role": "baseline"}
        if s["pending"] is None:
            s["pending"] = {**self.propose(s["champion"], s["proposalsForChampion"]), "softs": [], "bpbs": []}
        return {"script": s["pending"]["script"], "seed": SKILLOPT_SELECTION_SEEDS[len(s["pending"]["softs"])], "role": "candidate"}

    def record(self, run: dict, result: dict) -> None:
        s, bpb = self.state, bpb_of(result)
        if run["role"] == "baseline":
            if bpb is None:
                raise RuntimeError(f"The unchanged starting script failed ({result['status']}); nothing can be compared against it.")
            s["baselineSofts"].append(to_soft(bpb))
            if len(s["baselineSofts"]) == len(SKILLOPT_SELECTION_SEEDS):
                s["championScore"] = s["bestScore"] = sum(s["baselineSofts"]) / len(s["baselineSofts"])
            return
        pending = s["pending"]
        pending["softs"].append(to_soft(bpb))
        pending["bpbs"].append(bpb)
        if len(pending["softs"]) < len(SKILLOPT_SELECTION_SEEDS):
            return
        s["step"] += 1
        candidate_score = sum(pending["softs"]) / len(pending["softs"])
        gate = self.evaluate_gate(
            candidate_skill=run["script"], cand_hard=0.0, current_skill=s["champion"], current_score=s["championScore"], best_skill=s["best"],
            best_score=s["bestScore"], best_step=s["bestStep"], global_step=s["step"], cand_soft=candidate_score, metric="soft",
        )
        kept = gate.action != "reject"
        s["decisions"].append({"afterRun": len(s["runs"]) + 1, "candidate": run["script"], "parent": s["champion"], "kept": kept, "action": gate.action,
                               "candidateScore": candidate_score, "championScore": s["championScore"], "candidateBpbs": pending["bpbs"],
                               "description": pending["description"]})
        s.update(champion=gate.current_skill, championScore=gate.current_score, best=gate.best_skill, bestScore=gate.best_score, bestStep=gate.best_step)
        if s["champion"] != s["best"]:
            # With a strict "better than current" gate and one line of descent the current skill is always the best one.
            raise RuntimeError("SkillOpt's current skill differs from its best skill; this loop assumes they are the same.")
        s["proposalsForChampion"] = 0 if kept else s["proposalsForChampion"] + 1
        s["pending"] = None


class LearnabolicArm:
    """Learnabolic's gate in "compare: paired" mode: Thompson sampling over up to 3 challengers, SPRT on paired wins."""

    name = "learnabolic"
    sprt_p1: float | None = None  # None = the default shipped in core.mjs (0.6)
    first_pair_seed = LEARNABOLIC_FIRST_PAIR_SEED

    @classmethod
    def new_state(cls, starting_script: str, repeat: int) -> dict:
        return {"arm": cls.name, "repeat": repeat, "champion": starting_script, "proposalsForChampion": 0, "open": [], "rngSeed": repeat, "pairs": 0,
                "pending": None, "decisions": [], "runs": []}

    def __init__(self, state: dict, propose: Propose) -> None:
        self.state, self.propose = state, propose

    def next_run(self) -> dict:
        s = self.state
        if s["pending"] is None:
            # cli.mjs prints PROPOSE while fewer than 3 challengers are open; here the proposer always answers at once.
            # (In paired mode the champion needs no runs of its own, so the CLI's one champion-only use is left out.)
            while len(s["open"]) < LEARNABOLIC_MAX_CHALLENGERS:
                proposal = self.propose(s["champion"], s["proposalsForChampion"])
                s["proposalsForChampion"] += 1
                s["open"].append({"id": proposal["script"], "description": proposal["description"], "a": 1, "b": 1, "llr": 0, "n": 0})
            picked = ask_learnabolic({"op": "pick", "seed": s["rngSeed"], "challengers": [{"id": c["id"], "a": c["a"], "b": c["b"]} for c in s["open"]]})
            s["rngSeed"] = picked["nextSeed"]
            s["pairs"] += 1
            # The two runs of a pair alternate in order, so neither side is always the one that runs on the warmer machine.
            order = ["challenger", "champion"] if s["pairs"] % 2 else ["champion", "challenger"]
            s["pending"] = {"challenger": picked["id"], "seed": self.first_pair_seed + 10_000 * s["repeat"] + s["pairs"], "order": order, "done": {}}
        pending = s["pending"]
        role = next(role for role in pending["order"] if role not in pending["done"])
        return {"script": pending["challenger"] if role == "challenger" else s["champion"], "seed": pending["seed"], "role": role}

    def record(self, run: dict, result: dict) -> None:
        s, pending = self.state, self.state["pending"]
        pending["done"][run["role"]] = {"status": result["status"], "bpb": bpb_of(result)}
        if len(pending["done"]) < 2:
            return
        challenger_bpb, champion_bpb = pending["done"]["challenger"]["bpb"], pending["done"]["champion"]["bpb"]
        entry = next(c for c in s["open"] if c["id"] == pending["challenger"])
        request = {"op": "score", "a": entry["a"], "b": entry["b"], "llr": entry["llr"], "n": entry["n"]}
        if challenger_bpb is not None and champion_bpb is not None:
            request.update(challengerBpb=challenger_bpb, championBpb=champion_bpb)
        else:
            # A failed run loses its pair: the challenger loses (0) when only it failed, wins (1) when only the champion failed.
            request["s"] = 0.5 if challenger_bpb is None and champion_bpb is None else (0.0 if challenger_bpb is None else 1.0)
        if self.sprt_p1 is not None:
            request["p1"] = self.sprt_p1
        scored = ask_learnabolic(request)
        entry.update(a=scored["a"], b=scored["b"], llr=scored["llr"], n=scored["n"])
        if not math.isfinite(entry["llr"]):
            raise RuntimeError(f"Learnabolic's log-likelihood ratio is not finite for {entry['id']}")
        if scored["decision"] != "continue":
            kept = scored["decision"] == "promote"
            s["decisions"].append({"afterRun": len(s["runs"]) + 1, "candidate": entry["id"], "parent": s["champion"], "kept": kept, "pairs": entry["n"],
                                   "llr": entry["llr"], "winShare": (entry["a"] - 1) / entry["n"], "description": entry["description"]})
            if kept:
                # cli.mjs decide(): the other open challengers were edits of the old champion and are superseded.
                s.update(champion=entry["id"], open=[], proposalsForChampion=0)
            else:
                s["open"].remove(entry)
        s["pending"] = None


class LearnabolicFasterArm(LearnabolicArm):
    """Learnabolic's gate with the SPRT asking "wins 75% of the time rather than 50%": 6 wins in a row promote, 4 losses reject.

    WARNING: EXPLORATORY, not the shipped skill and not part of the plan made before any run. It was added on 2026-12-03 after
    the one-hour test (exp/logs/keepRulesOneHourTest), where the shipped setting (60% vs 50%, at least 13 wins in a row = 26 runs
    per promotion) could not promote an edit that won 6 pairs out of 6. core.mjs accepts p1, but the skill's cli.mjs does not
    offer it. Report this arm separately from the three planned ones; its setting was chosen after looking at data.
    """

    name = "learnabolicFaster"
    sprt_p1 = 0.75
    first_pair_seed = 200_000  # + 10_000 * repeat + pair number: its own seeds, shared with no other arm


ARMS = {arm.name: arm for arm in (KarpathyArm, SkillOptArm, LearnabolicArm, LearnabolicFasterArm)}
