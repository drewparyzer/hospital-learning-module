'use strict';
/**
 * Headless smoke test for the interactivity layer: variables/interpolation,
 * conditions, actions, and quiz scoring. Run: node test-engine.js
 */
// ── Minimal browser stubs ─────────────────────────────────────────────────────
global.location = { search: '' };
global.window = { addEventListener() {}, ScormAdapter: null };
global.document = {
  addEventListener() {},
  getElementById() { return null; },
  querySelectorAll() { return []; },
  querySelector() { return null; },
  createElement() { return { style: {}, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, appendChild() {}, addEventListener() {}, setAttribute() {} }; },
};
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
global.gsap = { to() {}, from() {}, set() {}, timeline: () => ({ to() { return this; }, call() { return this; } }), killTweensOf() {}, fromTo() {} };
global.Audio = class { play() { return Promise.resolve(); } pause() {} };
global.CSS = { escape: s => s };

const src = require('fs').readFileSync('engine.js', 'utf8')
  .replace("window.addEventListener('DOMContentLoaded', () => new LearningEngine().init());", '');
eval(src + '; global.LearningEngine = LearningEngine;');

const results = [];
const check = (label, ok, extra = '') =>
  results.push(`${ok ? '✓' : '✗ FAIL'} ${label}${extra ? ' — ' + extra : ''}`);

const e = new LearningEngine();
e.module = { slides: [], variables: {} };
e.vars = { name: 'Rivera', empathy: 2, seen: false };

// ── Interpolation ─────────────────────────────────────────────────────────────
check('t(): substitutes variables', e.t('Hello %name%, empathy %empathy%') === 'Hello Rivera, empathy 2');
check('t(): unknown var left intact', e.t('%missing%') === '%missing%');
check('t(): %score% built-in', e.t('%score%') === '50');

// ── Conditions ────────────────────────────────────────────────────────────────
check('cond ==', e.evalCondition({ var: 'name', op: '==', value: 'Rivera' }));
check('cond >= numeric', e.evalCondition({ var: 'empathy', op: '>=', value: 2 }));
check('cond < fails correctly', !e.evalCondition({ var: 'empathy', op: '<', value: 2 }));
check('cond on score', e.evalCondition({ var: 'score', op: '==', value: 50 }));

// ── Actions ───────────────────────────────────────────────────────────────────
e.runActions([
  { action: 'set', var: 'metJames', value: true },
  { action: 'adjust', var: 'empathy', value: 3 },
  { action: 'toggle', var: 'seen' },
  { action: 'set', var: 'gated', value: 'yes', if: [{ var: 'empathy', op: '>=', value: 5 }] },
  { action: 'set', var: 'blocked', value: 'no', if: [{ var: 'empathy', op: '<', value: 0 }] },
], { id: 'test', triggers: [] });
check('action set', e.vars.metJames === true);
check('action adjust', e.vars.empathy === 5);
check('action toggle', e.vars.seen === true);
check('gated action ran (condition true after adjust)', e.vars.gated === 'yes');
check('blocked action skipped', e.vars.blocked === undefined);
check('score action', (e.runActions([{ action: 'score', value: -10 }], {}), e.score === 40));

// ── Quiz scoring ──────────────────────────────────────────────────────────────
e.module.slides = [
  { id: 'q1', type: 'question', points: 10 },
  { id: 'q2', type: 'question', points: 20 },
  { id: 'other', type: 'info' },
];
e.quiz.answers = {
  q1: { chosen: [1], correct: true, points: 10, submitted: true },
  q2: { chosen: [0], correct: false, points: 0, submitted: true },
};
const qs = e.quizScore();
check('quiz points sum', qs.points === 10 && qs.total === 30, `${qs.points}/${qs.total}`);
check('quiz pct', qs.pct === 33, String(qs.pct));
check('t(): %quizScore%', e.t('%quizScore%') === '33');

// ── Grading logic (exact match) ───────────────────────────────────────────────
const mkCard = () => ({ querySelectorAll: () => [] });
e.current = { id: 'q3', layers: [] };
e.slideMap = { q3: e.current };
e.layerDef = () => null;
e.quiz.attempts = {};
e.gradeQuestion({ id: 'q3', correct: [0, 2], points: 10, attempts: 1 }, [0, 2], mkCard());
check('multi-select exact match graded correct', e.quiz.answers.q3.correct === true);
e.quiz.attempts = {};
e.gradeQuestion({ id: 'q3', correct: [0, 2], points: 10, attempts: 1 }, [0], mkCard());
check('partial selection graded incorrect', e.quiz.answers.q3.correct === false);

// ── Text-entry matching ───────────────────────────────────────────────────────
const tSlide = { answers: ['Acknowledgment', 'to be heard'] };
check('text: case/space-insensitive match', e.textMatches(tSlide, '  ACKNOWLEDGMENT '));
check('text: multi-word answer', e.textMatches(tSlide, 'To  Be Heard'));
check('text: wrong answer rejected', !e.textMatches(tSlide, 'policy'));

// ── Drag-drop grading ─────────────────────────────────────────────────────────
const dSlide = { items: [
  { id: 'a', target: 't1' }, { id: 'b', target: 't2' },
] };
check('drag: all correct placements', e.dragIsCorrect(dSlide, { a: 't1', b: 't2' }));
check('drag: one wrong target fails', !e.dragIsCorrect(dSlide, { a: 't2', b: 't2' }));
check('drag: unplaced item fails', !e.dragIsCorrect(dSlide, { a: 't1' }));
check('drag: no items is not correct', !e.dragIsCorrect({ items: [] }, {}));

// ── applyGrade attempt flow ───────────────────────────────────────────────────
e.quiz = { answers: {}, attempts: {} };
e.current = { id: 'qa', layers: [] };
const cardStub = { querySelectorAll: () => [] };
const r1 = e.applyGrade({ id: 'qa', attempts: 2, points: 10 }, false, { chosen: 'x' }, cardStub);
check('grade: first wrong try not locked', r1.outOfTries === false && !e.quiz.answers.qa);
const r2 = e.applyGrade({ id: 'qa', attempts: 2, points: 10 }, true, { chosen: 'y' }, cardStub);
check('grade: correct on retry records points', r2.correct && e.quiz.answers.qa.points === 10);

console.log(results.join('\n'));
if (results.some(r => r.startsWith('✗'))) process.exit(1);
