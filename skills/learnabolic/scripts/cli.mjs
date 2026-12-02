#!/usr/bin/env node
// Learnabolic CLI. State lives in .learnabolic/<skill>/; every output tells the agent its next command.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  rng, normalize, winRate, thompson, sprt, sprtStep, chooseDirection, qUpdate, cusum, fitness, parseGoals,
  mean, parsePrediction, recordPredictionError, learningProgress, leastUnderstood,
} from './core.mjs';
import { LOW_ERROR, signed, isActive, newHypothesis, resolveHypothesis, lessonLine, recentLessons } from './trackHypothesesAndLessons.mjs';

const CLI_PATH = fileURLToPath(import.meta.url);
const CLI_REL = relative(process.cwd(), CLI_PATH); // short when installed inside the project
const CLI_SHOWN = CLI_REL.startsWith('..') ? CLI_PATH : CLI_REL;
const RUN = `node ${/\s/.test(CLI_SHOWN) ? JSON.stringify(CLI_SHOWN) : CLI_SHOWN}`;
const TEMPLATE = join(dirname(CLI_PATH), '..', 'templates', 'goals.md');
const BRAIN = /\n*```learnabolic\n([\s\S]*?)\n```\n*/;
const MAX_CHALLENGERS = 3, WARMUP = 3, KEEP = 50, LEDGER_CAP = 500, TAU_BASE = 0.5, TAU_CAP = 4;
// Curiosity loop. CURIOSITY is the default weight of learning progress in the Q-learning reward (goals.md: "curiosity: 0.5").
// HYPOTHESIS_Q is the optimistic start of an agent-made direction: the reward of a clear promotion, so it is tried soon.
const CURIOSITY = 0.5, HYPOTHESIS_Q = 1.5, MAX_HYPOTHESES = 5;
const LESSONS_HEADER = '# Lessons about this user\n\n'
  + 'One line per promoted edit whose effect was predicted. This file is yours: delete a line that no longer holds.\n\n';

class Fail extends Error {}
const fail = (problem, fix) => { throw new Fail(`${problem}. Fix: ${fix}`); };

// --- Files: everything is plain text or JSON, written atomically. ---
const home = (skill) => join('.learnabolic', skill);
const variantPath = (skill, id) => join(home(skill), 'variants', `${id}.md`);
const lessonsPath = (skill) => join(home(skill), 'lessons.md');
const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const lessonsText = (skill) => (existsSync(lessonsPath(skill)) ? read(lessonsPath(skill)) : '');
function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function load(skill) {
  if (!existsSync(join(home(skill), 'state.json'))) fail(`"${skill}" is not tracked here`, `run: ${RUN} init ${skill} --from <path/to/SKILL.md>`);
  const state = JSON.parse(read(join(home(skill), 'state.json')));
  // A state.json written before the curiosity loop has neither field: it loads with no predictions and no hypotheses.
  state.curiosity ??= { directions: {}, krs: {} };
  state.hypotheses ??= [];
  const goals = parseGoals(read(join(home(skill), 'goals.md')));
  const ownDirections = (goals.keys.directions ?? '').split(',').map((d) => d.trim()).filter(Boolean);
  if (!ownDirections.length) fail(`${home(skill)}/goals.md lists no directions`, 'add a line like "directions: tighten, add-example, prune"');
  const weight = goals.keys.curiosity, curiosity = weight === undefined ? CURIOSITY : weight === '' ? NaN : Number(weight);
  if (!(curiosity >= 0)) {
    const fix = 'use a number of 0 or more, e.g. "curiosity: 0.5"; 0 switches the curiosity loop off';
    fail(`${home(skill)}/goals.md has the invalid line "curiosity: ${weight}"`, fix);
  }
  const compare = goals.keys.compare ?? 'unpaired';
  if (!['paired', 'unpaired'].includes(compare)) {
    fail(`${home(skill)}/goals.md has the invalid line "compare: ${compare}"`, 'use "compare: paired" or "compare: unpaired"');
  }
  // goals.md lists the user's directions; the agent's own hypotheses add theirs while they are still being tested.
  const directions = [...ownDirections, ...state.hypotheses.filter(isActive).map((h) => h.direction)];
  return { skill, state, goals, directions, ownDirections, curiosity, paired: compare === 'paired' };
}
const save = (skill, state) => writeAtomic(join(home(skill), 'state.json'), `${JSON.stringify(state, null, 2)}\n`);

