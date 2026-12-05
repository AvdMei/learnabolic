import type { Metadata } from 'next';
import { ExactTotalBars } from '@/components/ExactTotalBars';
import { Window } from '@/components/Section';
import {
  ARMS,
  BASELINES,
  CONTINUATION_HOURS,
  DOLLARS_SPENT,
  DOLLARS_SPENT_ALL_HOURS,
  EQUAL_DECISIONS,
  RUN_IS_FINISHED,
  SUBMISSION_TOTAL,
  WHAT_WE_LEARNED,
} from '@/lib/keepRulesComparisonOnElfCalculator';

export const metadata: Metadata = {
  title: 'Results · Learnabolic',
  description: 'Karpathy, SkillOpt and Learnabolic keep rules compared on a Kaggle solver, next to a beam search that trains its own guide.',
};

const shown = (value: number | null) => (value === null ? 'pending' : value.toLocaleString('en-US'));

export default function ResultsPage() {
  return (
    <main className="results-page paper">
      <header className="lab-head">
        <p className="kicker">Learnabolic · Results · 3 to 5 December 2026</p>
        <h1 className="display">Three keep rules, one Kaggle solver</h1>
        <p className="results-lead">
          Test bed: the Kaggle competition “Santa 2026 – The Elf Calculator”. A solver writes arithmetic programs; the score is the total number
          of instructions over 1,000 puzzles, lower is better. Claude Sonnet 5.5 proposes code edits to the solver. Three arms run the same loop
          and differ only in the rule that decides which edits to keep. Every candidate is also measured exactly on all 1,000 puzzles, so we
          know which keeps were real.
        </p>
        {!RUN_IS_FINISHED && <p className="banner">The run is in progress. Numbers marked “pending” are not measured yet.</p>}
      </header>

      <Window title="same small search: where each arm ended">
        <ExactTotalBars
          caption="Exact total instructions on all 1,000 puzzles. Lower is better; the lowest bar is red."
          bars={[
            { label: 'Plain beam search', value: BASELINES.plainBeamSearchSmallSearch, note: 'the solver every arm starts from' },
            ...ARMS.map((arm) => ({ label: `${arm.name} keep rule`, value: arm.finalSmallSearch })),
          ]}
        />
      </Window>

      <Window title="larger search: against the beam search that trained its own guide">
        <ExactTotalBars
          caption="The same final solvers at the larger search of the overnight run, with and without the self-trained guide."
          bars={[
            { label: 'Plain beam search', value: BASELINES.plainBeamSearchLargerSearch },
            {
              label: 'Beam search + self-trained guide',
              value: BASELINES.beamSearchWithSelfTrainedGuide,
              note: 'overnight: one learning step, then 73 rejected',
            },
            ...ARMS.flatMap((arm) => [
              { label: `${arm.name}, no guide`, value: arm.finalLargerSearch },
              { label: `${arm.name} + guide`, value: arm.finalLargerSearchWithGuide },
            ]),
          ]}
        />
      </Window>

      <Window title="how each rule decided">
        <div className="results-table-scroll">
          <table className="results-table">
            <thead>
              <tr>
                <th scope="col">Keep rule</th>
                <th scope="col">Edits judged</th>
                <th scope="col">Kept</th>
                <th scope="col">Kept and really better</th>
                <th scope="col">Kept but invalid</th>
                <th scope="col">Samples read</th>
                <th scope="col">After {EQUAL_DECISIONS ?? 'the same number of'} edits</th>
              </tr>
            </thead>
            <tbody>
              {ARMS.map((arm) => (
                <tr key={arm.name}>
                  <th scope="row">
                    {arm.name}
                    <span className="muted results-rule">{arm.rule}</span>
                  </th>
                  <td>{shown(arm.decisions)}</td>
                  <td>{shown(arm.kept)}</td>
                  <td>{shown(arm.keptAndReallyBetter)}</td>
                  <td>{shown(arm.keptButInvalid)}</td>
                  <td>{shown(arm.sampleMeasurements)}</td>
                  <td>{shown(arm.afterEqualDecisionsSmallSearch)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          “Kept and really better” counts keeps that lowered the exact total on all 1,000 puzzles. “Kept but invalid” counts keeps of a solver
          that breaks a rule on at least one puzzle; Kaggle would reject that whole submission.
        </p>
      </Window>

      {CONTINUATION_HOURS.map((hour) => (
        <Window key={hour.title} title={hour.title}>
          <p>{hour.setup}</p>
          <div className="results-table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th scope="col">Keep rule</th>
                  <th scope="col">Start</th>
                  <th scope="col">End</th>
                  <th scope="col">Edits judged</th>
                  <th scope="col">Kept, all really better</th>
                  <th scope="col">Discarded but really better</th>
                  <th scope="col">Samples read</th>
                  <th scope="col">End, larger search + guide</th>
                </tr>
              </thead>
              <tbody>
                {hour.arms.map((arm) => (
                  <tr key={arm.name}>
                    <th scope="row">{arm.name}</th>
                    <td>{shown(arm.startSmallSearch)}</td>
                    <td>{shown(arm.finalSmallSearch)}</td>
                    <td>{shown(arm.decisions)}</td>
                    <td>
                      {arm.keptAndReallyBetter === arm.kept ? shown(arm.kept) : `${shown(arm.kept)} (${shown(arm.keptAndReallyBetter)} really better)`}
                    </td>
                    <td>{shown(arm.discardedButReallyBetter)}</td>
                    <td>{shown(arm.sampleMeasurements)}</td>
                    <td>{shown(arm.finalLargerSearchWithGuide)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">Spent on proposals in this hour: ${hour.dollars.toFixed(2)}.</p>
        </Window>
      ))}

      <Window title="on the leaderboard">
        <ExactTotalBars
          caption="The submission file takes the shortest valid program per puzzle from everything any arm produced."
          bars={[
            { label: 'Kaggle sample submission', value: BASELINES.kaggleSampleSubmission },
            { label: 'Our submission before this run', value: BASELINES.submissionBeforeThisRun, note: 'confirmed by Kaggle' },
            { label: 'Our submission now', value: SUBMISSION_TOTAL },
            { label: 'Leader on 1 December', value: BASELINES.leaderOnFirstOfDecember },
          ]}
        />
        <p className="muted">
          Spent on proposals: {DOLLARS_SPENT === null ? 'pending' : `about $${DOLLARS_SPENT.toFixed(2)}`} in the first hour, about $
          {DOLLARS_SPENT_ALL_HOURS.toFixed(2)} for all hours together.
        </p>
      </Window>

      <Window title="what we learned">
        {WHAT_WE_LEARNED.length === 0 ? (
          <p>Written when the run ends.</p>
        ) : (
          <ol className="results-lessons">
            {WHAT_WE_LEARNED.map((lesson) => (
              <li key={lesson.title}>
                <strong>{lesson.title}</strong> {lesson.text}
              </li>
            ))}
          </ol>
        )}
      </Window>

      <p className="muted results-method">
        Method in short. Each arm gets the same stream of proposals for the same solver file, and the proposer never sees a score. A rule sees
        only samples of 20 puzzles; the exact totals shown here are measured separately. The keep rules are the published ones: Karpathy’s
        autoresearch loop, the gate of microsoft/SkillOpt, and Learnabolic’s paired sequential test. One run per arm, so differences between
        arms can be luck; the count of real against false keeps is the more reliable signal.
      </p>
    </main>
  );
}
