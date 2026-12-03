"""Offline tests of the keep rules, the proposal checks and the analysis. No GPU, no model calls, no network.

  /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/testKeepRulesOffline.py

IMPORTANT: no number in here is invented. Wherever a test needs a val_bpb it REPLAYS real runs logged on this Mac on 2026-12-02:
exp/logs/noise/runs.tsv (the unchanged starting script) and exp/logs/trueEffectOnBatterySetAside/runs.tsv (the 30 pre-written
single edits on seeds 2001 and 2002). Those runs were made on battery, which is why they are set aside as results; as inputs for
testing the decision logic they are fine. WARNING: nothing these tests print is a finding about the keep rules.
The logs are not in git (exp/logs/ is ignored); without them the replay tests are skipped and say so.
"""

import csv
import json
import unittest

import decideKeepOrDiscardForEachArm as arms_module
from compareKeepRulesOnHeldOutSeeds import held_out_gain, permutation_p_value
from decideKeepOrDiscardForEachArm import SKILLOPT_GATE, KarpathyArm, LearnabolicArm, LearnabolicFasterArm, SkillOptArm, ask_learnabolic, to_soft
from proposeEditToTrainingScriptWithClaudeHaiku import PROTECTED_TAIL_MARKER, ProposalRejected, apply_proposed_edits
from runTrainingScriptOnMainsPowerOnly import EXP, STARTING_SCRIPT, script_hash, stop_if_machine_speed_changed
from settingsAndSavedStateOfKeepRulesExperiment import REAL, champion_after

NOISE_RUNS = EXP / "logs" / "noise" / "runs.tsv"
EDIT_RUNS = EXP / "logs" / "trueEffectOnBatterySetAside" / "runs.tsv"
EDITS = json.loads((EXP / "gateOnArchitectureEdits" / "candidateEditsToStartingScript.json").read_text(encoding="utf-8"))["edits"]
NEEDS_LOGS = unittest.skipUnless(NOISE_RUNS.exists() and EDIT_RUNS.exists(), "real run logs in exp/logs/ are not on this machine")
NEEDS_SKILLOPT = unittest.skipUnless(SKILLOPT_GATE.exists(), "third_party/SkillOpt is not cloned on this machine")


def read_tsv(path) -> list[dict]:
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle, delimiter="\t"))


def ok(bpb: float) -> dict:
    return {"status": "ok", "val_bpb": f"{bpb:.6f}"}


def drive(arm, run_script, turns: int, reload_every_turn: bool):
    """Let an arm make `turns` runs. With reload_every_turn the arm is rebuilt from its JSON state before every run, as after a restart."""
    for _ in range(turns):
        if reload_every_turn:
            arm = type(arm)(json.loads(json.dumps(arm.state)), arm.propose)
        run = arm.next_run()
        result = run_script(run["script"], run["seed"])
        arm.record(run, result)
        arm.state["runs"].append({**run, **result, "championAfter": arm.state["champion"]})
    return arm