function log(state, event, fields) {
  state.ledger.push({ t: new Date().toISOString(), event, variant: null, direction: null, s: null, decision: null, fitness: null, ...fields });
  state.ledger = state.ledger.slice(-LEDGER_CAP);
}

// --- Derived numbers ---
const fmt = (x) => (Number.isFinite(x) ? x.toFixed(2) : '—');
const newVariant = (status, parent, direction, qState, predict = null, why = null) => (
  { status, parent, direction, qState, predict, why, a: 1, b: 1, llr: 0, n: 0, sSum: 0, raw: {} }
);
const challengers = (state) => Object.entries(state.variants).filter(([, v]) => v.status === 'challenger');
const sampleCount = (v) => Object.values(v.raw).reduce((n, xs) => n + xs.length, 0);
const pushCapped = (obj, key, x) => { obj[key] = [...(obj[key] ?? []), x].slice(-KEEP); };

// Mean normalized score per KR for one variant (only KRs it has been scored on).
function krMeans(v, state, goals) {
  const means = {};
  for (const kr of goals.krs) {
    const xs = v.raw[kr.id] ?? [];
    if (xs.length) means[kr.id] = mean(xs.map((x) => normalize(x, kr.spec, state.history[kr.id])));
  }
  return means;
}
const fitnessOf = (v, state, goals) => fitness(krMeans(v, state, goals), Object.fromEntries(goals.krs.map((kr) => [kr.id, kr.weight])));

// Q-learning state: the champion's weakest KR plus the recent fitness trend.
function qState(state, goals) {
  const means = Object.entries(krMeans(state.variants[state.champion], state, goals)).sort((x, y) => x[1] - y[1]);
  const [prev, last] = state.fitnessHistory.slice(-2);
  const trend = last === undefined ? 'flat' : last - prev > 0.01 ? 'up' : prev - last > 0.01 ? 'down' : 'flat';
  return `${means[0]?.[0] ?? goals.krs[0].id}|${trend}`;
}

// Per-direction prediction records for directed exploration. An open challenger counts as a trial, so one
// least-understood direction does not fill every challenger slot at once.
function trials(state) {
  const records = { ...state.curiosity.directions };
  for (const [, v] of challengers(state)) records[v.direction] = { errors: [], ...records[v.direction], n: (records[v.direction]?.n ?? 0) + 1 };
  return records;
}

// The direction of the next edit. On a plateau the curiosity loop investigates the least understood direction instead
// of randomising; otherwise, and always with "curiosity: 0", the Boltzmann policy over Q-values chooses.
function nextDirection({ state, goals, directions, curiosity }, rand) {
  const qs = qState(state, goals);
  const target = curiosity > 0 && state.cusum.plateau ? leastUnderstood(trials(state), directions, rand) : null;
  const direction = target?.direction ?? chooseDirection(state.q, qs, directions, state.tau, rand);
  const question = state.hypotheses.find((h) => h.direction === direction)?.question;
  const reasons = [
    target && `least understood: ${target.error === null ? 'no measured error yet' : `error ${fmt(target.error)}`}, n=${target.n}`,
    question && `hypothesis: ${question}`,
  ].filter(Boolean);
  return { direction, qState: qs, reason: reasons.join('; ') || null };
}

