# Phase 1 exploration: Learnabolic vs SkillOpt on autoresearch

Date: 2026-12-02. Status: reading only. No training run, no agent session and no paid call has been made.

## 0. What was read

| Repo | Commit | Where |
|---|---|---|
| karpathy/autoresearch | `228791fb499afffb54b46200aca536f79142f117` (2026-03-25) | `third_party/autoresearch` |
| microsoft/SkillOpt (v0.2.0+) | `8e17c253209a834be2adf89119bea7ec571f36fe` (2026-12-02) | `third_party/SkillOpt` |
| miolini/autoresearch-macos (fork named in Karpathy's README) | `537c6e6d0ecf7d28f9d70ce20bb05d8c7ed9cfce` (2026-03-17) | `third_party/autoresearch-macos` |
| AvdMei/learnabolic (skill v0.1.0) | `0bfd710`, equal to `origin/main` | this repo, `skills/learnabolic/` |

Limits of this exploration, stated plainly:

- The SkillOpt description below comes from the repo's code and docs at that commit. I did not read the arXiv paper itself.
- Learnabolic was not cloned a second time: this working folder is the repo, at the same commit as GitHub.
- Every runtime figure for the Mac is an estimate. It must be measured with 2 to 3 timing runs at the start of Phase 2.
- `third_party/` is gitignored. The sandbox blocks writes to a nested `.git/config`, so the clones keep their git data in `third_party/.gitdirs/`.

## 1. autoresearch

**How a session runs.** An agent (Claude Code, Codex, ...) is pointed at `program.md`. That file tells it to create a branch, read `README.md`,
`prepare.py` and `train.py`, run `train.py` once unchanged as the baseline, and then loop forever: edit `train.py`, commit, run
`uv run train.py > run.log`, grep `val_bpb`, append a row to `results.tsv`, keep the commit when `val_bpb` is lower and `git reset` otherwise.
There is no session concept in the repo: the loop only ends when a human stops it. A "session" is something our runner has to define.

**Time budget.** `TIME_BUDGET = 300` in `prepare.py:31`, imported by `train.py`. The training loop stops when accumulated training wall-clock time
reaches it (`train.py:603`); the learning-rate schedule is also a function of `training_time / TIME_BUDGET`. Startup, compilation and the final
evaluation come on top (about 25 s on an H100 according to `program.md`).

**Metric.** `val_bpb` (validation bits per byte, lower is better), computed by `evaluate_bpb` in `prepare.py:343-365` on a pinned validation shard
(`shard_06542`) over `EVAL_TOKENS = 40 * 524288` tokens at `MAX_SEQ_LEN = 2048`. `train.py` prints it in a fixed summary block.

**Seed.** Hard-coded in the file the agent edits: `torch.manual_seed(42)` at `train.py:458-459`.

**Where a skill can be injected.** `program.md` is the only instruction surface (the README calls it "a super lightweight skill"). Cleanest
injection: leave `program.md` as it is, except for (a) replacing "LOOP FOREVER / NEVER STOP" with "run exactly K experiments, then stop" and
(b) one added line, "Before choosing each experiment, read and follow `SKILL.md`". The no-skill arm gets (a) only. `SKILL.md` is then the single
object both optimizers edit.

**Sources of noise found in the code.**

1. The budget is wall-clock, so the number of optimizer steps differs between two runs of the same script with the same seed (machine load,
   thermal state). Runs are not reproducible even with a fixed seed.
2. The agent keeps a change after one run that looks better. Inside a session that is already a single-comparison gate, so the best `val_bpb`
   the agent reports is biased downward (too optimistic).
3. The agent itself is not seedable. Two sessions with the same skill and seed will try different changes.

**Hardware.** Upstream needs an NVIDIA GPU: FlashAttention-3 through `kernels`, `torch.compile`, bf16 autocast, `device="cuda"` hard-coded in
`prepare.py:299` and `:352`, and `torch==2.9.1` (cu128). It does not run on a Mac unmodified.

## 2. SkillOpt

**Loop** (`skillopt/engine/trainer.py`, `docs/guide/training-loop.md`). Per step: rollout of the current skill on a train batch, reflect (the
optimizer model reads the trajectories in minibatches and emits add/delete/replace patches), aggregate, select (at most `learning_rate` edits),
update, and gate. At each epoch boundary from epoch 2 on: slow update and meta-skill memory.

**The gate** (`skillopt/evaluation/gate.py:226`). The candidate is rolled out once on the whole selection split and accepted when
`cand_score > current_score`. Two details matter for our question:

- `current_score` is **cached**. Selection scores are stored per skill hash (`trainer.py:1098`, `:1593`) and the incumbent is never re-measured.
  On a noisy metric the incumbent's stored score is the best of several noisy draws.
- The default gate metric is `hard` (exact-match accuracy in 0..1). `soft` and `mixed` exist; the repo's own `configs/features/soft_gate.yaml`
  recommends `soft` for "small selection split + continuous reward", which is our case.

**Rejected-edit buffer.** A per-epoch step buffer (`trainer.py:1712-1737`) holds failure patterns and the edits of rejected steps; it is passed
to later reflection calls as context.

**What an adapter must provide** (`skillopt/envs/base.py`, `docs/guide/new-benchmark.md`). Four abstract methods on `EnvAdapter`:
`build_train_env`, `build_eval_env`, `rollout`, `get_task_types`, plus a `SplitDataLoader` with train/val/test item lists and a YAML config.
`rollout(env, skill_content, out_dir)` returns one dict per item with at least `id`, `hard` and `soft` (both in 0..1). Scoring lives inside
`rollout`; there is no separate evaluator hook. For reflection to work, each item needs a `predictions/<id>/conversation.json`.

**Harness adapters** (`skillopt/model/codex_harness.py`, `claude_code_backend.py`). For Claude Code and Codex targets, SkillOpt writes the skill
to `.agents/skills/skillopt-target/SKILL.md` in a fresh work folder and tells the agent to read it, then runs `claude -p` or the Agent SDK.
The optimizer role can also run through Claude Code (`claude_chat`). This matches the injection planned in section 1.

**Wrapping one autoresearch session as one task.**

- Item = `{"id": "seed-1003", "seed": 1003, "start_config": "local-S"}`. Train, selection and test splits are disjoint lists of seeds.
- `rollout` calls the shared session runner once per item with `skill_content` and the seed, and maps the session's improvement to `soft`
  (fixed linear map into 0..1) and `hard` (1 when the improvement exceeds a fixed noise threshold). SkillOpt's own target backends are not used,
  so the agent harness is the same code path for every arm.
- `conversation.json` = the session log: per experiment the description, diff summary, `val_bpb`, kept or reverted, and the final score.

**Default cost.** `batch_size 40`, `num_epochs 4`, steps per epoch = `ceil(train_size / batch_size)`. One step costs `batch_size` train rollouts
plus one full selection-split rollout. Added to that: one baseline selection rollout, and `2 x slow_update_samples (20)` rollouts per epoch
boundary. One rollout would be one whole session for us, so the defaults are out of reach by two orders of magnitude.

## 3. Learnabolic

**CLI** (`skills/learnabolic/scripts/cli.mjs`, `core.mjs`). State lives in `.learnabolic/<skill>/`.

| Command | What it does |
|---|---|
| `pick` | Serves the champion when there is no challenger, during warm-up (champion has fewer than 3 samples) or with probability 0.5; otherwise a challenger chosen by Thompson sampling. Prints `PROPOSE <direction>` while fewer than 3 challengers are open; the direction comes from a Boltzmann policy over the Q-table. |
| `score <value> [--kr id]` | Champion: stores the raw value. Challenger: `s` = fraction of the champion's last 20 raw scores it beats, then `a += s`, `b += 1 - s`, one SPRT step, and a decision when a boundary is crossed. |
| `propose vN --direction d` | Registers the variant file as a challenger. |

**SPRT.** H0 win rate 0.5 against H1 0.6, alpha = beta = 0.1, cap 200. A win adds +0.182 to the log-likelihood ratio, a loss adds -0.223, and the
boundaries are at +/-2.197. These values are defaults inside `core.mjs`; the CLI has no flags for them.

**Mapping onto one session.** One loop iteration = `pick` (get the variant file) -> run one session with that variant as `SKILL.md` ->
`score rs <improvement> --kr improvement` -> if `pick` printed `PROPOSE`, an LLM writes the small delta edit and the driver runs `propose`.
`auto higher` works on raw values, so no rescaling is needed.

**Three things in the code that affect this experiment.**

1. **Every `score` call is one SPRT observation, whatever the KR and whatever its weight** (`cli.mjs:164`). KR weights are used only for the
   reported fitness and the Q-state, not for the gate. A runtime "guardrail" KR scored each session therefore supplies half of the gate's evidence.
   A challenger that is no better on improvement (win rate 0.5) but reliably faster (win rate 1.0) averages `s = 0.75` and is promoted after about
   27 observations. With fixed-time sessions, where runtime is pure noise, a challenger with a real 1-sigma improvement needs about 34 challenger
   sessions instead of 26.
2. **Decisions are expensive in sessions** (analytic, assuming Gaussian session noise with standard deviation sigma; challenger observations,
   and the champion takes about as many sessions again):

   | True effect of the edit | Win rate vs champion | Challenger sessions to a decision |
   |---|---|---|
   | none | 0.50 | about 108, then rejected |
   | 0.5 sigma | 0.64 | about 62, promoted |
   | 1 sigma | 0.76 | about 26, promoted |
   | 2 sigma | 0.92 | about 15, promoted |
   | always wins | 1.00 | 13 (minimum to promote) |
   | always loses | 0.00 | 10 (minimum to reject) |

3. **The proposer is "the agent".** The skill assumes the agent that just used the skill writes the edit, so it has the session in its context.
   The CLI only passes it a direction and the weakest KR.

**Curiosity additions** (prediction plus learning-progress reward): not implemented in commit `0bfd710`. Update 2026-12-02: implemented on
branch `feat/curiosity-loop` (prediction per proposal, learning-progress reward, directed plateau exploration, `hypothesize`, `lessons.md`;
`curiosity: 0` in `goals.md` switches it off). The main Learnabolic arm stays pinned at `0bfd710`; the new version is the curiosity ablation arm.
Its signals update once per resolved challenger, so a 120-session arm gives it only 2 to 4 updates.

## 4. Hardware and runtime

- Local machine: Apple M2 Max, 12 cores, 96 GB, macOS 26.1. No NVIDIA GPU, so MPS (Metal) through the macOS fork is the only local route.
- The fork replaces FlashAttention-3 with PyTorch SDPA, disables `torch.compile` and autocast on MPS, and makes the dataloader and evaluator
  device-aware. It leaves `TIME_BUDGET = 300`, `MAX_SEQ_LEN = 2048` and `EVAL_TOKENS` at the H100 values and pins `torch==2.6.0`.
- `venv_prompt` has torch 2.2.0, and **MPS is not available inside my command sandbox** (`mps.is_available()` is False; the sandbox blocks the
  system call torch uses). Training started from my shell would silently fall to CPU. Training has to run from your Terminal panel or with a
  sandbox change you make.
- No data is present (`~/.cache/autoresearch` does not exist).

**Proposed smallest config, "local-S" (unmeasured).** Following the small-compute list in Karpathy's README:

| Setting | Upstream | local-S |
|---|---|---|
| `TIME_BUDGET` | 300 s | 30 s |
| `MAX_SEQ_LEN` | 2048 | 256 |
| `EVAL_TOKENS` | 20,971,520 | 524,288 |
| `DEPTH` / `WINDOW_PATTERN` | 8 / SSSL | 4 / L |
| `DEVICE_BATCH_SIZE` / `TOTAL_BATCH_SIZE` | 128 / 2^19 | 32 / 2^14 |
| Data | climbmix, 10 train shards + val shard | climbmix, 1 train shard + the same val shard |

Estimate: about 45 s of GPU time per training run (30 s training plus startup and evaluation). A session of 1 baseline run, K = 4 experiments
and 1 confirmation run is then about 4.5 GPU-minutes, and about 8 to 10 minutes of wall-clock once agent thinking time is added. A whole session
in 1 to 2 minutes is not realistic with an LLM agent in the loop; a training run in under 1 minute is.

**Assumption stated explicitly:** I read "a session in about 1 to 2 minutes" as "a training run in about 1 minute". If you meant the whole
session, K has to drop to 1 or 2 and the strategy skill has little left to steer.

## 5. Mismatches that could make the comparison unfair

| # | Mismatch | Why it matters | Proposed fix |
|---|---|---|---|
| 1 | Score scale: SkillOpt needs `hard`/`soft` in 0..1; improvement is a signed real number | A nonlinear map would change which candidate wins | Fixed linear map `soft = clip((d + R) / 2R, 0, 1)`, R set once from calibration; gate on `soft`. Linear keeps the ordering of means. `hard = 1` when d exceeds a fixed noise threshold; used only to label trajectories for reflection |
| 2 | SkillOpt's default gate metric is `hard` | With 2 to 4 selection sessions a 0/1 metric almost never moves | Use the repo's documented `soft` gate; record it as a deviation from the paper defaults |
| 3 | Session cost of a decision: Learnabolic needs 10 to 100+ challenger sessions, SkillOpt needs `batch + selection` sessions | At small budgets Learnabolic makes no decision at all | Budget in sessions large enough for both (section 6); report decisions per GPU-hour |
| 4 | Who proposes edits and what they see: SkillOpt's optimizer reads full trajectories of a batch; Learnabolic's proposer gets a direction | Edit quality would differ for reasons unrelated to gating | Same model for both proposers; both receive the same session-log format; Learnabolic's proposer sees the logs of its most recent sessions (as many as SkillOpt's train batch) |
| 5 | Edit size: up to 4 edits per SkillOpt step, one small delta per Learnabolic proposal | Inherent to the methods | Keep both as designed; log edit size in characters per accepted edit |
| 6 | Incumbent re-measurement: Learnabolic keeps sampling its champion, SkillOpt caches the incumbent score | This is the mechanism under test, not a bug | Keep; measure it (replication of accepted edits) |
| 7 | Runtime guardrail KR counts as full gate evidence in Learnabolic (section 3, point 1) | Would let speed alone promote an edit, and slows real promotions | Decision for you (section 7, D2) |
| 8 | What a "use" is: all Learnabolic sessions are both use and evidence; SkillOpt spends sessions on train rollouts and selection | "Per unit compute" can be read two ways | Report both: online (mean improvement over every session the arm consumed) and final (held-out evaluation of the final skill) |
| 9 | Agent-reported improvement is best-of-K on single noisy runs | A skill could learn to mine noise (many tiny tweaks) and look good | Score from a runner-owned confirmation run of the final script on a seed the agent never saw (section 6) |
| 10 | Seed lives in `train.py`, which the agent may edit | Changing the seed is a free "improvement" | Runner sets the seed; a session whose seed lines changed is marked invalid |
| 11 | Evaluator integrity | An agent could touch `prepare.py` | Runner hashes `prepare.py` before and after each session and runs the confirmation in a clean copy with only `train.py` carried over |
| 12 | Different LLM spend: SkillOpt makes many optimizer calls per step | GPU-minutes hide it | GPU-seconds is the budget; tokens per role are logged and reported next to it |
| 13 | SkillOpt's slow update and meta skill fire only from epoch 2 | With one epoch they are silently off | Pilot: state that they are off. Scale-up: at least 3 epochs so they run, with `slow_update_samples` scaled down |
| 14 | Starting skill | Different starting points confound the result | Both optimizers start from the hand-written skill; the fixed-skill arm is then the exact "no optimisation" control |
| 15 | False-keep check on 3 seeds is itself noisy | A real 1-sigma edit is mislabelled a false keep about 11% of the time; a null edit passes 50% of the time | Report the replicated gain of kept edits with a confidence interval, pooled per arm, next to the binary count |
| 16 | SkillOpt's final test evaluation | Would give SkillOpt extra, differently scored sessions | `eval_test: false`; one common held-out evaluation for every arm, outside the arm budgets |

