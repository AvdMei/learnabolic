import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const SOURCE = '---\nname: commit-message\ndescription: Writes commit messages.\n---\n# Commit messages\n\n- Use the imperative mood.\n';

const project = () => mkdtempSync(join(tmpdir(), 'learnabolic-'));
const cli = (cwd, ...args) => execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const state = (cwd, skill) => JSON.parse(readFileSync(join(cwd, '.learnabolic', skill, 'state.json'), 'utf8'));
const inSkill = (cwd, skill, ...path) => join(cwd, '.learnabolic', skill, ...path);

// Registers `id` as a challenger of the champion (a one-line edit) and feeds it `count` scores of `value`.
function challenge(cwd, skill, id, direction, predict, { value = 1, count = 10 } = {}) {
  const parent = readFileSync(inSkill(cwd, skill, 'variants', `${state(cwd, skill).champion}.md`), 'utf8');
  writeFileSync(inSkill(cwd, skill, 'variants', `${id}.md`), `${parent}- edit ${id}\n`);
  cli(cwd, 'propose', skill, id, '--direction', direction, '--predict', predict);
  let out = '';
  for (let i = 0; i < count; i++) out = cli(cwd, 'score', skill, String(value), '--variant', id);
  return out;
}

// A tracked skill whose champion v0 has three scores of 9.
function tracked(skill) {
  const cwd = project();
  writeFileSync(join(cwd, 'SKILL.md'), SOURCE);
  cli(cwd, 'init', skill, '--from', 'SKILL.md', '--seed', '7');
  cli(cwd, 'pick', skill);
  for (let i = 0; i < 3; i++) cli(cwd, 'score', skill, '9');
  return cwd;
}

// PROPOSE <direction> [(reason)]: write <path> as a small edit of <parent> ..., then run: ... propose <skill> <id> --direction <direction> ...
const PROPOSE = new RegExp(
  '^PROPOSE (\\S+)(?: \\(.*\\))?: write (\\S+) as a small edit of (v\\d+).*then run: .* propose commit-message (v\\d+) --direction (\\S+) '
  + '--predict <kr>:<delta> --why "<one-line hypothesis>"$',
  'm',
);