// Realised effect of a challenger on the KR it made a prediction about: its mean normalized score minus the champion's.
// WARNING: this is measured on as few as 10 challenger scores, so an error below about 0.05 is noise, not understanding.
function measureSurprise(state, goals, v, champion) {
  const kr = v.predict?.kr, mine = krMeans(v, state, goals)[kr], theirs = krMeans(champion, state, goals)[kr];
  if (mine === undefined || theirs === undefined) return { realised: null, error: null };
  const round = (x) => Math.round(x * 1e4) / 1e4; // keeps state.json and the exported brain readable
  return { realised: round(mine - theirs), error: round(Math.abs(v.predict.delta - (mine - theirs))) };
}

// --- Commands ---
function init(skill, { from, seed }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill)) fail(`invalid skill name "${skill}"`, 'use lowercase letters, digits and single hyphens, e.g. commit-message');
  if (existsSync(home(skill))) fail(`"${skill}" is already tracked in ${home(skill)}`, `run: ${RUN} status ${skill} (or delete that folder to start over)`);
  if (from && !existsSync(from)) fail(`${from} does not exist`, 'pass the path to the skill\'s SKILL.md');
  let frontmatter = `name: ${skill}\ndescription: ${skill}, learned with learnabolic.`, body = `# ${skill}\n`, brain = null;
  if (from) {
    const text = read(from), fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
    if (fm) frontmatter = fm[1];
    body = text.slice(fm ? fm[0].length : 0);
    const block = BRAIN.exec(body);
    if (block) {
      try { brain = JSON.parse(block[1]); } catch { fail(`the learnabolic brain block in ${from} is not valid JSON`, 'restore it from the original export or delete the block'); }
      if (brain.version !== 1 || !brain.lineage?.length) fail(`the brain in ${from} is not a version 1 brain with a lineage`, 're-export it with this CLI');
      body = `${body.replace(BRAIN, '\n').trimEnd()}\n`;
    }
  }
  const champion = brain ? brain.lineage.at(-1).id : 'v0';
  const state = {
    version: 1, skill, frontmatter, champion, seed: Number(seed ?? Date.now()) >>> 0,
    nextId: Math.max(...(brain?.lineage ?? [{ id: 'v0' }]).map((l) => Number(l.id.slice(1)))) + 1,
    generation: brain?.generation ?? 0, tau: TAU_BASE, cusum: {}, q: brain?.q ?? {},
    fitnessHistory: brain?.fitnessHistory ?? [], lineage: brain?.lineage ?? [{ id: 'v0', parent: null, direction: null, generation: 0 }],
    history: {}, variants: { [champion]: newVariant('champion', null, null, null) }, pending: null, lastPick: null, ledger: brain?.ledger ?? [],
    curiosity: brain?.curiosity ?? { directions: {}, krs: {} }, hypotheses: brain?.hypotheses ?? [],
  };
  writeAtomic(join(home(skill), 'goals.md'), read(TEMPLATE));
  writeAtomic(variantPath(skill, champion), body);
  if (brain?.lessons?.length) writeAtomic(lessonsPath(skill), `${LESSONS_HEADER}${brain.lessons.map((l) => `- ${l}\n`).join('')}`);
  log(state, 'init', { variant: champion });
  save(skill, state);
  return [
    `INIT ${home(skill)}: champion ${champion}, generation ${state.generation}${brain ? ' (bootstrapped from brain)' : ''}`,
    ...(from ? [] : [`EDIT ${variantPath(skill, champion)}: write the skill's instructions there`]),
    `GOALS ${home(skill)}/goals.md belongs to the user; ask them if the default 0..10 quality goal fits`,
    `NEXT: before each use of ${skill} run: ${RUN} pick ${skill}`,
  ];
}