## 6. Proposed experiment design (for review)

**Session.** Fresh copy of the frozen local-S repo -> runner sets the seed -> headless agent, fixed model, fixed tool permissions, edits
`train.py` only -> baseline run plus exactly K = 4 experiments, each training run with a hard timeout -> runner re-runs the final `train.py` on
a confirmation seed.

**Score.** `d = val_bpb(start script, confirmation seed) - val_bpb(final script, confirmation seed)`, in bits per byte, higher is better. The
reference for the start script is measured once (5 repeats) and shared by all arms.

**Arms.** A0 no skill; A1 fixed hand-written skill (I draft it, you review it); A2 Learnabolic starting from A1's skill; A3 SkillOpt starting
from A1's skill.

**Seeds.** Session seeds 1000, 1001, ... in the same order for every arm; SkillOpt selection seeds 2001-2002; replication seeds 3001-3003;
held-out seeds 4001-4003; confirmation seed 7. One repeat in the pilot; 3 to 5 at scale, with a different optimizer seed per repeat.

**Budget.** GPU-seconds = summed wall-clock of every training subprocess the arm caused: baseline, experiments, crashes, confirmation, and for
SkillOpt also selection and slow-update rollouts. The runner refuses to start a session that no longer fits.

| Item | Sessions | GPU-minutes (at 4.5 per session, to be re-derived) |
|---|---|---|
| Timing runs and 10 start-script runs (5 seeds x 2) | - | 10 |
| A0 no skill = the noise calibration | 10 | 45 |
| A1 fixed skill | 10 | 45 |
| A2 Learnabolic | 10 | 45 |
| A3 SkillOpt | 10 | 45 |
| Replication of accepted edits (3 new seeds on parent and child) | up to 10 | 45 |
| **Total** | **50** | **about 235 (3.9 h); wall-clock about 7 to 9 h** |