class ProposalChecks(unittest.TestCase):
    def test_every_prewritten_edit_passes_and_changes_the_script(self):
        for edit in EDITS:
            candidate = apply_proposed_edits(STARTING_SCRIPT, [{"find": edit["find"], "replace": edit["replace"]}])
            self.assertNotEqual(candidate, STARTING_SCRIPT, edit["id"])

    def test_edits_that_would_change_what_arms_are_scored_on_are_rejected(self):
        tail_line = "    val_bpb = evaluate_bpb(model, tokenizer, DEVICE_BATCH_SIZE)"
        self.assertIn(tail_line, STARTING_SCRIPT.split(PROTECTED_TAIL_MARKER)[1])
        forbidden = {
            "final evaluation": [{"find": tail_line, "replace": "    val_bpb = 0.0"}],
            "seed": [{"find": "torch.manual_seed(42)", "replace": "torch.manual_seed(7)"}],
            "extra seeding": [{"find": "DEPTH = 4 ", "replace": "DEPTH = 4; torch.manual_seed(42); import random; random.seed(1) #"}],
            "time budget": [{"find": "DEPTH = 4 ", "replace": "TIME_BUDGET = 60\nDEPTH = 4 "}],
            "import from prepare": [{"find": "from prepare import MAX_SEQ_LEN, TIME_BUDGET,", "replace": "from prepare import MAX_SEQ_LEN,"}],
            "no change": [{"find": "DEPTH = 4 ", "replace": "DEPTH = 4 "}],
            "find not unique": [{"find": "import", "replace": "import"}],
            "find missing": [{"find": "THIS TEXT IS NOT IN THE FILE", "replace": ""}],
            "syntax error": [{"find": "DEPTH = 4 ", "replace": "DEPTH = = 4 "}],
            "empty list": [],
        }
        for label, edits in forbidden.items():
            with self.assertRaises(ProposalRejected, msg=label):
                apply_proposed_edits(STARTING_SCRIPT, edits)


class LearnabolicGate(unittest.TestCase):
    def score(self, pairs: int, challenger_bpb: float, champion_bpb: float, **options: float) -> list[str]:
        entry, decisions = {"a": 1, "b": 1, "llr": 0, "n": 0}, []
        for _ in range(pairs):
            answer = ask_learnabolic({"op": "score", **entry, **options, "challengerBpb": challenger_bpb, "championBpb": champion_bpb})
            entry = {key: answer[key] for key in entry}
            decisions.append(answer["decision"])
        return decisions

    def test_lower_val_bpb_wins_and_thirteen_straight_wins_promote(self):
        self.assertEqual(self.score(13, 1.80, 1.82), ["continue"] * 12 + ["promote"])

    def test_ten_straight_losses_reject(self):
        self.assertEqual(self.score(10, 1.82, 1.80), ["continue"] * 9 + ["reject"])

    def test_faster_setting_promotes_after_six_straight_wins_and_rejects_after_four_losses(self):
        p1 = LearnabolicFasterArm.sprt_p1
        self.assertEqual(self.score(6, 1.80, 1.82, p1=p1), ["continue"] * 5 + ["promote"])
        self.assertEqual(self.score(4, 1.82, 1.80, p1=p1), ["continue"] * 3 + ["reject"])

    def test_pick_is_reproducible_from_its_seed(self):
        request = {"op": "pick", "seed": 3, "challengers": [{"id": "x", "a": 1, "b": 1}, {"id": "y", "a": 4, "b": 2}, {"id": "z", "a": 1, "b": 3}]}
        self.assertEqual(ask_learnabolic(request), ask_learnabolic(request))
        self.assertNotEqual(ask_learnabolic(request)["nextSeed"], 3)


@NEEDS_LOGS
class KarpathyRuleOnRealRepeatsOfTheUnchangedScript(unittest.TestCase):
    """Six real runs of the SAME script with seed 42. Every 'candidate' here is a do-nothing edit, so every keep is a false keep."""

    def keeps(self, bpbs: list[float]) -> int:
        queue = [ok(bpb) for bpb in bpbs]
        arm = KarpathyArm(KarpathyArm.new_state("start", 1), lambda champion, k: {"script": f"{champion}+nothing{k}", "description": "no change"})
        arm = drive(arm, lambda script, seed: queue.pop(0), len(bpbs), reload_every_turn=True)
        return sum(decision["kept"] for decision in arm.state["decisions"])

    def test_keeps_depend_only_on_the_order_of_the_noise(self):
        bpbs = [float(row["val_bpb"]) for row in read_tsv(NOISE_RUNS) if row["group"] == "same_seed"]
        self.assertEqual(len(bpbs), 6)
        self.assertEqual(self.keeps(bpbs), 0)  # as logged the Mac slowed down run by run, so each repeat was a little worse
        self.assertEqual(self.keeps(bpbs[::-1]), 5)  # the same six numbers in reverse: every do-nothing edit is kept

    def test_a_failed_candidate_is_discarded(self):
        arm = KarpathyArm(KarpathyArm.new_state("start", 1), lambda champion, k: {"script": f"edit{k}", "description": ""})
        bpb = float(read_tsv(NOISE_RUNS)[0]["val_bpb"])
        results = [ok(bpb), {"status": "crashed", "val_bpb": ""}]
        arm = drive(arm, lambda script, seed: results.pop(0), 2, reload_every_turn=False)
        self.assertEqual([decision["kept"] for decision in arm.state["decisions"]], [False])
        self.assertEqual(arm.state["champion"], "start")


