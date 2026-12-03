const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

// Evaluate the real component/hook bodies with deterministic hooks and network completion.
// This exercises user-visible state and event behavior without adding a DOM dependency.
function runtime() {
  const slots = []; let cursor = 0; const pending = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, update => { slots[index].value = typeof update === 'function' ? update(slots[index].value) : update; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: { current: initial } };
      return slots[index].value;
    },
    useCallback(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].dependencies, dependencies)) slots[index] = { value: callback, dependencies };
      return slots[index].value;
    },
    useEffect(effect, dependencies) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].dependencies, dependencies)) {
        const previous = slots[index];
        slots[index] = { dependencies, cleanup: previous?.cleanup };
        pending.push(() => { slots[index].cleanup?.(); slots[index].cleanup = effect(); });
      }
    },
  };
  return {
    react,
    render(fn) { cursor = 0; return fn(); },
    effects() { while (pending.length) pending.shift()(); },
    cleanup() { for (const slot of slots) slot.cleanup?.(); },
  };
}
function surface() {
  const listeners = new Map();
  return {
    addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); },
    removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
    emit(name) { for (const callback of listeners.get(name) ?? []) callback(); },
    visibilityState: 'visible',
    location: { search: '', href: 'https://weare1mission.com/academy' },
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
  };
}
function load(relative, mocks, globals = {}, suffix = '') {
  const source = readFileSync(join(__dirname, '..', relative), 'utf8') + suffix;
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', ...Object.keys(globals), compiled)(name => {
    if (name.endsWith('.css')) return {};
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, module, module.exports, ...Object.values(globals));
  return module.exports;
}
async function flush() { for (let index = 0; index < 30; index++) await Promise.resolve(); }
function summary(practiced = false, unlocked = false) {
  return { authenticated: true, membershipActive: true, foundation: { lesson: { watched: false, practiced, watchedSeconds: 0, duration: 120, resumePosition: 0 } }, foundationCompletedCount: 0, foundationTotal: 8, advancedUnlocked: unlocked, advanced: {} };
}
function response(data, status = 200) { return { status, ok: status >= 200 && status < 300, json: async () => data }; }
function hookHarness() {
  const hooks = runtime(), window = surface(), document = surface(), requests = []; let now = 0;
  const fetch = (url, options = {}) => new Promise(resolve => requests.push({ url, options, resolve }));
  const exported = load('src/components/academy/useAcademyLearning.ts', { react: hooks.react }, { fetch, window, document, Date: { now: () => now } });
  const render = () => hooks.render(exported.useAcademyLearning);
  let api = render(); hooks.effects();
  return { requests, window, document, render, hooks, setTime(value) { now = value; },
    async ready(data = summary()) { await flush(); requests[0].resolve(response(data)); await flush(); api = render(); return api; },
  };
}

test('a progress refresh cannot overtake a queued successful practice save', async () => {
  const h = hookHarness(); const api = await h.ready();
  const refresh = api.refresh(); api.practice('lesson', 'b'); await flush();
  assert.equal(h.requests.length, 2, 'the read is in flight; the later write is not sent early');
  h.requests[1].resolve(response(summary(false))); await refresh; await flush();
  assert.equal(h.requests.length, 3);
  assert.equal(JSON.parse(h.requests[2].options.body).action, 'practice');
  h.requests[2].resolve(response(summary(true))); await flush();
  assert.equal(h.render().learning.foundation.lesson.practiced, true);
});

test('confirmed write denial clears access immediately and discards queued work from the old access state', async () => {
  const h = hookHarness(); const api = await h.ready(summary(true, true));
  api.practice('lesson', 'b'); api.practice('lesson', 'b'); await flush();
  h.requests[1].resolve({ status: 401, ok: false, json: async () => { throw new Error('non-JSON sign-in page'); } }); await flush();
  const denied = h.render();
  assert.equal(denied.learning, null); assert.equal(denied.loading, true);
  assert.equal(h.requests.filter(item => item.options.method === 'POST').length, 1);
  assert.equal(h.requests.length, 3, 'access is rechecked after the denial');
  h.requests[2].resolve(response({ error: 'unauthorized' }, 401)); await flush();
  assert.equal(h.render().learning, null); assert.equal(h.render().loading, false);
});

