"""The proposer: Claude Haiku 5.5 reads a champion train.py and proposes one experiment as find-and-replace edits.

Every arm gets its proposals from here. IMPORTANT (fairness, decided with the user 2026-12-02): a proposal is a function of
(repeat, champion script, how many proposals that champion already had) and of nothing else. The answer is stored on disk, so any
arm that holds the same champion gets the identical edits in the same order. The proposer is shown the earlier proposals for that
script but never a score, so what it proposes cannot depend on which arm is asking.

What is sent to api.anthropic.com per call: instructionsForTheProposer.md, prepare.py and the champion train.py (public fork code
with our local-S settings), and the one-line descriptions of earlier proposals. No results, no file paths, no personal data.

Docs used: Anthropic Python SDK (anthropic 1.11.0), `client.messages.create` with `output_config.format` (JSON schema) and
`output_config.effort`; error classes per https://platform.claude.com/docs/en/api/errors.
Credentials: `anthropic.Anthropic()` reads ANTHROPIC_API_KEY (or an `ant auth login` profile) from the environment of the terminal
that starts the run. The key is never written to a file, a log or this repository.
"""

import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from runTrainingScriptOnMainsPowerOnly import HERE, REPO, SEED_CALL, ScriptStore, write_atomically

MODEL = "claude-haiku-5-5"
EFFORT = "medium"  # the model's default, set explicitly so a changed default cannot change the experiment
MAX_OUTPUT_TOKENS = 16000
MAX_ATTEMPTS_PER_PROPOSAL = 4
# A network or rate-limit problem pauses the loop (announced on screen) instead of ending a night's run; after this long it stops.
SECONDS_BETWEEN_API_RETRIES, MAX_SECONDS_OF_API_RETRIES = 60, 1800
INSTRUCTIONS = (HERE / "instructionsForTheProposer.md").read_text(encoding="utf-8")
PROTECTED_TAIL_MARKER = "# Final eval"
PREPARE_IMPORT_LINE = "from prepare import MAX_SEQ_LEN, TIME_BUDGET, Tokenizer, make_dataloader, evaluate_bpb"
ANSWER_SCHEMA = {
    "type": "object",
    "properties": {
        "description": {"type": "string"},
        "edits": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"find": {"type": "string"}, "replace": {"type": "string"}},
                "required": ["find", "replace"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["description", "edits"],
    "additionalProperties": False,
}


class ProposalRejected(ValueError):
    """The proposed edits break a rule of the experiment; the reason is sent back to the proposer for another attempt."""


def apply_proposed_edits(champion: str, edits: list[dict]) -> str:
    """Champion script + edits -> candidate script. Raises ProposalRejected when an edit does not apply or breaks a rule.

    IMPORTANT: these checks protect what every arm is scored on. The final evaluation block, the import from prepare.py, the
    time budget and the seed lines must be byte-identical in every candidate, so val_bpb always means the same thing.
    """
    if not edits:
        raise ProposalRejected("The list of edits is empty.")
    candidate = champion
    for number, edit in enumerate(edits, start=1):
        if not edit["find"]:
            raise ProposalRejected(f"Edit {number}: 'find' is empty.")
        found = candidate.count(edit["find"])
        if found != 1:
            raise ProposalRejected(f"Edit {number}: 'find' must occur exactly once in train.py, but it occurs {found} times.")
        candidate = candidate.replace(edit["find"], edit["replace"])
    if candidate == champion:
        raise ProposalRejected("The edits leave train.py unchanged.")
    if champion.count(PROTECTED_TAIL_MARKER) != 1 or candidate.count(PROTECTED_TAIL_MARKER) != 1:
        raise ProposalRejected(f"The comment '{PROTECTED_TAIL_MARKER}' must stay in the file exactly once.")
    if candidate.split(PROTECTED_TAIL_MARKER)[1] != champion.split(PROTECTED_TAIL_MARKER)[1]:
        raise ProposalRejected(f"Everything from '{PROTECTED_TAIL_MARKER}' to the end of the file must stay unchanged.")
    if candidate.count(PREPARE_IMPORT_LINE) != 1:
        raise ProposalRejected("The line 'from prepare import ...' must stay unchanged.")
    if re.search(r"^\s*(TIME_BUDGET|MAX_SEQ_LEN|EVAL_TOKENS)\s*[-+*/]?=[^=]", candidate, re.MULTILINE):
        raise ProposalRejected("TIME_BUDGET, MAX_SEQ_LEN and EVAL_TOKENS must not be assigned in train.py.")
    if candidate.count(SEED_CALL) != 2 or len(re.findall(r"seed\w*\(", candidate)) != 2:
        raise ProposalRejected(f"The two '{SEED_CALL}' lines must stay unchanged and no other seeding may be added.")
    try:
        compile(candidate, "train.py", "exec")
    except SyntaxError as error:
        raise ProposalRejected(f"The edited train.py is not valid Python: {error.msg} at line {error.lineno}.") from error
    return candidate


def build_user_message(champion: str, earlier_descriptions: list[str]) -> str:
    earlier = "\n".join(f"{number}. {text}" for number, text in enumerate(earlier_descriptions, start=1)) or "(none yet)"
    prepare = (REPO / "prepare.py").read_text(encoding="utf-8")
    return (
        f"<prepare.py read-only>\n{prepare}\n</prepare.py>\n\n<train.py>\n{champion}\n</train.py>\n\n"
        f"Experiments already proposed for this exact train.py (scores not shown):\n{earlier}\n\nPropose the next experiment."
    )


class ClaudeHaikuProposer:
    """Stored proposals for one repeat. `propose(champion, k)` returns the k-th proposal (0-based) for that champion script."""

    def __init__(self, folder: Path, scripts: ScriptStore) -> None:
        self.folder, self.scripts, self.client = folder, scripts, None

    def path(self, champion: str, k: int) -> Path:
        return self.folder / f"{champion}_{k:03d}.json"

    def propose(self, champion: str, k: int) -> dict:
        for index in range(k + 1):  # earlier proposals for this script must exist: each one is shown to the next call
            if not self.path(champion, index).exists():
                self.ask_and_store(champion, index)
        stored = json.loads(self.path(champion, k).read_text(encoding="utf-8"))
        return {"script": stored["script"], "description": stored["description"]}

    def ask_and_store(self, champion: str, k: int) -> None:
        source = self.scripts.get(champion)
        earlier = [json.loads(self.path(champion, index).read_text(encoding="utf-8")) for index in range(k)]
        earlier_scripts = {proposal["script"] for proposal in earlier}
        messages = [{"role": "user", "content": build_user_message(source, [proposal["description"] for proposal in earlier])}]
        usage, rejections = {"input_tokens": 0, "output_tokens": 0}, []
        for _ in range(MAX_ATTEMPTS_PER_PROPOSAL):
            response = self.call_claude(messages)
            usage["input_tokens"] += response.usage.input_tokens
            usage["output_tokens"] += response.usage.output_tokens
            if response.stop_reason != "end_turn":
                # "refusal" (a safety classifier declined) or "max_tokens" (answer cut off): no usable answer. Ask again.
                rejections.append(f"no answer: the model stopped with '{response.stop_reason}'")
                continue
            text = next(block.text for block in response.content if block.type == "text")
            answer = json.loads(text)  # output_config.format guarantees JSON that matches ANSWER_SCHEMA
            try:
                candidate = apply_proposed_edits(source, answer["edits"])
                if self.scripts.put(candidate) in earlier_scripts:
                    raise ProposalRejected("These edits give exactly the same train.py as an earlier proposal. Propose something different.")
            except ProposalRejected as rejection:
                rejections.append(str(rejection))
                messages += [{"role": "assistant", "content": text}, {"role": "user", "content": f"That proposal was rejected: {rejection} Try again."}]
                continue
            record = {"champion": champion, "k": k, "script": self.scripts.put(candidate), "description": " ".join(answer["description"].split()),
                      "edits": answer["edits"], "model": response.model, "effort": EFFORT, "usage": usage, "rejectedAttempts": rejections,
                      "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}
            write_atomically(self.path(champion, k), json.dumps(record, indent=1) + "\n")
            return
        raise RuntimeError(f"Claude gave no valid proposal for script {champion} (proposal {k}) in {MAX_ATTEMPTS_PER_PROPOSAL} attempts: {rejections}")

    def call_claude(self, messages: list[dict]):
        """One Messages API call. Rate limits, overload and network failures wait and retry, announced; anything else raises."""
        import anthropic  # imported here so the offline tests need neither the package nor credentials

        if self.client is None:
            self.client = anthropic.Anthropic(max_retries=5)
        waited = 0
        while True:
            try:
                response = self.client.messages.create(
                    model=MODEL, max_tokens=MAX_OUTPUT_TOKENS, system=INSTRUCTIONS, messages=messages,
                    output_config={"effort": EFFORT, "format": {"type": "json_schema", "schema": ANSWER_SCHEMA}},
                )
            except (anthropic.RateLimitError, anthropic.APIConnectionError, anthropic.InternalServerError) as error:
                if waited >= MAX_SECONDS_OF_API_RETRIES:
                    raise RuntimeError(f"The Claude API stayed unreachable for {waited // 60} minutes: {type(error).__name__}") from error
                print(f"PAUSED: Claude API not available ({type(error).__name__}). Trying again in {SECONDS_BETWEEN_API_RETRIES} s ...", flush=True)
                time.sleep(SECONDS_BETWEEN_API_RETRIES)
                waited += SECONDS_BETWEEN_API_RETRIES
                continue
            if response.stop_reason not in ("end_turn", "refusal", "max_tokens"):
                raise RuntimeError(f"Claude stopped with '{response.stop_reason}', which this loop does not expect; no proposal was stored.")
            return response