@NEEDS_LOGS
class ArmsReplayedOnRealRunsOfThePrewrittenEdits(unittest.TestCase):
    """Each arm is offered the 30 pre-written edits in list order and gets the real logged val_bpb of (edit, seed)."""

    @classmethod
    def setUpClass(cls):
        cls.bpb = {(row["variant"], int(row["seed"])): float(row["val_bpb"]) for row in read_tsv(EDIT_RUNS)}
        cls.edit_ids = [edit["id"] for edit in EDITS]
        cls.saved = (arms_module.KARPATHY_SEED, arms_module.SKILLOPT_SELECTION_SEEDS)
        arms_module.KARPATHY_SEED, arms_module.SKILLOPT_SELECTION_SEEDS = 2001, (2001, 2002)  # the seeds the real runs were made with

    @classmethod
    def tearDownClass(cls):
        arms_module.KARPATHY_SEED, arms_module.SKILLOPT_SELECTION_SEEDS = cls.saved

    def propose(self, champion: str, k: int) -> dict:
        if champion != "baseline":
            raise LookupError("There are no real runs of two stacked edits; the replay ends at the first keep.")
        return {"script": self.edit_ids[k], "description": EDITS[k]["expect"]}

    def run_script(self, script: str, seed: int) -> dict:
        return ok(self.bpb[(script, seed)])

    def run_script_for_pairs(self, script: str, seed: int) -> dict:
        return ok(self.bpb[(script, 2001 + seed % 2)])  # a pair uses ONE real seed for both of its runs

    def first_better(self, seeds: tuple[int, ...]) -> int:
        mean = lambda variant: sum(self.bpb[(variant, seed)] for seed in seeds) / len(seeds)  # noqa: E731
        return next(index for index, edit_id in enumerate(self.edit_ids) if mean(edit_id) < mean("baseline"))

    def test_karpathy_keeps_the_first_edit_with_a_lower_val_bpb_on_its_seed(self):
        expected = self.first_better((2001,))
        for reload_every_turn in (False, True):
            arm = drive(KarpathyArm(KarpathyArm.new_state("baseline", 1), self.propose), self.run_script, expected + 2, reload_every_turn)
            self.assertEqual([decision["kept"] for decision in arm.state["decisions"]], [False] * expected + [True])
            self.assertEqual(champion_after(arm.state, expected + 2), self.edit_ids[expected])
            self.assertEqual(champion_after(arm.state, expected + 1), "baseline")

    @NEEDS_SKILLOPT
    def test_skillopt_keeps_the_first_edit_with_a_better_mean_on_its_selection_seeds(self):
        expected = self.first_better((2001, 2002))
        states = []
        for reload_every_turn in (False, True):
            arm = drive(SkillOptArm(SkillOptArm.new_state("baseline", 1), self.propose), self.run_script, 2 + 2 * (expected + 1), reload_every_turn)
            self.assertEqual([decision["kept"] for decision in arm.state["decisions"]], [False] * expected + [True])
            self.assertEqual(arm.state["champion"], self.edit_ids[expected])
            self.assertEqual(arm.state["decisions"][-1]["action"], "accept_new_best")
            states.append(arm.state)
        self.assertEqual(states[0], states[1])  # stopping and restarting after every run changes nothing

    def test_learnabolic_decides_from_paired_wins_and_survives_restarts(self):
        # (arm, fewest pairs its SPRT needs for any decision): shipped 60% vs 50% -> 10 losses; faster 75% vs 50% -> 4 losses
        for arm_class, fewest_pairs in ((LearnabolicArm, 10), (LearnabolicFasterArm, 4)):
            states = []
            for reload_every_turn in (False, True):
                arm = arm_class(arm_class.new_state("baseline", 1), self.propose)
                while not arm.state["decisions"]:
                    arm = drive(arm, self.run_script_for_pairs, 2, reload_every_turn)
                decision = arm.state["decisions"][0]
                self.assertEqual(arm.state["arm"], arm_class.name)
                self.assertGreaterEqual(decision["pairs"], fewest_pairs)
                if arm_class is LearnabolicArm:
                    wins = [self.bpb[(decision["candidate"], seed)] < self.bpb[("baseline", seed)] for seed in (2001, 2002)]
                    self.assertEqual(decision["kept"], all(wins))  # replayed pairs repeat, so only an edit that wins on both real seeds is promoted
                self.assertEqual(len(arm.state["runs"]), 2 * arm.state["pairs"])
                self.assertTrue(all(run["seed"] > arm_class.first_pair_seed for run in arm.state["runs"]))
                states.append(arm.state)
            self.assertEqual(states[0], states[1])


