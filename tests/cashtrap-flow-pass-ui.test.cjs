const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function scanner(initial) {
  let now = Date.UTC(2026, 11, 10, 2);
  let access = { ...initial };
  const nodes = new Map(), requests = [], strengthChecks = [];
  class Clock extends Date {
    constructor(value) { super(value ?? now); }
    static now() { return now; }
  }
  function node(id) {
    if (!nodes.has(id)) {
      const classes = new Set();
      nodes.set(id, {
        id, textContent: '', innerHTML: '', value: '', hidden: false, disabled: false, dataset: {},
        classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle() {} },
        setAttribute() {}, removeAttribute() {}, addEventListener() {}, replaceChildren() {},
        contains: () => false, closest: () => node(id + '-parent'),
        querySelector: s => node(id + s), querySelectorAll: () => [],
        focus() {}, blur() {}, scrollIntoView() {},
      });
    }
    return nodes.get(id);
  }
  const storage = () => {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) };
  };
  const sandbox = {
    Date: Clock, Intl, URL, URLSearchParams, Response, AbortController,
    AbortSignal: { timeout: () => undefined }, crypto: { randomUUID: () => '110a0522-7aee-4da8-9208-5ebfc02929f0' },
    sessionStorage: storage(), localStorage: storage(), location: { origin: 'https://weare1mission.com' },
    document: { hidden: false, body: node('body'), activeElement: null,
      getElementById: node, querySelector: node, querySelectorAll: () => [], addEventListener() {} },
    window: { addEventListener() {}, dispatchEvent() {} }, parent: { dispatchEvent() {}, postMessage() {} },
    Event: class {}, Option: class {}, matchMedia: () => ({ matches: false }),
    setTimeout: () => 1, clearTimeout() {}, setInterval() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    createChart: () => ({ setData() {}, setLive() {}, zoom() {}, reset() {}, setOverlays() {} }),
    createWatchLive: () => ({ start() {}, stop() {} }),
    createStrengthMeter: () => ({ sync: (pair,end) => strengthChecks.push({ pair,end }), rowNote: () => '' }),
    createBrokerBook: () => ({ linked: () => false, rate: () => 90, observedAt: () => now, symbols: () => [], reason: () => '', request() {} }),
    capturedBrokerList: { pairs: [{ pair: 'USD/JPY' }] },
    formatPrice: v => String(v ?? '—'), formatMove: String,
    rowWatches: () => '', watchNarrative: () => '', paintWatchPlans() {}, moveWatchPrices() {},
    trapIcon: () => '', flags: () => '', currencyName: x => x, icon: () => '', wireIcons() {},
    async fetch(url, opts = {}) {
      const method = opts.method ?? 'GET';
      requests.push({ url, method });
      if (url === '/api/cashtrap/pass') {
        if (method === 'POST') access = { active: true, included: false, remaining: 1800 };
        const serverNow = Math.floor(now / 1000);
        return Response.json({ ...access, serverNow, expiresAt: access.active ? serverNow + access.remaining : null });
      }
      if (url === '/api/credits') return Response.json({ balance: 0 });
      if (url === '/api/cashtrap/scan') return Response.json({ error: 'market_unavailable' }, { status: 503 });
      if (url.startsWith('/api/cashtrap/watch')) return Response.json({}, { status: 404 });
      throw new Error('Unexpected request: ' + method + ' ' + url);
    },
  };
  const source = readFileSync(path.join(__dirname, '../public/cashtrap/app.js'), 'utf8').replace(/^import .*;\n/gm, '');
  vm.runInNewContext(source + '\nglobalThis.controls = { tick, checkPass };', sandbox);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { nodes, requests, strengthChecks, settle, node,
    access: value => { access = value; },
    tick: async seconds => { now += seconds * 1000; sandbox.controls.tick(); await settle(); },
    check: async () => { await sandbox.controls.checkPass(); await settle(); },
  };
}

test('FLOW Pass opens Cashtrap without a paid unlock or a thirty-minute countdown', async () => {
  const h = scanner({ active: true, included: true, remaining: 31 * 86400 });
  await h.settle();
  assert.equal(h.node('modeName').textContent, 'Included with FLOW Pass');
  assert.equal(h.node('signalWindow').textContent, 'Unlimited Cashtrap usage included');
  assert.equal(h.node('unlockBtn').hidden, true);
  assert.equal(h.node('scanBtn').hidden, false);
  assert.equal(h.node('marketFinder').hidden, false);
  assert.ok(h.strengthChecks.at(-1).end > 0);
  await h.node('unlockBtn').onclick();
  await h.node('scanBtn').onclick();
  await h.tick(1801);
  assert.equal(h.node('modeName').textContent, 'Included with FLOW Pass');
  assert.equal(h.node('unlockBtn').hidden, true);
  assert.ok(h.requests.some(r => r.url === '/api/cashtrap/scan'));
  assert.equal(h.requests.filter(r => r.url === '/api/cashtrap/pass' && r.method === 'POST').length, 0);
});

test('subscription access is rechecked and its end never automatically purchases credits', async () => {
  const h = scanner({ active: true, included: true, remaining: 86400 });
  await h.settle();
  h.access({ active: false, included: false });
  await h.tick(61);
  assert.equal(h.node('unlockBtn').hidden, false);
  assert.equal(h.node('scanBtn').hidden, true);
  assert.equal(h.node('marketFinder').hidden, true);
  assert.match(h.node('feedbackText').textContent, /FLOW Pass access has ended/);
  assert.equal(h.strengthChecks.at(-1).end, 0);
  assert.equal(h.requests.filter(r => r.method === 'POST').length, 0);
});

test('members without FLOW Pass still explicitly unlock a ten-credit timed pass', async () => {
  const h = scanner({ active: false, included: false });
  await h.settle();
  assert.equal(h.node('unlockBtn').hidden, false);
  assert.equal(h.node('unlockBtnspan').textContent, 'Unlock · 10 credits');
  assert.equal(h.node('scanBtn').hidden, true);
  assert.equal(h.requests.filter(r => r.method === 'POST').length, 0);
  await h.node('unlockBtn').onclick();
  assert.equal(h.node('modeName').textContent, 'Pass · 30:00 left');
  assert.equal(h.node('scanBtn').hidden, false);
  assert.equal(h.requests.filter(r => r.url === '/api/cashtrap/pass' && r.method === 'POST').length, 1);
});
