// Learnabolic hypotheses and lessons: the agent's own questions about the user, and what the evidence taught.
// Pure functions, no dependencies. cli.mjs owns the files and the state.

/** A prediction error at or below this counts as "the agent understood why the edit worked". */
export const LOW_ERROR = 0.15;

/** Formats a change on the 0..1 scale with an explicit sign, e.g. +0.10. */
export const signed = (x) => `${x < 0 ? '-' : '+'}${Math.abs(x).toFixed(2)}`;

/** True while a hypothesis's direction may still be proposed. */
export const isActive = (hypothesis) => hypothesis.status === 'open' || hypothesis.status === 'supported';

/**
 * A new open question about the user, tested through its own edit direction.
 * @param {string} id e.g. `h1`.
 * @param {string} question e.g. "Does this user prefer examples over rules?".
 * @param {string} direction The direction name that edits testing this question carry.
 * @returns {{id: string, question: string, direction: string, status: 'open', rejections: number, evidence: object[]}}
 */
export function newHypothesis(id, question, direction) {
  return { id, question, direction, status: 'open', rejections: 0, evidence: [] };
}

/**
 * Advances a hypothesis after one of its challengers was promoted or rejected by the SPRT.
 *   open      → supported : a challenger was promoted and its effect was predicted (error ≤ lowError).
 *   open      → refuted   : maxRejections rejections in a row and the predictions are not improving.
 *   supported → retired   : the same, after it had been supported; the direction has nothing left to teach.
 * A refuted or retired hypothesis only collects evidence; its direction is no longer proposed.
 * @param {ReturnType<typeof newHypothesis>} hypothesis
 * @param {{variant: string, promoted: boolean, error: number | null, progress: number}} outcome The challenger's id,
 *   the SPRT decision, its prediction error (null without a usable prediction) and the direction's learning progress.
 * @param {{lowError?: number, maxRejections?: number}} [opts]
 * @returns {ReturnType<typeof newHypothesis>} A new hypothesis object (the input is not mutated).
 */
export function resolveHypothesis(hypothesis, { variant, promoted, error, progress }, { lowError = LOW_ERROR, maxRejections = 3 } = {}) {
  const next = { ...hypothesis, evidence: [...hypothesis.evidence, { variant, decision: promoted ? 'promote' : 'reject', error }] };
  if (!isActive(hypothesis)) return next;
  if (promoted) return { ...next, rejections: 0, status: error !== null && error <= lowError ? 'supported' : hypothesis.status };
  const rejections = hypothesis.rejections + 1;
  const exhausted = rejections >= maxRejections && progress <= 0;
  return { ...next, rejections, status: exhausted ? (hypothesis.status === 'supported' ? 'retired' : 'refuted') : hypothesis.status };
}

/**
 * One line for lessons.md: the agent's own hypothesis for a promoted edit, with the measured evidence.
 * The CLI makes no model calls, so the wording is the agent's `--why`; only the numbers are added here.
 * @param {{why: string, variant: string, direction: string, kr: string, predicted: number, realised: number}} lesson
 * @returns {string} A Markdown list item.
 */
export function lessonLine({ why, variant, direction, kr, predicted, realised }) {
  return `- ${why} (${variant}, ${direction}: ${kr} ${signed(realised)}, predicted ${signed(predicted)})`;
}

/**
 * The most recent lessons in a lessons.md text, newest first. The file belongs to the user: a deleted line is forgotten.
 * @param {string} text The contents of lessons.md.
 * @param {number} [count] How many to return.
 * @returns {string[]} Lesson texts without the list marker.
 */
export function recentLessons(text, count = 3) {
  return text.split('\n').filter((line) => line.startsWith('- ')).slice(-count).reverse().map((line) => line.slice(2));
}