function pick(skill) {
  const loaded = load(skill), { state, goals, paired } = loaded;
  const rand = rng(state.seed), champ = state.variants[state.champion], open = challengers(state);
  // IMPORTANT: with "compare: paired" every use of a challenger is a direct comparison: the champion does the SAME task,
  // so differences between tasks cancel out. The champion then needs no uses of its own, and no warm-up.
  const serveChampion = paired ? !open.length : !open.length || sampleCount(champ) < WARMUP || rand() < 0.5;
  const id = serveChampion ? state.champion : thompson(open.map(([cid, v]) => ({ id: cid, a: v.a, b: v.b })), rand);
  const pairUp = paired && id !== state.champion;
  const out = [`USE ${variantPath(skill, id)}`];
  if (pairUp) out.push(`ALSO USE ${variantPath(skill, state.champion)}: do the same task with the champion (${state.champion}) too and score both results`);
  if (open.length < MAX_CHALLENGERS) {
    if (!state.pending) state.pending = { id: `v${state.nextId++}`, parent: state.champion, ...nextDirection(loaded, rand) };
    const p = state.pending;
    out.push(...recentLessons(lessonsText(skill)).map((lesson) => `LESSON ${lesson}`));
    out.push(
      `PROPOSE ${p.direction}${p.reason ? ` (${p.reason})` : ''}: write ${variantPath(skill, p.id)} as a small edit of ${p.parent} `
      + `(weakest KR: ${p.qState.split('|')[0]}), then run: ${RUN} propose ${skill} ${p.id} --direction ${p.direction} `
      + '--predict <kr>:<delta> --why "<one-line hypothesis>"',
    );
  }
  const krFlag = `[--kr ${goals.krs.map((kr) => kr.id).join('|')}]`;
  out.push(pairUp
    ? `AFTER USE: ${RUN} score ${skill} <value of ${id}> --paired <value of ${state.champion} on the same task> ${krFlag}`
    : `AFTER USE: ${RUN} score ${skill} <value> ${krFlag}`);
  state.seed = Math.floor(rand() * 2 ** 32);
  state.lastPick = id;
  log(state, 'pick', { variant: id });
  save(skill, state);
  return out;
}

