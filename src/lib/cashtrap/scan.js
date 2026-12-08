import 'server-only';
import { analyze } from './strategy/engine.js';
import { capturedBrokerList } from './strategy/broker-snapshot.js';

const STEP = 300;
const WATCH_WINDOWS = 3;
const BASKET_SIZE = 10;
const HISTORY = 288;
const CONCURRENCY = 8;
const SCAN_TIMEOUT_MS = 16_000;
const PAIR_TIMEOUT_MS = 5_500;
const FIXED = new Set(capturedBrokerList.pairs.map(row => row.pair));
const NY_CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
// Only public reference candles are shared. User catalogs, payout reports and entitlements stay outside this cache.
const marketCache = new Map();
let providerRetryAt = 0;
const utc = () => Math.floor(Date.now() / 1000);
const windowOf = time => Math.floor(time / STEP) * STEP;

export function fxOpen(seconds) {
  const parts = Object.fromEntries(NY_CLOCK.formatToParts(new Date(seconds * 1000)).map(p => [p.type, p.value]));
  return parts.weekday !== 'Sat' && !(parts.weekday === 'Fri' && +parts.hour >= 17) &&
    !(parts.weekday === 'Sun' && +parts.hour < 17);
}

export function resolveBrokerCatalog(linked, now = Date.now()) {
  if (linked == null) {
    return { source:'captured', observedAt:capturedBrokerList.observedAt, pairs:capturedBrokerList.pairs.map(row => ({...row})) };
  }
  if (!Number.isSafeInteger(linked.observedAt) || linked.observedAt <= now - 25_000 || linked.observedAt > now + 2_000 ||
      !Array.isArray(linked.pairs) || linked.pairs.length > 100) {
    throw new RangeError('The linked Market Direct list is invalid or out of date.');
  }
  const pairs = [], seen = new Set();
  for (const row of linked.pairs) {
    if (!row || typeof row.pair !== 'string' || !Number.isFinite(row.payout) || row.payout <= 0 || row.payout > 100) {
      throw new RangeError('Invalid broker payout.');
    }
    if (!FIXED.has(row.pair)) continue;
    if (seen.has(row.pair)) throw new RangeError('Duplicate broker market.');
    seen.add(row.pair);
    pairs.push({pair:row.pair,payout:row.payout});
  }
  return { source:'linked-tab', observedAt:linked.observedAt, pairs };
}

function unavailable(pair, message, status = 'unavailable', barTime = null) {
  return {pair,status,message,barTime,expiresAt:barTime == null ? 0 : barTime + 2*STEP,close:null,bars:[],result:null};
}

function parseRecord(pair, payload, window) {
  if (payload?.symbol !== pair.replace('/', '') || payload.interval !== '5m' ||
      !Array.isArray(payload.bars) || payload.bars.length > HISTORY + 2) {
    return unavailable(pair,'Five-minute candle history is unavailable.');
  }
  const byTime = new Map();
  for (const row of payload.bars) {
    if (row?.isOpen !== false || typeof row.openTime !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.openTime)) continue;
    const time = Date.parse(row.openTime) / 1000;
    if (!Number.isSafeInteger(time) || time <= 0 || time % STEP || time >= window) continue;
    const { open, high, low, close } = row;
    if (![open,high,low,close].every(v => Number.isFinite(v) && v>0) || low>Math.min(open,close) || high<Math.max(open,close)) continue;
    const prior = byTime.get(time);
    if (prior && (prior.open!==open || prior.high!==high || prior.low!==low || prior.close!==close)) {
      return unavailable(pair,'Conflicting candle prices.','stale');
    }
    byTime.set(time,{time,open,high,low,close});
  }
  const bars = [...byTime.values()].sort((a,b) => a.time-b.time).slice(-HISTORY);
  const last = bars.at(-1), barTime = last?.time ?? null;
  if (bars.length<200) return unavailable(pair,'Fewer than 200 confirmed closes.','stale',barTime);
  if (barTime !== window-STEP) return unavailable(pair,'The latest closed candle is late.','stale',barTime);
  const recent = bars.slice(-12);
  if (recent.some((b,i) => i>0 && b.time-recent[i-1].time !== STEP)) return unavailable(pair,'Recent candles have gaps.','stale',barTime);
  if (recent.every(b => b.low===b.high && b.close===last.close)) return unavailable(pair,'No recent price movement.','stale',barTime);
  const result = analyze(bars);
  // The UI can draw and browse a paid scan without downloading strategy implementation or making extra requests.
  const packed = bars.map(b => [b.time,b.open,b.high,b.low,b.close]);
  return {pair,status:'fresh',message:'',barTime,expiresAt:window+STEP,close:last.close,bars:packed,result};
}

