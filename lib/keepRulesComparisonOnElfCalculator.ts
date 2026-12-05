// Results of the keep-rule comparison on the Kaggle "Santa 2026 - The Elf Calculator" solver (3 December 2026).
// IMPORTANT: every number is an EXACT total of instructions over all 1,000 scored puzzles, checked by the competition's
// own scorer; lower is better. The code and raw results live outside this repository, in the Kaggle test project.
// WARNING: null means "not measured yet", never zero. The page shows it as "pending".

export type KeepRuleArm = {
  name: string;
  rule: string; // what the rule looks at before it keeps an edit
  decisions: number | null; // proposals it judged
  decisionsOnHighEffortProposals: number | null;
  sampleMeasurements: number | null; // how many 20-puzzle samples it read
  kept: number | null;
  keptAndReallyBetter: number | null; // keeps that lowered the exact total on all 1,000 puzzles
  keptButInvalid: number | null; // keeps of a solver that gives an invalid program on at least one puzzle
  finalSmallSearch: number | null; // its final solver, same small search as the plain beam search
  afterEqualDecisionsSmallSearch: number | null; // its solver after the same number of decisions as the slowest arm
  finalLargerSearch: number | null; // its final solver at the overnight run's larger search, no guide
  finalLargerSearchWithGuide: number | null; // the same, with the self-trained guide
};

export const RUN_IS_FINISHED = true;
export const EQUAL_DECISIONS: number | null = 12; // Learnabolic judged 12 edits, the fewest
// WARNING: approximate. The cost counter restarted with each of the three starts of the run (about 1.4 + 1.1 + 5.07).
export const DOLLARS_SPENT: number | null = 7.5;
// All four starts together: 7.5 (first hour) + 1.68 (failed rerun, 4 Dec) + 3.48 (second hour) + 5.10 (third hour).
export const DOLLARS_SPENT_ALL_HOURS = 17.76;
export const SUBMISSION_TOTAL: number | null = 204_638; // shortest valid program per puzzle over all hours; not yet uploaded to Kaggle

export const BASELINES = {
  kaggleSampleSubmission: 1_490_379,
  plainBeamSearchSmallSearch: 547_087, // the solver every arm starts from
  plainBeamSearchLargerSearch: 462_058,
  beamSearchWithSelfTrainedGuide: 372_239, // overnight run: one learning step, then 73 challengers rejected
  submissionBeforeThisRun: 348_464, // confirmed by Kaggle, position 3,872
  leaderOnFirstOfDecember: 123_123,
};

export const ARMS: KeepRuleArm[] = [
  {
    name: 'Karpathy',
    rule: 'One measurement on a fixed sample of 20 puzzles. Keep when lower than the champion’s stored value.',
    decisions: 76, decisionsOnHighEffortProposals: 21, sampleMeasurements: 77, kept: 17, keptAndReallyBetter: 13, keptButInvalid: 0,
    finalSmallSearch: 237_555, afterEqualDecisionsSmallSearch: 538_404, finalLargerSearch: 219_464, finalLargerSearchWithGuide: 209_453,
  },
  {
    name: 'SkillOpt',
    rule: 'Mean over four fixed samples must beat the champion’s cached mean (SkillOpt’s own gate code).',
    decisions: 50, decisionsOnHighEffortProposals: 18, sampleMeasurements: 205, kept: 18, keptAndReallyBetter: 17, keptButInvalid: 0,
    finalSmallSearch: 264_305, afterEqualDecisionsSmallSearch: 465_460, finalLargerSearch: 240_550, finalLargerSearchWithGuide: 216_736,
  },
  {
    name: 'Learnabolic',
    rule: 'Champion and challenger on the same fresh sample, pair after pair, until its sequential test decides.',
    decisions: 12, decisionsOnHighEffortProposals: 3, sampleMeasurements: 1341, kept: 10, keptAndReallyBetter: 10, keptButInvalid: 0,
    finalSmallSearch: 265_204, afterEqualDecisionsSmallSearch: 265_204, finalLargerSearch: 246_228, finalLargerSearchWithGuide: 223_026,
  },
];

