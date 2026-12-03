# exp: Learnabolic vs SkillOpt on autoresearch

Design and findings: [notes/exploration.md](../notes/exploration.md), [notes/gateSimulation.md](../notes/gateSimulation.md).

## Provenance

| What | Source | Commit |
|---|---|---|
| `autoresearch_local_s/` | miolini/autoresearch-macos (the Mac fork named in Karpathy's README) | `537c6e6d0ecf7d28f9d70ce20bb05d8c7ed9cfce` |
| Upstream it tracks | karpathy/autoresearch | `228791fb499afffb54b46200aca536f79142f117` |
| SkillOpt gate used in `simulation/` | microsoft/SkillOpt | `8e17c253209a834be2adf89119bea7ec571f36fe` |

Hardware for the local pilot: Apple M2 Max, 96 GB, macOS 26.1, PyTorch 2.6.0 on MPS, Python 3.12 from `venv_prompt`.
Data: `shard_00000.parquet` (train) and `shard_06542.parquet` (pinned validation) of `karpathy/climbmix-400b-shuffle`, in `~/.cache/autoresearch/data/`.

## Changes to the fork ("local-S" config)

Made once, before any run, identical for every arm. `evaluate_bpb` is byte-identical to the fork.

| File | Setting | Fork | local-S |
|---|---|---|---|
| `prepare.py` | `TIME_BUDGET` | 300 | 30 |
| `prepare.py` | `MAX_SEQ_LEN` | 2048 | 256 |
| `prepare.py` | `EVAL_TOKENS` | 40 * 524288 | 524288 |
| `train.py` (starting script) | `TOTAL_BATCH_SIZE` | 2**16 | 2**14 |
| `train.py` (starting script) | `DEVICE_BATCH_SIZE` | 16 | 32 |

WARNING: local-S numbers are not comparable to H100 numbers. Arms are only compared with each other.
The config is provisional until the timing runs below confirm about 45 s per run; after that `prepare.py` is frozen and hashed.

## Steps

1. Tokenizer and timing (run in your own terminal; the Claude sandbox cannot reach the GPU):
   `zsh exp/prepareTokenizerAndTimeThreeBaselineRuns.sh` — logs in `exp/logs/timing/`.
2. Run noise of the unchanged starting script: `zsh exp/measureRunNoiseOfStartingScript.sh` — `exp/logs/noise/runs.tsv`.
   Measured 2026-12-02: same seed sd 0.0035 val_bpb (step count), six new seeds sd 0.014. Steps fell from 114 to 109 as the Mac warmed up.
3. Gate on architecture edits (`gateOnArchitectureEdits/`): three gates judge the same fixed list of 30 single-line edits,
   [candidateEditsToStartingScript.json](gateOnArchitectureEdits/candidateEditsToStartingScript.json) (2 are comment-only controls).
   True effect of each edit, 10 fresh seeds (2001..2010, reserved for this), about 3.5 hours:
   `caffeinate -i /Users/avandermei/Applications/venv_prompt/bin/python exp/gateOnArchitectureEdits/measureTrueEffectOfEachCandidateEdit.py`
   — `exp/logs/trueEffect/runs.tsv`. Stop and restart freely; finished runs are skipped.
   WARNING: mains power only. On battery the Mac does about 110 steps per run, on mains about 146, which shifts val_bpb by about 0.06.
   Two rounds made partly on battery (2026-12-02) are set aside in `exp/logs/trueEffectOnBatterySetAside/` and not used.
   The script stops when a variant's step count differs by more than 10% from its earlier rounds.
   TODO: the noise figures in step 2 were measured at about 110 steps (battery speed); recompute them from the baseline and control rows of this run.
4. Offline gate simulation: `node exp/simulation/simulateLearnabolicGate.mjs` and
   `/Users/avandermei/Applications/venv_prompt/bin/python -I exp/simulation/simulateSkillOptGate.py`.
5. Gating under noise, plus learning what to propose (2026-12-02). This replaced step 3 as the main experiment: the 30 text edits
   were few, hand-written and too expensive per decision to show a learning curve. Keep rules, among them Learnabolic's gate, climb
   a measured table of solver settings for the Kaggle competition "Santa 2026 – The Elf Calculator".
   IMPORTANT: that code, its data and its results are kept OUTSIDE this repository on purpose, in the sibling folder
   `../kaggle_santa_2026_elf_calculator/` (experiment in `learnabolicGateExperiment/`, write-up in its `README.md`). The Kaggle project is the
   test for Learnabolic; never commit any of it here. It imports `skills/learnabolic/scripts/core.mjs` and `cli.mjs` from this repository.
   Outcome in short: Learnabolic's gate kept 0.1 to 0.5% false improvements against 21 to 32% for keep-if-lower, but was slower;
   scoring champion and challenger on the same task was far faster, which led to `compare: paired` in the skill.
6. Three keep rules on Karpathy's own loop (`keepRulesOnAutoresearchLoop/`, built 2026-12-02). This is the comparison on "the original test":
   a proposer edits `train.py`, the script trains for 30 s, and a keep rule decides. Three arms run that loop from the same starting script and
   differ only in the keep rule. Different from step 3, where all gates judged one fixed list of 30 edits.

   | Arm | Keep rule | Seeds it sees |
   |---|---|---|
   | `karpathy` | one run, kept when `val_bpb` is lower than the champion's one stored run | 42, always (as in his `train.py`) |
   | `skillopt` | real `evaluate_gate` (commit `8e17c25`), metric `soft`; mean of 4 runs must beat the champion's cached mean | 3001..3004, fixed |
   | `learnabolic` | real `core.mjs` SPRT (60% vs 50%, alpha = beta = 0.1, cap 200) in `compare: paired` mode, up to 3 challengers, Thompson sampling | fresh seed per pair, `100000 + 10000 * repeat + pair` |
   | `learnabolicFaster` | the same gate with the SPRT asking 75% vs 50% (6 wins in a row promote, 4 losses reject). EXPLORATORY | fresh seed per pair, `200000 + 10000 * repeat + pair` |

   The fourth arm was added on 2026-12-03, after the one-hour test and before any real run. In that test (one repeat, 25 runs per arm, not a
   result) the shipped Learnabolic setting could not promote an edit that won 6 pairs out of 6: it needs 13 wins in a row, 26 runs per
   promotion, against 1 run for Karpathy and 4 for SkillOpt. The planned comparison stays the first three arms; the fourth shows whether
   the gate's idea works with a faster setting, and its setting was chosen after looking at data. `core.mjs` accepts it, `cli.mjs` does not.

   Decisions taken with the user before any run:
   - Proposer: Claude Haiku 5.5 (`claude-haiku-5-5`, effort medium) through the Anthropic API, one call per proposal, about $4 in total.
     Sent per call: [instructionsForTheProposer.md](keepRulesOnAutoresearchLoop/instructionsForTheProposer.md), `prepare.py`, the champion
     `train.py` and one-line descriptions of earlier proposals. Never a score.
   - Same champion, same edits: a proposal depends only on (repeat, champion script, number of earlier proposals for it) and is stored, so
     arms that hold the same champion judge the identical edits in the same order. The proposer cannot learn from scores (unlike Karpathy's agent).
   - Scale local-S. Budget: equal number of training runs per arm, a crash counts as a run. 4 repeats, all 12 arm-and-repeat combinations
     interleaved one run at a time in an order reshuffled every round.
   - Two checkpoints fixed in advance, 100 and 300 runs per arm; both are reported whatever they show. Repeats are not extended afterwards.
   - Final scoring: each champion and the starting script on held-out seeds 9001..9008, which no rule and no earlier measurement saw.
   - Learnabolic runs in its paired mode (experimental in the skill), because the other two rules also compare on the same seeds.

   Guards identical for every arm: the final evaluation block, the import from `prepare.py`, the time budget and the seed lines must be
   byte-identical in every candidate (a proposal that touches them is rejected before it runs); a run over 75 s counts as failed; no run starts
   on battery; a run during which the Mac slept or went to battery is discarded and redone; a script whose step count differs by more than 10%
   from its own earlier runs, or the starting script below 130 steps, stops everything.

   Run (own terminal, MAINS POWER, `ANTHROPIC_API_KEY` set in that terminal only). First the 15-minute plumbing check, then the real run:
   `caffeinate -i /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/runThreeKeepRulesOnAutoresearchLoop.py --smoke`
   `caffeinate -i /Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/runThreeKeepRulesOnAutoresearchLoop.py`
   With `--one-hour-test` instead of `--smoke`: one repeat, 25 runs per arm, 2 held-out seeds, about one hour, logs in
   `exp/logs/keepRulesOneHourTest/`. Not a result: in 25 runs the Learnabolic rule cannot promote (it needs 13 wins in a row).
   About 37.6 s per run: checkpoint 100 after about 19 hours (1,600 runs, proposer calls, up to 1.4 h held-out scoring), checkpoint 300 after about 53.
   Unplugging or closing the lid pauses it; the same command continues after any stop. Everything is in `exp/logs/keepRules/` (not in git):
   `state/` (one JSON per arm and repeat with every run and decision), `proposals/`, `scripts/`, `runLogs/`, `heldOut.tsv`, `sessions.jsonl`
   (commit, hardware, software and settings of every start).
   Result: `/Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/compareKeepRulesOnHeldOutSeeds.py --checkpoint 100`
   Offline tests (no GPU, replaying real logged runs only): `/Users/avandermei/Applications/venv_prompt/bin/python exp/keepRulesOnAutoresearchLoop/testKeepRulesOffline.py`

   Known limits. TODO: whether each single kept edit is real is not measured, only each final champion; that needs held-out runs of every
   intermediate champion (up to about 10 hours). The CLI's one champion-only use before the first proposal is left out (it has no effect on the
   paired gate). Results hold for a small, noisy version of Karpathy's loop on a Mac, not for his 300 s H100 setting.