function propose(skill, id, { direction, predict, why }) {
  const { state, goals, directions } = load(skill);
  if (!/^v\d+$/.test(id ?? '')) fail(`variant id must look like v7, got "${id}"`, `use the id printed by: ${RUN} pick ${skill}`);
  if (state.variants[id]) fail(`${id} is already registered`, `run: ${RUN} pick ${skill} to get a fresh id`);
  if (!directions.includes(direction)) fail(`unknown direction "${direction}"`, `pass --direction with one of: ${directions.join(', ')}`);
  const prediction = parsePrediction(predict), krIds = goals.krs.map((kr) => kr.id);
  if (!prediction) {
    fail(
      predict === undefined ? 'every edit needs a prediction' : `invalid prediction "${predict}"`,
      `add --predict <kr>:<delta>, the change you expect in that KR's mean score on the 0 to 1 scale, e.g. --predict ${krIds[0]}:+0.1`,
    );
  }
  if (!krIds.includes(prediction.kr)) fail(`unknown KR "${prediction.kr}" in --predict`, `use one of: ${krIds.join(', ')} (from goals.md)`);
  const hypothesis = (why ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const p = state.pending?.id === id ? state.pending : { parent: state.champion, qState: qState(state, goals) };
  if (!existsSync(variantPath(skill, id))) fail(`${variantPath(skill, id)} does not exist`, `write it as a small edit of ${p.parent}, then rerun this command`);
  if (read(variantPath(skill, id)).trim() === read(variantPath(skill, p.parent)).trim()) fail(`${id} is identical to ${p.parent}`, 'make a small but real edit, then rerun this command');
  state.variants[id] = newVariant('challenger', p.parent, direction, p.qState, prediction, hypothesis);
  if (state.pending?.id === id) state.pending = null;
  state.nextId = Math.max(state.nextId, Number(id.slice(1)) + 1);
  log(state, 'propose', { variant: id, direction });
  save(skill, state);
  return [
    `OK ${id} (${direction}, predicts ${prediction.kr} ${signed(prediction.delta)}) is now challenging ${state.champion}`,
    `NEXT: before the next use run: ${RUN} pick ${skill}`,
  ];
}

// Records an open question about the user as a new edit direction. It is tested like any other direction: propose,
// Thompson sampling, SPRT. It never touches goals.md.
function hypothesize(skill, question, { 'direction-name': name }) {
  const { state, goals, ownDirections } = load(skill);
  const text = (question ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const example = `${RUN} hypothesize ${skill} "Does this user prefer examples over rules?" --direction-name prefer-examples`;
  if (!text) fail('hypothesize needs a question about the user', `e.g. ${example}`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name ?? '')) {
    fail(`invalid direction name "${name ?? ''}"`, `pass --direction-name in lowercase with single hyphens, e.g. ${example}`);
  }
  if (ownDirections.includes(name) || state.hypotheses.some((h) => h.direction === name)) {
    fail(`the direction "${name}" already exists`, 'choose a new --direction-name');
  }
  if (state.hypotheses.filter(isActive).length >= MAX_HYPOTHESES) {
    fail(`${MAX_HYPOTHESES} hypotheses are already being tested`, `wait until one is resolved; see: ${RUN} status ${skill}`);
  }
  const hypothesis = newHypothesis(`h${state.hypotheses.length + 1}`, text, name);
  state.hypotheses.push(hypothesis);
  for (const qs of new Set([...Object.keys(state.q), qState(state, goals)])) state.q = { ...state.q, [qs]: { ...state.q[qs], [name]: HYPOTHESIS_Q } };
  log(state, 'hypothesize', { direction: name });
  save(skill, state);
  return [`OK ${hypothesis.id} open: "${text}" is now the direction ${name}`, `NEXT: before the next use run: ${RUN} pick ${skill}`];
}

function score(skill, value, { kr, variant, paired }) {
  const loaded = load(skill), { state, goals } = loaded;
  const raw = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(raw)) fail(`score must be a number, got "${value}"`, `e.g. ${RUN} score ${skill} 8`);
  const id = variant ?? state.lastPick, v = state.variants[id];
  if (!v) fail(id ? `unknown variant ${id}` : 'nothing has been picked yet', `run: ${RUN} pick ${skill}`);
  if (!['champion', 'challenger'].includes(v.status)) fail(`${id} is ${v.status}, so its scores no longer count`, `run: ${RUN} pick ${skill}`);
  const k = kr ? goals.krs.find((x) => x.id === kr) : goals.krs[0];
  if (!k) fail(`unknown KR "${kr}"`, `use one of: ${goals.krs.map((x) => x.id).join(', ')} (from goals.md)`);
  const champion = state.variants[state.champion], baseline = champion.raw[k.id] ?? [];
  // --paired carries the champion's score on the same task. The challenger then wins, loses or ties that one comparison.
  const championRaw = paired === undefined ? null : Number(paired);
  const pairedExample = `e.g. ${RUN} score ${skill} 8 --paired 6`;
  if (championRaw !== null && (paired === '' || !Number.isFinite(championRaw))) fail(`--paired must be a number, got "${paired}"`, pairedExample);
  if (championRaw !== null && v.status === 'champion') {
    fail(`--paired is the champion's score next to a challenger's, and ${id} is the champion itself`, `score it alone: ${RUN} score ${skill} ${value}`);
  }
  if (loaded.paired && v.status === 'challenger' && championRaw === null) {
    const fix = `add --paired <value of ${state.champion}>, ${pairedExample}`;
    fail(`goals.md says "compare: paired", so ${id} needs the champion's score on the same task`, fix);
  }
  if (v.status === 'challenger' && championRaw === null && !baseline.length) {
    fail(`champion ${state.champion} has no "${k.id}" scores to compare against`, `score the champion on --kr ${k.id} first`);
  }
  const lowerIsBetter = / lower\b/.test(k.spec);
  const opponent = championRaw === null ? baseline : [championRaw];
  const s = v.status === 'champion' ? normalize(raw, k.spec, state.history[k.id]) : winRate(raw, opponent, lowerIsBetter);
  pushCapped(v.raw, k.id, raw);
  pushCapped(state.history, k.id, raw);
  if (championRaw !== null) {
    pushCapped(champion.raw, k.id, championRaw);
    pushCapped(state.history, k.id, championRaw);
  }
  const out = [];
  if (v.status === 'champion') out.push(`OK ${id} (champion) s=${fmt(s)}`);
  else {
    Object.assign(v, { a: v.a + s, b: v.b + 1 - s, llr: sprtStep(v.llr, s), n: v.n + 1, sSum: v.sSum + s });
    const decision = sprt(v.llr, v.n);
    if (decision === 'continue') out.push(`OK ${id} s=${fmt(s)} (${championRaw === null ? '' : `paired with ${state.champion}, `}LLR ${fmt(v.llr)}, n ${v.n})`);
    else out.push(...decide(loaded, id, decision === 'promote'));
  }
  log(state, 'score', { variant: id, direction: v.direction, s });
  save(skill, state);
  return [...out, `NEXT: before the next use run: ${RUN} pick ${skill}`];
}

