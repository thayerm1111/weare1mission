import 'server-only';
import { capturedBrokerList } from './strategy/broker-snapshot.js';
import { fxOpen, getCachedMarketCandle } from './scan.js';

const STEP = 300;
const instruments = capturedBrokerList.pairs;
const candleCache = new Map();
let reportCache = null;
let strengthRetryAt = 0;
const utc = () => Math.floor(Date.now() / 1000);
const bucket = seconds => Math.floor(seconds / STEP) * STEP;

function closedCandle(body, pair, window) {
  if (body?.symbol !== pair.replace('/', '') || body.interval !== '5m' ||
      !Array.isArray(body.bars) || body.bars.length > 5) return null;
  const expected = window-STEP;
  let bar = null;
  for (const row of body.bars) {
    if (row?.isOpen !== false || typeof row.openTime !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.openTime) ||
        Date.parse(row.openTime) !== expected*1000) continue;
    const {open,high,low,close} = row;
    if (![open,high,low,close].every(value => Number.isFinite(value) && value > 0) ||
        low > Math.min(open,close) || high < Math.max(open,close)) return null;
    if (bar && (bar[1] !== open || bar[2] !== high || bar[3] !== low || bar[4] !== close)) return null;
    bar = [expected,open,high,low,close];
  }
  return bar;
}

async function readCandle(pair, window, deadline) {
  const cached = candleCache.get(pair);
  if (cached?.[0] === window-STEP) return cached;
  const warm = await getCachedMarketCandle(pair,window);
  if (warm) {
    candleCache.set(pair,warm);
    return warm;
  }
  const remaining = deadline-Date.now();
  if (remaining <= 0 || Date.now() < strengthRetryAt) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(remaining, 5500));
  try {
    const response = await fetch('https://biquote.io/api/'+pair.replace('/','')+'/ohlc?interval=5m&limit=3',
      {signal:controller.signal,cache:'no-store',redirect:'error',headers:{Accept:'application/json'}});
    if (!response.ok) {
      if (response.status === 429 || (response.status === 503 && response.headers.has('Retry-After'))) {
        const retry = response.headers.get('Retry-After');
        const at = Number(retry)>0 ? Date.now()+Number(retry)*1000 : Date.parse(retry);
        strengthRetryAt = Math.max(strengthRetryAt,Number.isFinite(at) ? at : Date.now()+60_000);
      }
      return null;
    }
    const bar = closedCandle(await response.json(), pair, window);
    if (bar) candleCache.set(pair,bar);
    return bar;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function buildReport(window) {
  if (!fxOpen(window)) return null;
  const deadline = Date.now()+16_000;
  const bars = new Map();
  let index = 0;
  async function worker() {
    while (index < instruments.length) {
      const {pair} = instruments[index++];
      const bar = await readCandle(pair, window, deadline);
      if (bar) bars.set(pair,bar);
    }
  }
  await Promise.all(Array.from({length:Math.min(8,instruments.length)},worker));
  const asOf = utc();
  if (bucket(asOf) !== window || bars.size * 2 < instruments.length) return null;

  const totals = new Map();
  for (const {pair} of instruments) {
    const [base,quote] = pair.split('/');
    for (const currency of [base,quote]) {
      if (!totals.has(currency)) totals.set(currency,{currency,sum:0,pairs:0,availablePairs:0});
      totals.get(currency).availablePairs++;
    }
    const bar = bars.get(pair);
    if (!bar) continue;
    const movement = Math.log(bar[4])-Math.log(bar[1]); // log(close/open), inverted for the quote currency
    const baseTotal = totals.get(base), quoteTotal = totals.get(quote);
    baseTotal.sum += movement;
    quoteTotal.sum -= movement;
    baseTotal.pairs++;
    quoteTotal.pairs++;
  }

  const readings = [...totals.values()].map(({currency,sum,pairs,availablePairs}) => ({
    currency,pairs,availablePairs,
    average: pairs >= Math.min(2,availablePairs) && pairs*2 >= availablePairs ? sum/pairs : null,
  }));
  const covered = readings.filter(row => row.average !== null);
  if (covered.length < 3) return null;
  const scale = Math.max(...covered.map(row => Math.abs(row.average)));
  const currencies = readings.map(({currency,pairs,availablePairs,average}) => ({
    currency,pairs,availablePairs,
    score: average === null ? null : scale === 0 ? 50 : Math.round(50 + 50 * (average/scale)),
  })).sort((a,b) => a.currency.localeCompare(b.currency));
  return {window,asOf,expiresAt:window+STEP,interval:'5m',scannedCount:instruments.length,freshCount:bars.size,currencies};
}

// Share only public market readings. Authorization and member expiry are checked per request.
export function readCurrencyStrength() {
  const window = bucket(utc());
  if (reportCache?.window === window && Date.now() < reportCache.validUntil) return reportCache.report;
  const entry = {window,validUntil:(window+STEP)*1000,report:null};
  entry.report = buildReport(window).then(report => {
    if (!report || report.freshCount < instruments.length) entry.validUntil = Math.min(entry.validUntil,Date.now()+10_000);
    return report;
  },error => {
    entry.validUntil = Date.now()+1_000;
    throw error;
  });
  reportCache = entry;
  return entry.report;
}