// IMPORTANT: one run per arm. These are observations from a single run, not proven differences between the rules.
export const WHAT_WE_LEARNED: { title: string; text: string }[] = [
  {
    title: 'Every rule more than halved the program length',
    text:
      'From 547,087 instructions the three rules ended at 237,555 (Karpathy), 264,305 (SkillOpt) and 265,204 (Learnabolic). ' +
      'The edits proposed by the model did far more than a larger search (462,058) or the self-trained guide (372,239). ' +
      'The proposer mattered more than the keep rule. The guide still helps on top: with it the three final solvers reach 209,453, 216,736 and 223,026.',
  },
  {
    title: 'The simplest rule ended lowest, because it judged the most edits',
    text:
      'In the same time Karpathy’s rule judged 76 edits with one measurement each, SkillOpt 50 with four, Learnabolic 12 with about 110 each. ' +
      'On this task good edits were large and easy to see, so judging many edits quickly beat judging few edits carefully.',
  },
  {
    title: 'Learnabolic kept no false improvement, and paid for it in speed',
    text:
      'All 10 edits Learnabolic kept were really better on all 1,000 puzzles. SkillOpt kept 1 edit out of 18 that was not better, Karpathy 4 out of 17. ' +
      'No rule kept a solver that produced an invalid program, and the false keeps did not stop Karpathy’s rule from ending lowest.',
  },
  {
    title: 'Per edit judged, Learnabolic was ahead; per hour, it was behind',
    text:
      'After 12 judged edits Learnabolic stood at 265,204, SkillOpt at 465,460 and Karpathy at 538,404. ' +
      'That flatters Learnabolic: it picks which of three open edits to test and used 35 proposals for those 12 decisions. ' +
      'After 35 judged edits, SkillOpt stood at 269,876 and Karpathy at 305,397.',
  },
  {
    title: 'What to change in Learnabolic',
    text:
      'When one challenger is promoted, the two other open challengers are dropped without a verdict; about 20 of its 35 were never judged. ' +
      'An edit that is about as good as the champion can cost up to 200 paired samples. Both are costs of the loop around the test, not of the test itself.',
  },
  {
    title: 'Given more time, Learnabolic caught up',
    text:
      'In a second hour, each rule from its own best solver, only Learnabolic improved: 265,204 to 245,921, four keeps, all real. ' +
      'Karpathy and SkillOpt discarded 55 edits, and none of them was really better: their solvers had stopped yielding to the proposer. ' +
      'Learnabolic’s solver was less refined, so this says as much about the solver as about the rule.',
  },
  {
    title: 'With the same start and the same proposals, the rules ended close together',
    text:
      'In a third hour all three rules started from 245,921. Karpathy ended at 242,077, Learnabolic at 242,410, SkillOpt at 243,624: ' +
      'within 0.6% of each other. No rule kept a false improvement. Each rule discarded 3 to 7 edits that were really better, ' +
      'mostly by a few instructions. Learnabolic read 3,269 samples for 20 decisions, Karpathy 33 for 32.',
  },
  {
    title: 'Limits of this comparison',
    text:
      'One run per rule. The rules did not get the same number of proposals: ' +
      'a fault in our driver held SkillOpt and Learnabolic back in the first 11 minutes. ' +
      'The proposer went from medium to high effort during the run, at a different point for each rule. ' +
      'Whether statistical gating gives a better final result is not settled by this run.',
  },
];

export type ContinuationArm = {
  name: string;
  startSmallSearch: number; // exact total of the solver it started this hour from
  decisions: number;
  sampleMeasurements: number;
  kept: number;
  keptAndReallyBetter: number;
  discardedButReallyBetter: number; // edits it discarded that were in fact better on all 1,000 puzzles (often by a few instructions)
  finalSmallSearch: number;
  finalLargerSearchWithGuide: number | null; // null = not measured yet
};

export type ContinuationHour = { title: string; setup: string; dollars: number; arms: ContinuationArm[] };

// IMPORTANT: each hour is one run. Hour 2 started each rule from its own best solver, so the rules saw DIFFERENT proposals;
// hour 3 started all rules from the same solver, so they saw the same proposals until one of them kept an edit.
export const CONTINUATION_HOURS: ContinuationHour[] = [
  {
    title: 'Hour 2 · 5 December · each rule from its own best solver',
    setup: 'Each rule continued from the solver it ended the first hour with, so each got proposals for its own file.',
    dollars: 3.48,
    arms: [
      { name: 'Karpathy', startSmallSearch: 237_555, decisions: 33, sampleMeasurements: 34, kept: 0, keptAndReallyBetter: 0, discardedButReallyBetter: 0,
        finalSmallSearch: 237_555, finalLargerSearchWithGuide: 209_453 },
      { name: 'SkillOpt', startSmallSearch: 264_305, decisions: 22, sampleMeasurements: 93, kept: 0, keptAndReallyBetter: 0, discardedButReallyBetter: 0,
        finalSmallSearch: 264_305, finalLargerSearchWithGuide: 216_736 },
      { name: 'Learnabolic', startSmallSearch: 265_204, decisions: 7, sampleMeasurements: 1_053, kept: 4, keptAndReallyBetter: 4, discardedButReallyBetter: 1,
        finalSmallSearch: 245_921, finalLargerSearchWithGuide: 215_149 },
    ],
  },
  {
    title: 'Hour 3 · 5 December · all rules from the same solver',
    setup: 'All three rules started from Learnabolic’s solver of hour 2 (245,921), so they judged the same proposals until one of them kept an edit.',
    dollars: 5.1,
    arms: [
      { name: 'Karpathy', startSmallSearch: 245_921, decisions: 32, sampleMeasurements: 33, kept: 5, keptAndReallyBetter: 5, discardedButReallyBetter: 6,
        finalSmallSearch: 242_077, finalLargerSearchWithGuide: 211_645 },
      { name: 'SkillOpt', startSmallSearch: 245_921, decisions: 32, sampleMeasurements: 133, kept: 5, keptAndReallyBetter: 5, discardedButReallyBetter: 7,
        finalSmallSearch: 243_624, finalLargerSearchWithGuide: 213_355 },
      { name: 'Learnabolic', startSmallSearch: 245_921, decisions: 20, sampleMeasurements: 3_269, kept: 4, keptAndReallyBetter: 4, discardedButReallyBetter: 3,
        finalSmallSearch: 242_410, finalLargerSearchWithGuide: 212_048 },
    ],
  },
];