test('transient progress failures preserve previously verified progress and allow retry', async () => {
  const h = hookHarness(); const api = await h.ready(summary(true, true));
  const refresh = api.refresh(); await flush(); h.requests[1].resolve(response({}, 503)); await refresh;
  assert.equal(h.render().learning.advancedUnlocked, true);
  assert.equal(h.render().learning.foundation.lesson.practiced, true);
  assert.match(h.render().error, /could not load/);
  const retry = h.render().refresh(); await flush(); h.requests[2].resolve(response(summary(true, true))); await retry;
  assert.equal(h.render().error, '');
});

test('returning to the page rechecks access and confirmed read denial clears it', async () => {
  const h = hookHarness(); await h.ready(summary(true, true));
  h.window.emit('focus'); await flush(); h.requests[1].resolve(response({}, 403)); await flush();
  assert.equal(h.render().learning, null); assert.equal(h.render().loading, false);
  h.hooks.cleanup(); const count = h.requests.length; h.window.emit('focus'); await flush(); assert.equal(h.requests.length, count);
});

test('seek ends the prior watch baseline and pause closes the new session with keepalive', async () => {
  const h = hookHarness(); const api = await h.ready();
  api.activity('lesson', { position: 0, playing: true }); await flush();
  assert.equal(JSON.parse(h.requests[1].options.body).action, 'watch-start');
  h.requests[1].resolve(response({ ...summary(), sessionId: 'first' })); await flush();
  h.setTime(8000); api.activity('lesson', { position: 8, playing: true }); await flush();
  assert.equal(JSON.parse(h.requests[2].options.body).action, 'watch-heartbeat'); h.requests[2].resolve(response(summary())); await flush();
  h.setTime(9000); api.activity('lesson', { position: 60, playing: true, seeking: true }); await flush();
  assert.deepEqual(JSON.parse(h.requests[3].options.body), { action: 'watch-end', lessonId: 'lesson', sessionId: 'first', position: 8, playing: false });
  h.requests[3].resolve(response(summary())); await flush();
  assert.deepEqual(JSON.parse(h.requests[4].options.body), { action: 'watch-start', lessonId: 'lesson', position: 60 });
  h.requests[4].resolve(response({ ...summary(), sessionId: 'second' })); await flush();
  h.setTime(10000); api.activity('lesson', { position: 61, playing: false }); await flush();
  assert.deepEqual(JSON.parse(h.requests[5].options.body), { action: 'watch-end', lessonId: 'lesson', sessionId: 'second', position: 61, playing: false });
  assert.equal(h.requests[5].options.keepalive, true); h.requests[5].resolve(response(summary())); await flush();
});