test('a scripted agent learns, promotes, exports and forks the brain', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'SKILL.md'), SOURCE);
  assert.match(cli(cwd, 'init', 'commit-message', '--from', 'SKILL.md', '--seed', '42'), /^INIT .*champion v0, generation 0/);

  // The "agent": follows USE, answers PROPOSE with a small edit, and a scorer that loves one edit.
  let proposals = 0, promoted = null, decision = '';
  for (let i = 0; i < 600 && !promoted; i++) {
    const out = cli(cwd, 'pick', 'commit-message');
    const use = /^USE (\S+)$/m.exec(out)[1];
    const propose = PROPOSE.exec(out);
    if (propose) {
      const parent = readFileSync(join(cwd, '.learnabolic', 'commit-message', 'variants', `${propose[3]}.md`), 'utf8');
      const good = proposals++ === 0; // the agent expects the first edit to help (9 against 5 is +0.375 on the 0..1 scale) and the rest to do nothing
      writeFileSync(join(cwd, propose[2]), `${parent}- ${good ? 'GOOD: keep the subject under 50 chars' : `tweak ${propose[4]}`}\n`);
      const prediction = good ? ['--predict', 'quality:+0.4', '--why', 'Short subjects   read better'] : ['--predict', 'quality:0'];
      const registered = cli(cwd, 'propose', 'commit-message', propose[4], '--direction', propose[5], ...prediction);
      assert.match(registered, /^OK v\d+ \(\S+, predicts quality [+-]0\.\d\d\)/);
    }
    const value = readFileSync(join(cwd, use), 'utf8').includes('GOOD') ? 9 : 5;
    decision = cli(cwd, 'score', 'commit-message', String(value));
    promoted = /^PROMOTED (v\d+) \(fitness \S+ → \S+\)$/m.exec(decision)?.[1];
  }
  assert.ok(promoted, 'expected a PROMOTED line');
  // The curiosity loop: the surprise is measured, and a promotion that was predicted becomes a lesson the next pick repeats.
  const lesson = `Short subjects read better (${promoted}, ${state(cwd, 'commit-message').lineage.at(-1).direction}: quality +0.38, predicted +0.40)`;
  assert.match(decision, new RegExp(`^SURPRISE ${promoted}: predicted quality \\+0\\.40, measured \\+0\\.38 \\(error 0\\.03\\)$`, 'm'));
  assert.ok(decision.includes(`LESSON ${lesson}\n`), decision);
  assert.ok(readFileSync(inSkill(cwd, 'commit-message', 'lessons.md'), 'utf8').endsWith(`- ${lesson}\n`));
  assert.ok(cli(cwd, 'pick', 'commit-message').includes(`LESSON ${lesson}\nPROPOSE `));
  assert.match(readFileSync(join(cwd, '.learnabolic', 'commit-message', 'variants', `${promoted}.md`), 'utf8'), /GOOD/);

  const before = state(cwd, 'commit-message');
  assert.equal(before.generation, 1);
  assert.match(cli(cwd, 'status', 'commit-message'), /gen 1 · champion v\d+[\s\S]*img\.shields\.io\/badge\/learnabolic-gen%201/);
  assert.match(cli(cwd, 'export', 'commit-message'), /^EXPORTED learned\/commit-message\/SKILL\.md/);
  const exported = readFileSync(join(cwd, 'learned', 'commit-message', 'SKILL.md'), 'utf8');
  assert.match(exported, /^---\nname: commit-message\ndescription: Writes commit messages\.\n---\n# Commit messages[\s\S]*GOOD[\s\S]*```learnabolic\n/);

  const fork = project();
  mkdirSync(join(fork, 'vendor'));
  writeFileSync(join(fork, 'vendor', 'SKILL.md'), exported);
  assert.match(cli(fork, 'init', 'commit-message', '--from', 'vendor/SKILL.md'), /bootstrapped from brain/);
  const after = state(fork, 'commit-message');
  assert.deepEqual([after.generation, after.q, after.champion], [before.generation, before.q, before.champion]);
  assert.deepEqual([after.curiosity, after.hypotheses], [before.curiosity, before.hypotheses]);
  assert.ok(Object.values(after.curiosity.directions).some((record) => record.errors.length), 'the brain carries the prediction errors');
  assert.ok(readFileSync(inSkill(fork, 'commit-message', 'lessons.md'), 'utf8').endsWith(`- ${lesson}\n`), 'the brain carries the lessons');
  assert.doesNotMatch(readFileSync(join(fork, '.learnabolic', 'commit-message', 'variants', `${after.champion}.md`), 'utf8'), /```learnabolic/);
});

test('errors are one clear line with a fix', () => {
  const cwd = project();
  writeFileSync(join(cwd, 'SKILL.md'), SOURCE);
  cli(cwd, 'init', 'demo', '--from', 'SKILL.md', '--seed', '1');
  const pick = cli(cwd, 'pick', 'demo');
  const id = /propose demo (v\d+)/.exec(pick)[1];
  writeFileSync(join(cwd, '.learnabolic', 'demo', 'variants', `${id}.md`), SOURCE.split('---\n')[2]);
  const failing = [
    ['propose', 'demo', id, '--direction', 'tighten', '--predict', 'quality:+0.1'], // identical to its parent
    ['propose', 'demo', id, '--direction', 'tighten'], // no prediction
    ['propose', 'demo', id, '--direction', 'tighten', '--predict', 'quality:much'],
    ['propose', 'demo', id, '--direction', 'tighten', '--predict', 'speed:+0.1'], // not a KR in goals.md
    ['hypothesize', 'demo', '--direction-name', 'prefer-examples'], // no question
    ['hypothesize', 'demo', 'Does this user like examples?', '--direction-name', 'Prefer Examples'],
    ['hypothesize', 'demo', 'Does this user like it tight?', '--direction-name', 'tighten'], // already a direction in goals.md
    ['score', 'demo', 'great'], ['pick', 'nope'], ['status', 'demo', '--kr', 'x'],
  ];
  for (const args of failing) {
    const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^ERROR: .+\. Fix: .+\n$/, args.join(' '));
  }
});

test('a hypothesis becomes a direction, is tested by the SPRT and is refuted after three rejections', () => {
  const cwd = tracked('demo'), goals = readFileSync(inSkill(cwd, 'demo', 'goals.md'), 'utf8');
  assert.match(cli(cwd, 'hypothesize', 'demo', 'Does this user prefer examples over rules?', '--direction-name', 'prefer-examples'), /^OK h1 open: /);
  assert.equal(readFileSync(inSkill(cwd, 'demo', 'goals.md'), 'utf8'), goals, 'goals.md belongs to the user');
  assert.match(cli(cwd, 'status', 'demo'), /^hypothesis h1 open \(prefer-examples, 0 tested\): Does this user prefer examples over rules\?$/m);
  assert.equal(Object.values(state(cwd, 'demo').q)[0]['prefer-examples'], 1.5, 'a new direction starts optimistic');

  // The champion scores 9 (1.00 on the 0..1 scale) and these edits score 2 (0.25), although the agent predicted +0.20.
  const rejected = /^REJECTED v\d\nSURPRISE v\d: predicted quality \+0\.20, measured -0\.75 \(error 0\.95\)\nNEXT/;
  for (const id of ['v1', 'v2']) assert.match(challenge(cwd, 'demo', id, 'prefer-examples', 'quality:+0.2', { value: 2 }), rejected);
  const third = challenge(cwd, 'demo', 'v3', 'prefer-examples', 'quality:+0.2', { value: 2 });
  assert.match(third, /^HYPOTHESIS h1 refuted: Does this user prefer examples over rules\?$/m);

  const after = state(cwd, 'demo');
  assert.deepEqual(after.hypotheses[0].evidence.map((e) => e.variant), ['v1', 'v2', 'v3']);
  assert.deepEqual(after.curiosity.directions['prefer-examples'].n, 3);
  const status = cli(cwd, 'status', 'demo');
  assert.match(status, /^prediction error by direction: prefer-examples 0\.95 \(n 3, progress \+0\.00\)$/m);
  assert.match(status, /^settled hypotheses: h1 refuted$/m);
  writeFileSync(inSkill(cwd, 'demo', 'variants', 'v4.md'), 'another edit\n');
  const again = ['propose', 'demo', 'v4', '--direction', 'prefer-examples', '--predict', 'quality:+0.2'];
  const retired = spawnSync(process.execPath, [CLI, ...again], { cwd, encoding: 'utf8' });
  assert.match(retired.stderr, /^ERROR: unknown direction "prefer-examples"\. Fix: /, 'a refuted hypothesis is no longer proposed');
  assert.match(cli(cwd, 'export', 'demo'), /^EXPORTED/);
  assert.match(readFileSync(join(cwd, 'learned', 'demo', 'SKILL.md'), 'utf8'), /"status": "refuted"/);
});

// Five rejections in a row without a fitness gain: the CUSUM detector reports a plateau.
function plateau(cwd) {
  let out = '';
  for (const [id, direction] of [['v1', 'tighten'], ['v2', 'tighten'], ['v3', 'prune'], ['v4', 'tighten'], ['v5', 'tighten']]) {
    out = challenge(cwd, 'demo', id, direction, direction === 'prune' ? 'quality:-0.5' : 'quality:-0.88');
  }
  return out;
}

test('on a plateau the next direction is the least understood one, with the reason', () => {
  const cwd = tracked('demo');
  assert.match(plateau(cwd), /^PLATEAU: investigating the least understood direction$/m);
  assert.equal(state(cwd, 'demo').tau, 0.5, 'the temperature is not raised while there is something to investigate');
  // tighten and prune have been tried; four directions are untried, so one of those comes next.
  const untried = /^PROPOSE (add-example|reorder|explore|emphasize-weakest-kr) \(least understood: no measured error yet, n=0\): write /m;
  assert.match(cli(cwd, 'pick', 'demo'), untried);
});

test('curiosity: 0 restores the old loop, and an invalid value is one clear error', () => {
  const cwd = tracked('demo'), goalsPath = inSkill(cwd, 'demo', 'goals.md');
  writeFileSync(goalsPath, readFileSync(goalsPath, 'utf8').replace('curiosity: 0.5', 'curiosity: 0'));
  assert.match(plateau(cwd), /^PLATEAU: exploring more$/m);
  assert.equal(state(cwd, 'demo').tau, 0.75);
  assert.doesNotMatch(cli(cwd, 'pick', 'demo'), /least understood/);
  writeFileSync(goalsPath, readFileSync(goalsPath, 'utf8').replace('curiosity: 0', 'curiosity: lots'));
  assert.match(spawnSync(process.execPath, [CLI, 'pick', 'demo'], { cwd, encoding: 'utf8' }).stderr, /^ERROR: .*invalid line "curiosity: lots"\. Fix: .+\n$/);
});

test('a state.json from before the curiosity loop still loads and resolves its challengers', () => {
  const cwd = tracked('demo'), path = inSkill(cwd, 'demo', 'state.json');
  writeFileSync(inSkill(cwd, 'demo', 'variants', 'v1.md'), 'an old edit\n');
  const old = state(cwd, 'demo');
  delete old.curiosity;
  delete old.hypotheses;
  for (const v of Object.values(old.variants)) { delete v.predict; delete v.why; }
  old.variants.v1 = { status: 'challenger', parent: 'v0', direction: 'tighten', qState: 'quality|flat', a: 1, b: 1, llr: 0, n: 0, sSum: 0, raw: {} };
  writeFileSync(path, JSON.stringify(old));
  let out = '';
  for (let i = 0; i < 10; i++) out = cli(cwd, 'score', 'demo', '1', '--variant', 'v1');
  assert.match(out, /^REJECTED v1\nNEXT/, 'no prediction, so no surprise line');
  assert.deepEqual(state(cwd, 'demo').curiosity, { directions: { tighten: { errors: [], n: 1 } }, krs: {} });
  assert.match(cli(cwd, 'status', 'demo'), /prediction error by direction: \(no resolved predictions yet\)/);
  assert.ok(!existsSync(inSkill(cwd, 'demo', 'lessons.md')));
});

// A tracked skill that compares in pairs, with one challenger v1 registered.
function trackedInPairs(skill) {
  const cwd = project(), goalsPath = inSkill(cwd, skill, 'goals.md');
  writeFileSync(join(cwd, 'SKILL.md'), SOURCE);
  cli(cwd, 'init', skill, '--from', 'SKILL.md', '--seed', '7');
  writeFileSync(goalsPath, readFileSync(goalsPath, 'utf8').replace('curiosity: 0.5', 'curiosity: 0.5\ncompare: paired'));
  challenge(cwd, skill, 'v1', 'tighten', 'quality:+0.1', { count: 0 });
  return cwd;
}

test('compare: paired serves a challenger together with the champion and promotes on direct wins', () => {
  const cwd = trackedInPairs('demo');
  // No champion warm-up: the first pick already hands out the challenger, with the champion for the same task.
  const picked = cli(cwd, 'pick', 'demo');
  assert.match(picked, /^USE \S+v1\.md\nALSO USE \S+v0\.md: do the same task with the champion \(v0\) too and score both results$/m);
  assert.match(picked, /^AFTER USE: .* score demo <value of v1> --paired <value of v0 on the same task> \[--kr quality\]$/m);
  // Each score is one comparison on one task: 4 beats 2 is a full win, however the champion scored on other tasks.
  assert.match(cli(cwd, 'score', 'demo', '4', '--paired', '2'), /^OK v1 s=1\.00 \(paired with v0, LLR 0\.18, n 1\)$/m);
  assert.match(cli(cwd, 'score', 'demo', '3', '--paired', '9', '--variant', 'v1'), /^OK v1 s=0\.00 \(paired with v0, LLR -0\.04, n 2\)$/m);
  assert.match(cli(cwd, 'score', 'demo', '5', '--paired', '5', '--variant', 'v1'), /^OK v1 s=0\.50 \(paired with v0, /m);
  assert.deepEqual(state(cwd, 'demo').variants.v0.raw.quality, [2, 9, 5], 'the champion keeps its side of every pair');
  let out = '';
  for (let i = 0; i < 14 && !/^PROMOTED/m.test(out); i++) out = cli(cwd, 'score', 'demo', '8', '--paired', '6', '--variant', 'v1');
  assert.match(out, /^PROMOTED v1 /m);
  // With no challenger left, the new champion is served alone.
  assert.equal(state(cwd, 'demo').champion, 'v1');
  assert.match(cli(cwd, 'pick', 'demo'), /^USE \S+v1\.md\n(?!ALSO USE)/);
});

test('paired scoring fails clearly when a pair is missing, misplaced or not a number', () => {
  const cwd = trackedInPairs('demo');
  const error = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' }).stderr;
  const missing = /^ERROR: goals\.md says "compare: paired", so v1 needs the champion's score .*\. Fix: add --paired .+\n$/;
  assert.match(error('score', 'demo', '8', '--variant', 'v1'), missing);
  const misplaced = /^ERROR: --paired is the champion's score next to a challenger's.*\. Fix: .+\n$/;
  assert.match(error('score', 'demo', '8', '--paired', '6', '--variant', 'v0'), misplaced);
  assert.match(error('score', 'demo', '8', '--paired', 'better', '--variant', 'v1'), /^ERROR: --paired must be a number, got "better"\. Fix: .+\n$/);
  const goalsPath = inSkill(cwd, 'demo', 'goals.md');
  writeFileSync(goalsPath, readFileSync(goalsPath, 'utf8').replace('compare: paired', 'compare: sometimes'));
  assert.match(error('pick', 'demo'), /^ERROR: .*invalid line "compare: sometimes"\. Fix: use "compare: paired" or "compare: unpaired"\n$/);
});

test('without the compare line a challenger can still be scored as a pair, and plain scores work as before', () => {
  const cwd = tracked('demo');
  challenge(cwd, 'demo', 'v1', 'tighten', 'quality:+0.1', { count: 0 });
  assert.doesNotMatch(cli(cwd, 'pick', 'demo'), /ALSO USE/);
  assert.match(cli(cwd, 'score', 'demo', '4', '--paired', '2', '--variant', 'v1'), /^OK v1 s=1\.00 \(paired with v0, /m);
  assert.match(cli(cwd, 'score', 'demo', '4', '--variant', 'v1'), /^OK v1 s=0\.25 \(LLR /m, '4 beats one of the champion\'s scores 9, 9, 9, 2');
});
