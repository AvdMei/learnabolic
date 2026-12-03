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

export const RUN_IS_FINISHED = false;
export const EQUAL_DECISIONS: number | null = null;
export const DOLLARS_SPENT: number | null = null;
export const SUBMISSION_TOTAL: number | null = null;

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
    decisions: null, decisionsOnHighEffortProposals: null, sampleMeasurements: null, kept: null, keptAndReallyBetter: null, keptButInvalid: null,
    finalSmallSearch: null, afterEqualDecisionsSmallSearch: null, finalLargerSearch: null, finalLargerSearchWithGuide: null,
  },
  {
    name: 'SkillOpt',
    rule: 'Mean over four fixed samples must beat the champion’s cached mean (SkillOpt’s own gate code).',
    decisions: null, decisionsOnHighEffortProposals: null, sampleMeasurements: null, kept: null, keptAndReallyBetter: null, keptButInvalid: null,
    finalSmallSearch: null, afterEqualDecisionsSmallSearch: null, finalLargerSearch: null, finalLargerSearchWithGuide: null,
  },
  {
    name: 'Learnabolic',
    rule: 'Champion and challenger on the same fresh sample, pair after pair, until its sequential test decides.',
    decisions: null, decisionsOnHighEffortProposals: null, sampleMeasurements: null, kept: null, keptAndReallyBetter: null, keptButInvalid: null,
    finalSmallSearch: null, afterEqualDecisionsSmallSearch: null, finalLargerSearch: null, finalLargerSearchWithGuide: null,
  },
];

// Written when the run ended; empty until then.
export const WHAT_WE_LEARNED: { title: string; text: string }[] = [];
