north-star: Do the task the way this user actually wants it.
directions: tighten, add-example, prune, reorder, explore, emphasize-weakest-kr
curiosity: 0.5
- quality (w=1): 0..10 higher target 8

# This file is yours. Learnabolic reads it but never writes it after `init`.
# curiosity: how much a direction is rewarded for making the agent's predictions about you better (0 = off).
# compare: add the line "compare: paired" when the same task can be done twice. Each edit is then scored next to the
#   current best version on the same task, which needs far fewer uses per decision. Without the line: unpaired.
# KR lines: - <id> (w=<weight>): <min>..<max> higher|lower [target <t>]   or   auto higher|lower
# The first KR is the default for `score`; score others with --kr <id>. Examples:
# - thumbs (w=1): 0..1 higher
# - speed (w=0.3): 0..2000 lower target 500
# - tests (w=0.5): auto higher