**SkillOpt scaled down.**

| Setting | Default | Pilot (10 sessions) | Scale-up (about 120 sessions) |
|---|---|---|---|
| `train.batch_size` | 40 | 2 | 4 |
| Selection split | whole val split | 2 seeds | 4 seeds |
| `train.num_epochs` x steps per epoch | 4 x (train size / 40) | 1 x 2 | 3 x 4 |
| `gradient.minibatch_size` | 8 | 2 | 4 |
| `optimizer.learning_rate` / `min_learning_rate` / scheduler | 4 / 2 / cosine | unchanged | unchanged |
| `use_slow_update`, `use_meta_skill` | true | true, but never fire with 1 epoch | true, `slow_update_samples` 20 -> 4 |
| `evaluation.gate_metric` | hard | soft | soft |
| `evaluation.eval_test` | true | false | false |
| Models | gpt-5.5 for both roles | the same Claude model as the session agent | same |

Pilot arithmetic: 2 baseline selection sessions + 2 steps x (2 train + 2 selection) = 10.

**Metrics.** (1) sigma of the session score, split into same-seed, between-seed and between-agent parts; (2) online curve: mean `d` against
GPU-minutes; (3) held-out `d` of each arm's final skill; (4) kept edits: replicated paired gain and false-keep count; (5) decisions per GPU-hour;
(6) GPU-seconds, wall-clock and tokens per role.

