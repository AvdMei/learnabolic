"""Offline simulation of SkillOpt's validation gate on noisy session scores. No GPU, no model calls.

It calls the real `evaluate_gate` from third_party/SkillOpt/skillopt/evaluation/gate.py and mirrors the trainer's flow:
one baseline rollout on the selection split, then per step a train batch with the current skill and one selection rollout of
the candidate, compared against the incumbent's CACHED score (trainer.py keeps selection scores per skill hash and never
re-measures them). Slow update and meta skill are left out: they cost sessions but do not change the gate rule.

Scores are in units of sigma (see gateSimulationScenarios.json).
IMPORTANT: this is a simulation under stated assumptions (Gaussian noise, assumed edit effects), not an experimental result.
It assumes both methods are offered edits of the same quality, so it isolates the gate; it says nothing about which
method proposes better edits.

Run:  /Users/avandermei/Applications/venv_prompt/bin/python -I exp/simulation/simulateSkillOptGate.py
"""

import importlib.util
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
GATE_PATH = HERE.parents[1] / "third_party" / "SkillOpt" / "skillopt" / "evaluation" / "gate.py"


def load_evaluate_gate():
    """Load gate.py by path, so SkillOpt's package imports (model backends, API clients) are not needed."""
    if not GATE_PATH.exists():
        raise FileNotFoundError(f"{GATE_PATH} not found. Clone microsoft/SkillOpt into third_party/SkillOpt first.")
    spec = importlib.util.spec_from_file_location("skillopt_gate", GATE_PATH)
    module = importlib.util.module_from_spec(spec)
    import sys

    sys.modules[spec.name] = module  # dataclasses needs the module registered while it is being executed
    spec.loader.exec_module(module)
    return module.evaluate_gate


def draw_delta(mixture: list[dict], rng: random.Random) -> float:
    """Draw the true effect of one proposed edit from a scenario's mixture."""
    r = rng.random()
    for part in mixture:
        r -= part["share"]
        if r < 0:
            return part["delta"]
    return mixture[-1]["delta"]


def simulate_run(evaluate_gate, mixture, budget, train_batch, selection, seed_share, soft_range, rng) -> dict:
    """One optimisation run with a fixed session budget. Returns what a real run would log, plus the hidden truth."""
    # The selection split is the same seeds every time. `seed_share` is the fraction of the score variance that belongs
    # to the seed and therefore repeats when the same seed is used again (0 = the agent's own randomness dominates).
    seed_effects = [rng.gauss(0, 1) for _ in range(selection)]

    def selection_soft(true_mean: float) -> float:
        scores = [true_mean + seed_share**0.5 * e + (1 - seed_share) ** 0.5 * rng.gauss(0, 1) for e in seed_effects]
        return sum(min(1.0, max(0.0, (x + soft_range) / (2 * soft_range))) for x in scores) / len(scores)

    true_mean = {"s0": 0.0}
    current = best = "s0"
    current_score = best_score = selection_soft(0.0)
    used, served_sum, best_step = selection, 0.0, 0
    run = {"accepted": 0, "rejected": 0, "falseKeeps": 0, "harmfulKeeps": 0}
    step = 0
    while used + train_batch + selection <= budget:
        step += 1
        delta = draw_delta(mixture, rng)
        candidate = f"s{step}"
        true_mean[candidate] = true_mean[current] + delta
        served_sum += train_batch * true_mean[current] + selection * true_mean[candidate]
        used += train_batch + selection
        gate = evaluate_gate(
            candidate_skill=candidate,
            cand_hard=0.0,
            current_skill=current,
            current_score=current_score,
            best_skill=best,
            best_score=best_score,
            best_step=best_step,
            global_step=step,
            cand_soft=selection_soft(true_mean[candidate]),
            metric="soft",
        )
        if gate.action == "reject":
            run["rejected"] += 1
        else:
            run["accepted"] += 1
            run["falseKeeps"] += delta <= 0
            run["harmfulKeeps"] += delta < 0
        current, current_score = gate.current_skill, gate.current_score
        best, best_score, best_step = gate.best_skill, gate.best_score, gate.best_step
    # How far the stored selection score of the final skill overstates its true mean (the winner's curse), in sigma.
    optimism = (best_score * 2 * soft_range - soft_range) - true_mean[best]
    return {**run, "finalGain": true_mean[best], "onlineGain": served_sum / used, "sessionsUsed": used, "selectionOptimism": optimism}


def main() -> None:
    config = json.loads((HERE / "gateSimulationScenarios.json").read_text(encoding="utf-8"))
    evaluate_gate = load_evaluate_gate()
    so = config["skillOpt"]
    rows = []
    for scenario, mixture in config["scenarios"].items():
        for budget in config["budgetsInSessions"]:
            for cfg in so["configs"]:
                for seed_share in so["seedShares"]:
                    rng = random.Random(1000 + budget)
                    runs = [
                        simulate_run(evaluate_gate, mixture, budget, cfg["trainBatch"], cfg["selection"], seed_share, so["softMapRange"], rng)
                        for _ in range(config["repeats"])
                    ]
                    n = len(runs)
                    accepted = sum(r["accepted"] for r in runs)
                    false_keeps = sum(r["falseKeeps"] for r in runs)
                    rows.append(
                        {
                            "method": "skillopt",
                            "scenario": scenario,
                            "budget": budget,
                            "trainBatch": cfg["trainBatch"],
                            "selection": cfg["selection"],
                            "seedShare": seed_share,
                            "decisionsPerRun": round((accepted + sum(r["rejected"] for r in runs)) / n, 3),
                            "keptPerRun": round(accepted / n, 3),
                            "falseKeepsPerRun": round(false_keeps / n, 3),
                            "harmfulKeepsPerRun": round(sum(r["harmfulKeeps"] for r in runs) / n, 3),
                            "falseKeepShare": round(false_keeps / accepted, 3) if accepted else None,
                            "finalGain": round(sum(r["finalGain"] for r in runs) / n, 3),
                            "shareOfRunsEndingWorse": round(sum(r["finalGain"] < 0 for r in runs) / n, 3),
                            "onlineGain": round(sum(r["onlineGain"] for r in runs) / n, 3),
                            "selectionOptimism": round(sum(r["selectionOptimism"] for r in runs) / n, 3),
                        }
                    )
    out = HERE / "results" / "skillOptGate.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    header = ["scenario", "budget", "trainBatch", "selection", "seedShare", "decisionsPerRun", "keptPerRun", "falseKeepsPerRun", "harmfulKeepsPerRun"]
    header += ["falseKeepShare", "finalGain", "shareOfRunsEndingWorse", "onlineGain", "selectionOptimism"]
    print("\t".join(header))
    for row in rows:
        print("\t".join(str(row[k]) for k in header))


if __name__ == "__main__":
    main()