@NEEDS_LOGS
@NEEDS_SKILLOPT
class SkillOptGateOnRealNoise(unittest.TestCase):
    def test_soft_score_keeps_the_order_of_val_bpb_and_a_tie_is_rejected(self):
        bpbs = [float(row["val_bpb"]) for row in read_tsv(NOISE_RUNS) if row["group"] == "new_seed"]
        self.assertEqual(sorted(bpbs, reverse=True), sorted(bpbs, key=to_soft))
        self.assertEqual(to_soft(None), 0.0)
        arm = SkillOptArm(SkillOptArm.new_state("start", 1), lambda champion, k: {"script": f"same{k}", "description": "no change"})
        queue = [ok(bpb) for bpb in bpbs[:4] * 2]  # the candidate repeats the champion's four real scores exactly
        arm = drive(arm, lambda script, seed: queue.pop(0), 8, reload_every_turn=True)
        self.assertEqual([decision["action"] for decision in arm.state["decisions"]], ["reject"])


class MachineSpeedCheckAndAnalysis(unittest.TestCase):
    def test_step_counts_measured_on_battery_and_mains_stop_the_run(self):
        # 146 steps on mains and 110 on battery are the measured values in exp/README.md.
        with self.assertRaises(RuntimeError):
            stop_if_machine_speed_changed("start", 110, {}, "start")
        with self.assertRaises(RuntimeError):
            stop_if_machine_speed_changed("edit", 110, {"edit": [146]}, "start")
        stop_if_machine_speed_changed("edit", 141, {"edit": [146]}, "start")

    def test_analysis_stops_when_held_out_runs_are_missing(self):
        with self.assertRaises(RuntimeError):
            held_out_gain(REAL, "champion", {}, script_hash(STARTING_SCRIPT))
        with self.assertRaises(ValueError):
            champion_after({"repeat": 1, "arm": "karpathy", "runs": []}, 100)

    @NEEDS_LOGS
    def test_permutation_test_on_real_values(self):
        rows = read_tsv(NOISE_RUNS)
        same_seed = [float(row["val_bpb"]) for row in rows if row["group"] == "same_seed"][:4]
        self.assertEqual(permutation_p_value(same_seed, same_seed), 1.0)
        lower, higher = sorted(same_seed), [value + 1 for value in sorted(same_seed)]  # shifted far apart: the most extreme split of 70
        self.assertAlmostEqual(permutation_p_value(lower, higher), 2 / 70)


if __name__ == "__main__":
    unittest.main(verbosity=2)
