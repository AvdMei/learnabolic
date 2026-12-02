import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOW_ERROR, signed, isActive, newHypothesis, resolveHypothesis, lessonLine, recentLessons } from './trackHypothesesAndLessons.mjs';

const open = () => newHypothesis('h1', 'Does this user prefer examples over rules?', 'prefer-examples');
const reject = (h, progress = 0) => resolveHypothesis(h, { variant: 'v9', promoted: false, error: 0.4, progress });
const promote = (h, error) => resolveHypothesis(h, { variant: 'v9', promoted: true, error, progress: 0 });

test('a hypothesis is supported by a promotion whose effect was predicted', () => {
  const supported = promote(open(), LOW_ERROR);
  assert.deepEqual([supported.status, supported.rejections, isActive(supported)], ['supported', 0, true]);
  assert.deepEqual(supported.evidence, [{ variant: 'v9', decision: 'promote', error: LOW_ERROR }]);
  assert.equal(promote(open(), 0.4).status, 'open'); // it won, but not for the reason the agent gave
  assert.equal(promote(open(), null).status, 'open'); // no usable prediction, so nothing was understood
});

test('a hypothesis is refuted after three rejections without learning progress', () => {
  let h = open();
  for (let i = 0; i < 2; i++) h = reject(h);
  assert.deepEqual([h.status, h.rejections], ['open', 2]);
  h = reject(h);
  assert.deepEqual([h.status, isActive(h), h.evidence.length], ['refuted', false, 3]);
});

test('learning progress keeps a hypothesis open, and a promotion resets the count', () => {
  let h = open();
  for (let i = 0; i < 5; i++) h = reject(h, 0.3); // still rejected, but the predictions keep improving
  assert.equal(h.status, 'open');
  h = promote(h, 0.4);
  assert.deepEqual([h.status, h.rejections], ['open', 0]);
  assert.equal(reject(reject(h)).status, 'open');
});

test('a supported hypothesis retires once its direction has nothing left to teach', () => {
  let h = promote(open(), 0.05);
  for (let i = 0; i < 3; i++) h = reject(h);
  assert.equal(h.status, 'retired');
  const later = promote(h, 0.01); // a challenger proposed before the retirement still resolves
  assert.deepEqual([later.status, later.evidence.length], ['retired', 5]);
});

test('resolveHypothesis does not mutate its input', () => {
  const h = open();
  reject(h);
  assert.deepEqual(h, open());
});

test('lessons are one line each and read back newest first', () => {
  assert.deepEqual([signed(0.1), signed(-0.25), signed(0)], ['+0.10', '-0.25', '+0.00']);
  const line = lessonLine({ why: 'Short subjects read better', variant: 'v3', direction: 'tighten', kr: 'quality', predicted: 0.3, realised: 0.375 });
  assert.equal(line, '- Short subjects read better (v3, tighten: quality +0.38, predicted +0.30)');
  const text = `# Lessons about this user\n\nfree text\n\n- one\n- two\n- three\n- four\n`;
  assert.deepEqual(recentLessons(text), ['four', 'three', 'two']);
  assert.deepEqual(recentLessons(text, Infinity), ['four', 'three', 'two', 'one']);
  assert.deepEqual(recentLessons(''), []);
});
