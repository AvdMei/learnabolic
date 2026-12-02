---
name: learnabolic
description: Makes any agent skill learn and improve from feedback. Use whenever the user wants a skill, prompt or agent behaviour to get better over time from ratings, thumbs up/down, accepted-or-edited outputs, tests passed, latency or any other measurable score; when they say "learn from my feedback", "improve this skill", "track this skill" or "self-improving"; and before using any skill that has a .learnabolic/<skill>/ folder.
license: MIT
compatibility: Requires Node.js >= 20 and an agent that can run shell commands. No API key, no network.
metadata:
  author: Age van der Mei
  version: "0.2.0"
---

# Learnabolic

You propose small edits to a skill and predict what each will do; statistics decide which ones survive. `CLI` below means
`node <this skill's folder>/scripts/cli.mjs`. Run it from the project root. Every output line ends
with the exact next command, so follow the output.

1. **Track a skill:** `CLI init <skill> --from <path/to/its/SKILL.md>`.
2. **Before using a tracked skill** (one with a `.learnabolic/<skill>/` folder), run `CLI pick <skill>`
   and follow the variant file it prints after `USE`, instead of the skill's own body.
3. **After using it, report one score:** `CLI score <skill> <value> [--kr id]`. The value can be:
   - a user rating on the KR's scale in `.learnabolic/<skill>/goals.md` (ask sparingly, at most once per task);
   - implicit: output accepted unchanged = the top of the scale, heavily edited = the bottom;
   - any number you measure yourself (milliseconds, tests passed) with `--kr <id>`.
   When `pick` also prints `ALSO USE <champion file>`, the skill is compared in pairs: do the **same task** once with
   each of the two variants, score both results the same way, and report them together with the command it prints:
   `CLI score <skill> <value of the challenger> --paired <value of the champion>`. If the user rates, show both results
   without saying which is which.
4. **When the output says `PROPOSE <direction>`:** copy the parent variant to the exact path it prints
   and make one **small delta edit** in that direction, aimed at the `north-star` in `goals.md` and
   informed by any `LESSON` lines printed above it. Never rewrite the whole thing, and never edit `goals.md`.
   Directions: `tighten` (clearer, fewer words), `add-example`, `prune` (drop a rule that doesn't
   help), `reorder` (most important first), `explore` (try one new idea), `emphasize-weakest-kr`.
   A reason in brackets, such as `(least understood: error 0.21, n=2)`, says why this direction was chosen.
5. **Predict before you register the edit.** Run the command it prints with two additions:
   - `--predict <kr>:<delta>`: the change you expect in that KR's mean score on the 0 to 1 scale, e.g.
     `--predict quality:+0.1`, or `quality:0` if you expect no difference.
   - `--why "<one line>"`: your hypothesis about this user, e.g. `--why "This user skims, so shorter is better"`.

   Predict honestly. The prediction never affects promotion; it measures how well you understand this user,
   and a `SURPRISE` line later tells you how far off you were.
6. **Ask your own questions.** When you notice something about this user that no direction covers, run
   `CLI hypothesize <skill> "<question>" --direction-name <new-name>`, e.g.
   `CLI hypothesize commit-message "Does this user want the ticket number in the subject?" --direction-name ticket-in-subject`.
   It becomes a direction that later `PROPOSE` lines can ask for, tested like any other.
7. **Relay** any `PROMOTED`, `REJECTED`, `PLATEAU`, `HYPOTHESIS` or `LESSON` line to the user in one sentence.

`CLI status <skill>` shows progress, prediction errors and open hypotheses; `CLI export <skill>` writes the best version to
`learned/<skill>/SKILL.md`. On an `ERROR:` line, apply the fix it names.