// The curiosity loop's bookkeeping for one resolved challenger: record the prediction error, advance the hypothesis it
// tested and write a lesson when a promoted edit worked for the reason the agent gave. Returns the learning progress of
// the challenger's direction and the lines to print. IMPORTANT: none of this decides promotion; the SPRT already has.
function learnFromSurprise({ skill, state }, id, v, promoted, surprise) {
  const records = state.curiosity, lines = [];
  records.directions[v.direction] = recordPredictionError(records.directions[v.direction], surprise.error);
  if (v.predict) records.krs[v.predict.kr] = recordPredictionError(records.krs[v.predict.kr], surprise.error);
  const progress = learningProgress(records.directions[v.direction].errors);
  if (surprise.error !== null) {
    lines.push(`SURPRISE ${id}: predicted ${v.predict.kr} ${signed(v.predict.delta)}, measured ${signed(surprise.realised)} (error ${fmt(surprise.error)})`);
  }
  const index = state.hypotheses.findIndex((h) => h.direction === v.direction);
  if (index >= 0) {
    const was = state.hypotheses[index], now = resolveHypothesis(was, { variant: id, promoted, error: surprise.error, progress });
    state.hypotheses[index] = now;
    if (now.status !== was.status) lines.push(`HYPOTHESIS ${now.id} ${now.status}: ${now.question}`);
    if (!isActive(now) && state.pending?.direction === now.direction) state.pending = null; // its direction is no longer proposed
  }
  if (promoted && v.why && surprise.error !== null && surprise.error <= LOW_ERROR && surprise.realised > 0) {
    const line = lessonLine({ why: v.why, variant: id, direction: v.direction, kr: v.predict.kr, predicted: v.predict.delta, realised: surprise.realised });
    writeAtomic(lessonsPath(skill), `${lessonsText(skill) || LESSONS_HEADER}${line}\n`);
    lines.push(`LESSON ${line.slice(2)}`);
  }
  return { progress, lines };
}