**Predictions, written down before any data** (analytic, Gaussian noise; not results):

- SkillOpt on edits with no real effect: the k-th such candidate beats the cached record with probability 1/(k+1), so about 0.8 false keeps in
  2 gate decisions, 1.3 in 4, 1.8 in 8 and 2.4 in 16. Its stored best selection score will overstate the held-out score.
- SkillOpt on a real 1-sigma edit with 2 selection sessions: accepted about 84% of the time at the first gate, less often later, because the
  record it has to beat is inflated.
- Learnabolic: nominal false-promote rate at most about 10% per null challenger, at the price in the table in section 3. A Monte Carlo run of
  the real `core.mjs` gate (added 2026-12-02; null edits, ratings ~ N(7, 1.5), 3 million uses per setting) gives 1.1% to 2.0% per challenger,
  slightly lower with 3 concurrent challengers than with 1, and about 200 uses per rejected null edit. The win-rate score is fractional, so the
  test is more conservative than its nominal alpha.

**What the pilot can and cannot show.** With 10 sessions the Learnabolic arm gets about 4 challenger sessions spread over up to 3 challengers.
The minimum for any decision is 10. **With the README defaults Learnabolic makes zero decisions in the pilot, by construction**, so its final
skill equals the fixed skill and its false-keep count is trivially zero. The pilot will test the plumbing, measure the noise and give SkillOpt
2 gate decisions. It will not compare the two gates. A fair head-to-head needs on the order of 120 sessions per arm per repeat. At the full
300 s budget that is very roughly 60+ GPU-hours per optimising arm per repeat, so on the order of 1,000 H100-hours for 5 optimising arms and
3 repeats unless sessions are shortened. Prices are a Phase 3 question; nothing is provisioned.