async function fetchRecord(pair, window, remainingMs) {
  if (!FIXED.has(pair)) throw new RangeError('Unknown regular broker market.');
  if (Date.now() < providerRetryAt) return unavailable(pair,'Market feed is temporarily rate-limited.');
  if (remainingMs <= 0) return unavailable(pair,'Scan deadline reached.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(remainingMs,PAIR_TIMEOUT_MS));
  try {
    const url = 'https://biquote.io/api/' + pair.replace('/', '') + '/ohlc?interval=5m&limit=' + HISTORY;
    const response = await fetch(url,{signal:controller.signal,cache:'no-store',redirect:'error',headers:{Accept:'application/json'}});
    if (!response.ok) {
      if (response.status === 429 || (response.status === 503 && response.headers.has('Retry-After'))) {
        const retry = response.headers.get('Retry-After');
        const retryAt = Number(retry)>0 ? Date.now()+Number(retry)*1000 : Date.parse(retry);
        providerRetryAt = Math.max(providerRetryAt,Number.isFinite(retryAt) ? retryAt : Date.now()+60_000);
      }
      return unavailable(pair,response.status === 429 ? 'Market feed rate limit reached.' : 'Market feed unavailable.');
    }
    return parseRecord(pair,await response.json(),window);
  } catch {
    return unavailable(pair,controller.signal.aborted ? 'Market feed request timed out.' : 'Market feed is unavailable.');
  } finally {
    clearTimeout(timeout);
  }
}

function readCached(pair, window, deadline) {
  const previous = marketCache.get(pair);
  if (previous?.window === window && Date.now() < previous.validUntil) return previous.data;
  const entry = {window,validUntil:(window+STEP)*1000,data:null};
  // Store the promise immediately so concurrent members can await the same public market request.
  entry.data = fetchRecord(pair,window,deadline-Date.now()).then(row => {
    if (row.status !== 'fresh') entry.validUntil = Math.min(entry.validUntil,Date.now()+4_000);
    return row;
  });
  marketCache.set(pair,entry);
  return entry.data;
}

// Reuse a chart request already in flight or resolved, without starting a full history fetch.
export async function getCachedMarketCandle(pair, window) {
  const cached = marketCache.get(pair);
  if (cached?.window !== window || Date.now() >= cached.validUntil) return null;
  const row = await cached.data;
  return row.status === 'fresh' && row.barTime === window-STEP ? row.bars.at(-1) : null;
}

async function collect(pairs, window) {
  if (!fxOpen(window)) return pairs.map(({pair,payout}) => ({...unavailable(pair,'The forex session is closed.','stale'),payout}));
  const records = new Array(pairs.length);
  const deadline = Date.now()+SCAN_TIMEOUT_MS;
  let cursor=0;
  async function worker() {
    while (cursor < pairs.length) {
      const index=cursor++;
      const {pair,payout}=pairs[index];
      const row = await readCached(pair,window,deadline);
      records[index] = {...row,payout};
    }
  }
  await Promise.all(Array.from({length:Math.min(CONCURRENCY,pairs.length)},worker));
  return records;
}

const directional = row => row.status === 'fresh' && (row.result?.direction === 'UP' || row.result?.direction === 'DOWN');
function watchDistance(row) {
  return row.result.watch?.[0]?.distanceAtr ?? Infinity;
}
function alignedFlow(row) {
  return row.result.lean !== 'WAIT' && row.result.confirmations[0].vote === row.result.lean;
}
function rank(a,b) {
  return Number(directional(b))-Number(directional(a)) || b.result.score-a.result.score ||
    watchDistance(a)-watchDistance(b) || Number(alignedFlow(b))-Number(alignedFlow(a)) || a.pair.localeCompare(b.pair);
}

function response(records, scannedCount, window, purchaseWindow, broker, asOf) {
  return {source:'biquote',window,purchaseWindow,asOf,expiresAt:window+STEP,watchExpiresAt:purchaseWindow+WATCH_WINDOWS*STEP,
    scannedCount,freshCount:records.filter(r=>r.status==='fresh').length,qualifiedCount:records.filter(directional).length,
    broker:{source:broker.source,observedAt:broker.observedAt},records};
}

export function normalizeMarketPair(value) {
  if (typeof value !== 'string' || value.length > 16) return null;
  const match = /^([a-z]{3})[ /-]?([a-z]{3})$/i.exec(value.trim());
  if (!match) return null;
  const pair = (match[1] + '/' + match[2]).toUpperCase();
  return FIXED.has(pair) ? pair : null;
}

export async function readMarketPair(pair) {
  const instrument = capturedBrokerList.pairs.find(row => row.pair === pair);
  if (!instrument) throw new RangeError('Unknown regular broker market.');
  const window = windowOf(utc());
  const [record] = await collect([instrument], window);
  const asOf = utc();
  if (windowOf(asOf) !== window || record.status !== 'fresh') return null;
  return response([record], 1, window, window, { source: 'captured', observedAt: capturedBrokerList.observedAt }, asOf);
}

export async function scanMarket({broker} = {}) {
  const catalog=resolveBrokerCatalog(broker);
  const window=windowOf(utc());
  const records=await collect(catalog.pairs,window);
  const asOf=utc();
  // A scan straddling a UTC boundary cannot be sold as a scan of the new window.
  const ranked=windowOf(asOf)===window ? records.filter(row=>row.status==='fresh').sort(rank).slice(0,BASKET_SIZE) : [];
  return response(ranked,records.length,window,window,catalog,asOf);
}

export async function refreshMarketWatch(initial) {
  const now=utc(), window=windowOf(now), purchaseWindow=initial?.purchaseWindow ?? initial?.window;
  const records=initial?.records;
  if (!Number.isSafeInteger(purchaseWindow) || purchaseWindow%STEP || purchaseWindow>window || purchaseWindow<=0 ||
      initial.watchExpiresAt!==purchaseWindow+WATCH_WINDOWS*STEP || now>=initial.watchExpiresAt ||
      !initial.broker || !['captured','linked-tab'].includes(initial.broker.source) || !Number.isSafeInteger(initial.broker.observedAt) ||
      !Array.isArray(records) || !records.length || records.length>BASKET_SIZE ||
      new Set(records.map(r=>r?.pair)).size!==records.length || !records.every(r=>FIXED.has(r?.pair) && Number.isFinite(r.payout) && r.payout>0 && r.payout<=100)) {
    throw new RangeError('The purchased watch is invalid or expired.');
  }
  const rows=await collect(records,window);
  const asOf=utc();
  if (asOf>=initial.watchExpiresAt) throw new RangeError('The purchased watch expired.');
  // Retain every purchased slot even when a feed drops out or the window expires in transit.
  const pinned=windowOf(asOf)===window ? rows : records.map(({pair,payout})=>({...unavailable(pair,'Candle window expired.','stale'),payout}));
  return response(pinned,records.length,window,purchaseWindow,initial.broker,asOf);
}