// The ratchet: promote or reject a challenger, then teach the Q-table and the plateau detector.
function decide(loaded, id, promoted) {
  const { state, goals, directions, curiosity } = loaded;
  const v = state.variants[id], before = fitnessOf(state.variants[state.champion], state, goals);
  const surprise = measureSurprise(state, goals, v, state.variants[state.champion]); // before the champion changes
  if (promoted) {
    state.variants[state.champion].status = 'retired';
    for (const [, c] of challengers(state)) if (c !== v) c.status = 'superseded'; // they were edits of the old champion
    Object.assign(state, { champion: id, generation: state.generation + 1, tau: TAU_BASE, pending: null });
    v.status = 'champion';
    state.lineage.push({ id, parent: v.parent, direction: v.direction, generation: state.generation });
  } else v.status = 'rejected';
  const after = fitnessOf(state.variants[state.champion], state, goals);
  if (!state.fitnessHistory.length && Number.isFinite(before)) state.fitnessHistory.push(before); // the starting point
  const { progress, lines } = learnFromSurprise(loaded, id, v, promoted, surprise);
  // Reward a direction for wins and for teaching the agent something: the last term is 0 with "curiosity: 0".
  const reward = v.sSum / v.n - 0.5 + (promoted ? 1 : -1) + curiosity * progress;
  state.q = qUpdate(state.q, v.qState, v.direction, reward, qState(state, goals));
  state.cusum = cusum(state.cusum, state.fitnessHistory.length ? after - state.fitnessHistory.at(-1) : 0);
  state.fitnessHistory = [...state.fitnessHistory, after].slice(-100);
  const decision = promoted ? 'promote' : 'reject';
  log(state, decision, { variant: id, direction: v.direction, decision, fitness: after, error: surprise.error });
  const out = [promoted ? `PROMOTED ${id} (fitness ${fmt(before)} → ${fmt(after)})` : `REJECTED ${id}`, ...lines];
  if (state.cusum.plateau) {
    // Stuck: investigate what is least understood. Only when every direction is understood (or curiosity is off) randomise more.
    const active = directions.filter((d) => state.hypotheses.every((h) => h.direction !== d || isActive(h)));
    if (curiosity > 0 && leastUnderstood(trials(state), active, () => 0)) out.push('PLATEAU: investigating the least understood direction');
    else {
      state.tau = Math.min(state.tau * 1.5, TAU_CAP);
      out.push('PLATEAU: exploring more');
    }
  }
  return out;
}

function status(skill) {
  const { state, goals } = load(skill);
  const champ = state.variants[state.champion], f = fitnessOf(champ, state, goals);
  const qs = qState(state, goals), arrow = { up: '↑', down: '↓', flat: '→' }[qs.split('|')[1]];
  const top = Object.entries(state.q[qs] ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([d, q]) => `${d} ${fmt(q)}`);
  const badge = (t) => encodeURIComponent(t.replace(/-/g, '--').replace(/_/g, '__'));
  const url = `https://img.shields.io/badge/learnabolic-${badge(`gen ${state.generation} · ${fmt(f)}${arrow}`)}-8a2be2`;
  // Mean prediction error per direction or KR, with the learning progress the Q-learning reward uses.
  const understanding = (records) => Object.entries(records).filter(([, r]) => r.errors.length)
    .map(([key, r]) => `${key} ${fmt(mean(r.errors))} (n ${r.errors.length}, progress ${signed(learningProgress(r.errors))})`).join(' · ');
  const settled = state.hypotheses.filter((h) => !isActive(h));
  return [
    `learnabolic · ${skill} · gen ${state.generation} · champion ${state.champion} (${sampleCount(champ)} samples) · fitness ${fmt(f)} ${arrow} · tau ${fmt(state.tau)}`,
    'challengers:',
    ...challengers(state).map(([id, v]) => (
      `  ${id.padEnd(5)} ${v.direction.padEnd(22)} mean ${fmt(v.a / (v.a + v.b))}  LLR ${fmt(v.llr)}  n ${v.n}/200`
      + (v.predict ? `  predicts ${v.predict.kr} ${signed(v.predict.delta)}` : '')
    )),
    ...(challengers(state).length ? [] : ['  (none yet)']),
    `top directions in ${qs}: ${top.join(' · ') || '(none learned yet)'}`,
    `prediction error by direction: ${understanding(state.curiosity.directions) || '(no resolved predictions yet)'}`,
    `prediction error by KR: ${understanding(state.curiosity.krs) || '(no resolved predictions yet)'}`,
    ...state.hypotheses.filter(isActive).map((h) => `hypothesis ${h.id} ${h.status} (${h.direction}, ${h.evidence.length} tested): ${h.question}`),
    ...(settled.length ? [`settled hypotheses: ${settled.map((h) => `${h.id} ${h.status}`).join(' · ')}`] : []),
    `fitness trend: ${state.fitnessHistory.slice(-6).map(fmt).join(' → ') || '(no decisions yet)'}`,
    `badge: ![learnabolic](${url})`,
    `NEXT: before the next use run: ${RUN} pick ${skill}`,
  ];
}

