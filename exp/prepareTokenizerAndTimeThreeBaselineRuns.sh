#!/bin/zsh
# Step 0 of the local pilot: train the tokenizer once, then run the unmodified starting script three times to measure
# how long one training run really takes on this Mac. Run it from your own terminal (the Claude sandbox cannot reach the GPU):
#   zsh exp/prepareTokenizerAndTimeThreeBaselineRuns.sh
# Logs go to exp/logs/timing/. Nothing is downloaded: both data shards must already be in ~/.cache/autoresearch/data/.
set -euo pipefail

PYTHON=/Users/avandermei/Applications/venv_prompt/bin/python
HERE="${0:A:h}"
REPO="$HERE/autoresearch_local_s"
LOGS="$HERE/logs/timing"
DATA="$HOME/.cache/autoresearch/data"

for shard in shard_00000.parquet shard_06542.parquet; do
  [[ -f "$DATA/$shard" ]] || { echo "ERROR: $DATA/$shard is missing. Download it first."; exit 1; }
done
mkdir -p "$LOGS"
cd "$REPO"

echo "== Tokenizer (one time, a minute or two)"
"$PYTHON" prepare.py --num-shards 1 2>&1 | tee "$LOGS/prepare.log"

for i in 1 2 3; do
  echo "== Timing run $i of 3"
  start=$(date +%s)
  if ! "$PYTHON" train.py > "$LOGS/run_$i.log" 2>&1; then
    echo "ERROR: training run $i failed. Last lines of $LOGS/run_$i.log:"; tail -n 30 "$LOGS/run_$i.log"; exit 1
  fi
  echo "wall_seconds: $(( $(date +%s) - start ))" >> "$LOGS/run_$i.log"
  grep -E "^(val_bpb|training_seconds|total_seconds|num_steps|num_params_M|wall_seconds):" "$LOGS/run_$i.log"
done
echo "== Done. Tell Claude it finished."