## 7. Decisions needed from you

- **D1. How to handle "Learnabolic cannot decide in the pilot".** (a) Accept it: the pilot is plumbing plus noise plus SkillOpt's gate only.
  (b) Add an offline gate simulation: resample the measured calibration scores, add hypothetical effect sizes (0, 0.5, 1, 2 sigma) and run both
  gates' real decision code on them to predict decisions and false keeps per budget. Costs no GPU and no tokens, clearly labelled as simulation.
  (c) Add SPRT flags to the Learnabolic CLI and loosen them for the pilot (for example H1 = 0.75 and alpha = beta = 0.2: promote after 4 straight
  wins, reject after 2 straight losses). That changes the method under test. Recommendation: (a) plus (b).
- **D2. Runtime guardrail KR.** (a) Score it every session as written: speed becomes half the gate's evidence. (b) Keep the line in `goals.md`,
  enforce runtime as a hard cap in the runner and log it, but send only `improvement` through `score`. (c) Change Learnabolic so guardrail KRs
  do not feed the SPRT. Recommendation: (b) for this experiment; (c) is a product decision for a separate change.
- **D3. Score from a confirmation run** (one extra training run per session) instead of the agent's own best `val_bpb`. Recommendation: yes.
- **D4. Python environment.** The experiment needs torch 2.6.0, `rustbpe`, newer `pyarrow`/`numpy`, plus SkillOpt's dependencies. Installing
  them into `venv_prompt` upgrades torch 2.2.0 and numpy 1.26 for your other projects. A dedicated uv-managed environment inside `exp/` avoids
  that and is what the Phase 3 container needs anyway, but it is an exception to your "no new virtualenv" rule. Recommendation: dedicated env.
- **D5. Agent model and billing.** Every session and every optimizer call uses an LLM. About 50 agent sessions plus the optimizer calls in the
  pilot; token counts unknown until the first session is measured. I need the model, the harness (Claude Code headless is assumed; `claude` is not
  on the PATH of my shell) and your explicit approval of that spend before the first session.
- **D6. Data.** Two files from `https://huggingface.co/datasets/karpathy/climbmix-400b-shuffle/resolve/main/`: `shard_00000.parquet` (train)
  and `shard_06542.parquet` (pinned validation), placed in `~/.cache/autoresearch/data/`. Alternative: Karpathy's TinyStories set, which gives
  nicer samples at small scale but changes the data between pilot and H100 run. Recommendation: climbmix.
- **D7. Porting.** Running locally means using the macOS fork and three changed constants in `prepare.py`. `evaluate_bpb` itself stays
  byte-identical to the fork, and the file is frozen and hashed before the first run. Is that within "never edit the evaluation code"?
- **D8. Where training runs.** MPS is unavailable in my sandbox. Either I start runs in your Terminal panel, or you change the sandbox setting.