function exportSkill(skill) {
  const { state } = load(skill);
  const fm = /^name:.*$/m.test(state.frontmatter) ? state.frontmatter.replace(/^name:.*$/m, `name: ${skill}`) : `name: ${skill}\n${state.frontmatter}`;
  const brain = {
    version: 1, generation: state.generation, q: state.q, fitnessHistory: state.fitnessHistory, lineage: state.lineage,
    curiosity: state.curiosity, hypotheses: state.hypotheses, lessons: recentLessons(lessonsText(skill), Infinity).reverse(), ledger: '@ledger',
  };
  const rows = state.ledger.slice(-50).map((row) => `    ${JSON.stringify(row)}`).join(',\n'); // one row per line keeps the file short
  const json = JSON.stringify(brain, null, 2).replace('"@ledger"', `[\n${rows}\n  ]`);
  const out = join('learned', skill, 'SKILL.md');
  writeAtomic(out, `---\n${fm}\n---\n${read(variantPath(skill, state.champion)).trimEnd()}\n\n\`\`\`learnabolic\n${json}\n\`\`\`\n`);
  return [`EXPORTED ${out} (champion ${state.champion}, generation ${state.generation})`, `NEXT: push it to a repo as skills/${skill}/SKILL.md; others run: npx skills add <you>/<repo>, then: ${RUN} init ${skill} --from <installed SKILL.md>`];
}

// --- Entry point ---
const COMMANDS = {
  init: { flags: ['from', 'seed'], run: (p, f) => init(p[0], f) },
  pick: { flags: [], run: (p) => pick(p[0]) },
  score: { flags: ['kr', 'variant', 'paired'], run: (p, f) => score(p[0], p[1], f) },
  propose: { flags: ['direction', 'predict', 'why'], run: (p, f) => propose(p[0], p[1], f) },
  hypothesize: { flags: ['direction-name'], run: (p, f) => hypothesize(p[0], p[1], f) },
  status: { flags: [], run: (p) => status(p[0]) },
  export: { flags: [], run: (p) => exportSkill(p[0]) },
};

function main([name, ...args]) {
  const cmd = COMMANDS[name];
  if (!cmd) fail(name ? `unknown command "${name}"` : 'no command given', `use one of: ${Object.keys(COMMANDS).join(', ')}, e.g. ${RUN} pick <skill>`);
  const positionals = [], flags = {};
  for (let i = 0; i < args.length; i++) {
    const flag = /^--([a-z]+(?:-[a-z]+)*)$/.exec(args[i])?.[1];
    if (!flag) positionals.push(args[i]);
    else if (!cmd.flags.includes(flag)) fail(`${name} does not take --${flag}`, `allowed: ${cmd.flags.map((x) => `--${x}`).join(' ') || 'none'}`);
    else if (args[i + 1] === undefined) fail(`--${flag} needs a value`, `e.g. --${flag} <value>`);
    else flags[flag] = args[++i];
  }
  if (!positionals[0]) fail(`${name} needs a skill name`, `e.g. ${RUN} ${name} commit-message`);
  console.log(cmd.run(positionals, flags).join('\n'));
}

try {
  main(process.argv.slice(2));
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  if (!(err instanceof Fail)) console.error('This is unexpected; please report it with the command you ran.');
  process.exit(1);
}