const jsx = { jsx: (type, props, key) => ({ type, props: props || {}, key }), jsxs: (type, props, key) => ({ type, props: props || {}, key }) };
function find(tree, predicate) {
  if (tree === null || tree === undefined || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(value => find(value, predicate));
  return [...(predicate(tree) ? [tree] : []), ...find(tree.props?.children, predicate)];
}
const icons = new Proxy({}, { get: (_, key) => String(key) });
const lesson = { id: 'lesson', number: 1, title: 'Gold', subtitle: 'Read it', description: 'Study', level: 'Foundation', scenes: [], objectives: [], takeaways: [], sources: [], practice: 'Practice' };
const film = { lessonId: 'lesson', duration: 120, src: '/film.mp4', chapters: [], aspectRatio: '16/9' };
const emptyLesson = { position: 0, watched: false, practiced: false };
const savedProgress = { lastLessonId: 'lesson', lessons: { lesson: { ...emptyLesson, position: 80 } } };

test('foundation waits for the initial account check, then keeps guest practice public and remounts verified resume', () => {
  const hooks = runtime(), window = surface();
  const learning = { learning: null, loading: true, error: '', refresh() {}, activity() {}, practice() {} };
  const mocks = {
    react: hooks.react, 'react/jsx-runtime': jsx, 'next/link': { default: 'Link' }, 'lucide-react': icons,
    '@/lib/training/academy': { academyMedia: [film], academyTime: String },
    '@/lib/training/academy-experience': { academyExperience: { lesson: {} }, academyPhases: [{ id: 'one', title: 'Foundation', description: '', lessonIds: ['lesson'] }] },
    '@/lib/training/academy-progress': { EMPTY_LESSON: emptyLesson, EMPTY_PROGRESS: { lastLessonId: 'lesson', lessons: {} }, STORAGE_KEY: 'progress', readAcademyProgress: () => structuredClone(savedProgress), serializeAcademyProgress: JSON.stringify, mergeLessonProgress: (value, id, update) => ({ ...value, lessons: { ...value.lessons, [id]: { ...value.lessons[id], ...update } } }) },
    './AcademyPractice': { AcademyPractice: 'AcademyPractice' }, './LessonFilm': { LessonFilm: 'LessonFilm' }, './AcademyLevels': { AcademyLevels: 'AcademyLevels' }, './useAcademyLearning': { useAcademyLearning: () => learning },
  };
  const { TradingAcademy } = load('src/components/academy/TradingAcademy.tsx', mocks, { window, localStorage: { setItem() {} } });
  const render = () => hooks.render(() => TradingAcademy({ lessons: [lesson], practiceChecks: [] }));
  render(); hooks.effects(); let tree = render();
  assert.equal(find(tree, item => item.type === 'AcademyPractice').length, 0);
  assert.equal(find(tree, item => item.type === 'LessonFilm').length, 0);
  learning.loading = false; tree = render();
  assert.equal(find(tree, item => item.type === 'AcademyPractice').length, 1, 'a signed-out learner can practice');
  const guestFilm = find(tree, item => item.type === 'LessonFilm')[0]; assert.equal(guestFilm.props.progress.position, 80);
  learning.learning = summary(); tree = render();
  const accountFilm = find(tree, item => item.type === 'LessonFilm')[0];
  assert.equal(accountFilm.props.progress.position, 0, 'the account resumes missing verified coverage');
  assert.notEqual(accountFilm.key, guestFilm.key, 'metadata resume is reinitialized when verified progress becomes available');
});

const moduleFixture = {
  id: 'market-structure', number: 3, title: 'Structure', subtitle: 'Read the chart', description: 'Study structure', objectives: ['Observe'],
  chapters: [{ id: 'chapter', title: 'Context', narration: 'Observe the chart.', keyPoints: ['Observe'], visual: { type: 'structure', labels: ['Level'] } }],
  questions: [{ id: 'q1', prompt: 'Question?', options: ['One', 'Two', 'Three'] }],
  assignment: { title: 'Fieldwork', prompt: 'Write your review', deliverables: ['Chart'], rubric: ['Clear'] },
  replay: { title: 'Decide', brief: 'Observe', candles: [{ open: 1, high: 3, low: 0, close: 2 }], levels: [], options: ['Wait', 'Enter'] }, sources: [], media: null,
};

test('saved fieldwork is restored and a denied advanced save immediately notifies the access owner', async () => {
  const hooks = runtime(), requests = []; let denied = 0, saved = 0;
  const savedText = 'This saved fieldwork documents the original chart, the rule and the numerical risk calculation before the outcome was revealed. '.repeat(2);
  const mocks = {
    react: hooks.react, 'react/jsx-runtime': jsx, 'next/link': { default: 'Link' }, 'lucide-react': icons,
    '@/lib/training/advanced-catalog': { advancedCatalog: [{ id: moduleFixture.id }] },
    './AcademyLevels': { AcademyLevels: 'AcademyLevels' }, './AdvancedChart': { AdvancedChart: 'AdvancedChart' }, './AdvancedRiskLab': { AdvancedRiskLab: 'AdvancedRiskLab' }, './LessonFilm': { LessonFilm: 'LessonFilm' }, './useAcademyLearning': {},
  };
  const fetch = (url, options) => new Promise(resolve => requests.push({ url, options, resolve }));
  const exported = load('src/components/academy/AdvancedAcademy.tsx', mocks, { fetch, localStorage: { getItem() { return null; } } }, '\nexport { ModuleWorkspace as ReviewModuleWorkspace };');
  const render = () => hooks.render(() => exported.ReviewModuleWorkspace({ initial: { module: moduleFixture, progress: { assignmentText: savedText } }, onSaved() { saved++; }, onAccessDenied() { denied++; }, onNext() {} }));
  let tree = render(); hooks.effects(); tree = render();
  assert.equal(find(tree, item => item.type === 'textarea')[0].props.value, savedText);
  const save = find(tree, item => item.type === 'button' && typeof item.props.onClick === 'function' && Array.isArray(item.props.children) && item.props.children.includes('Save fieldwork'))[0];
  assert.ok(save); const action = save.props.onClick(); await flush();
  requests[0].resolve({ status: 403, ok: false, json: async () => { throw new Error('not JSON'); } }); await action;
  assert.equal(denied, 1); assert.equal(saved, 0);
});
