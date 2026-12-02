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
