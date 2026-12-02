#!/bin/zsh
# Noise calibration for gating architecture edits: how much does val_bpb of the UNCHANGED starting script vary?
#   6 runs with the same seed (42)      -> noise from the wall-clock budget alone (step count differs per run)
#   6 runs with seeds 1001..1006        -> that noise plus the effect of the random seed
# 12 runs of about 40 s. No agent, no model calls, no downloads. Run it from your own terminal:
#   zsh exp/measureRunNoiseOfStartingScript.sh
# Results: exp/logs/noise/runs.tsv (one line per run) and one log per run.
set -euo pipefail

PYTHON=/Users/avandermei/Applications/venv_prompt/bin/python
HERE="${0:A:h}"
REPO="$HERE/autoresearch_local_s"
LOGS="$HERE/logs/noise"
WORK="$LOGS/work"

# The evaluation file and starting script are frozen: refuse to run if either was changed.
(cd "$HERE" && shasum -a 256 -c autoresearch_local_s/FROZEN.sha256 --quiet) || { echo "ERROR: a frozen file in $REPO changed. Restore it before measuring."; exit 1; }

mkdir -p "$WORK"
cp "$REPO/prepare.py" "$WORK/prepare.py"
[[ -f "$LOGS/runs.tsv" ]] || printf 'group\tseed\trepeat\tval_bpb\tnum_steps\ttraining_seconds\ttotal_seconds\n' > "$LOGS/runs.tsv"

run_once() {  # group seed repeat
  local group=$1 seed=$2 repeat=$3 log="$LOGS/${1}_seed${2}_rep${3}.log"
  # The seed is the only difference from the frozen starting script.
  sed "s/manual_seed(42)/manual_seed($seed)/g" "$REPO/train.py" > "$WORK/train.py"
  [[ $(grep -c "manual_seed($seed)" "$WORK/train.py") -eq 2 ]] || { echo "ERROR: could not set the seed in train.py"; exit 1; }
  if ! (cd "$WORK" && "$PYTHON" train.py > "$log" 2>&1); then
    echo "ERROR: run failed ($group seed $seed repeat $repeat). Last lines of $log:"; tail -n 30 "$log"; exit 1
  fi
  field() { grep -E "^$1:" "$log" | awk '{print $2}'; }
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$group" "$seed" "$repeat" "$(field val_bpb)" "$(field num_steps)" "$(field training_seconds)" "$(field total_seconds)" \
    | tee -a "$LOGS/runs.tsv"
}

for repeat in 1 2 3 4 5 6; do run_once same_seed 42 "$repeat"; done
for seed in 1001 1002 1003 1004 1005 1006; do run_once new_seed "$seed" 1; done
echo "== Done. Tell Claude it finished."
