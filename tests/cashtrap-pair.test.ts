import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import type { CashtrapScan } from "../src/lib/cashtrap/scan";

function harness() {
  let now = Date.UTC(2026, 11, 8, 5, 2, 0);
  let authenticated = true, passExpiresAt = now / 1000 + 1800, stale = false, delayMs = 0;
  let included = false;
  const calls: string[] = [], limits: number[] = [];
  let strengthMoves: Record<string,number> | null = null;
  let missing: string[] = [], throttled = false;
  class Clock extends Date {
    constructor(value?: number | string) { super(value ?? now); }
    static now() { return now; }
  }
  async function quotes(input: string) {
    const url = new URL(input);
    assert.equal(url.origin, "https://biquote.io");
    const compact = url.pathname.split("/")[2];
    calls.push(compact);
    const limit = Number(url.searchParams.get("limit"));
    limits.push(limit);
    if (limit === 3 && throttled) return new Response(null,{status:429,headers:{"Retry-After":"60"}});
    if (missing.some(part => compact.includes(part))) return new Response(null,{status:503});
    const bucket = Math.floor(now / 300000) * 300;
    const bars = Array.from({length:288}, (_,i) => {
      const open=160+Math.sin(i/6)*.22;
      const close=strengthMoves && i===287
        ? open*Math.exp(((strengthMoves[compact.slice(0,3)]??0)-(strengthMoves[compact.slice(3)]??0))/1000)
        : open+Math.cos(i/4)*.035;
      return { open,close,high: Math.max(open,close)+.03,low: Math.min(open,close)-.03,
        isOpen:false,openTime:new Date((bucket-(288-i+(stale?1:0))*300)*1000).toISOString() };
    });
    now += delayMs;
    return Response.json({symbol:compact,interval:"5m",bars:bars.slice(-limit)});
  }
  function load<T>(relative: string, deps: Record<string,unknown>): T {
    const src = readFileSync(new URL(relative,import.meta.url),"utf8");
    const js = ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
    const module={exports:{}};
    vm.runInNewContext(js,{module,exports:module.exports,URL,Date:Clock,RangeError,AbortController,setTimeout,clearTimeout,fetch:quotes,
      require:(k:string)=>{assert.ok(k in deps,k);return deps[k];}});
    return module.exports as T;
  }
  const broker = load("../src/lib/cashtrap/strategy/broker-snapshot.js",{});
  const strategy = load("../src/lib/cashtrap/strategy/engine.js",{});
  const market = load<typeof import("../src/lib/cashtrap/scan")>("../src/lib/cashtrap/scan.js",{
    "server-only":{}, "./strategy/broker-snapshot.js":broker, "./strategy/engine.js":strategy,
  });
  function respond(data: object,status=200) {
    return Response.json(data,{status,headers:{"cache-control":"private, no-store"}});
  }
  // The lookup has no wallet or persisted watch dependency.
  const purchase = {
    scanMember:async()=>authenticated ? {db:{},userId:"member"} : {denied:respond({},401)},
    activePass:async()=>now/1000<passExpiresAt ? {expiresAt:passExpiresAt,included} : null,
  };
  const { GET } = load<{GET:(r: Request)=>Promise<Response>}>("../src/app/api/cashtrap/pair/route.ts",{
    "@/app/api/stream/http":{respond},"@/lib/cashtrap/purchase":purchase,"@/lib/cashtrap/scan":market,
  });
  const strength = load<typeof import("../src/lib/cashtrap/strength")>("../src/lib/cashtrap/strength.js",{
    "server-only":{},"./strategy/broker-snapshot.js":broker,"./scan.js":market,
  });
  const { GET: strengthGet } = load<{GET:(r:Request)=>Promise<Response>}>("../src/app/api/cashtrap/strength/route.ts",{
    "@/app/api/stream/http":{respond},"@/lib/cashtrap/purchase":purchase,"@/lib/cashtrap/strength":strength,
  });
  return {
    strength:(q="")=>strengthGet(new Request("https://weare1mission.com/api/cashtrap/strength"+q)),
    moves:(values:Record<string,number>)=>{strengthMoves=values;}, drop:(parts:string[])=>{missing=parts;}, throttle:()=>{throttled=true;},
    limits, get:(q="symbol=USDJPY")=>GET(new Request("https://weare1mission.com/api/cashtrap/pair?"+q)),
    market, calls, advance:(s:number)=>{now+=s*1000;}, expiring:()=>{passExpiresAt=now/1000+1;delayMs=2000;},
    close:()=>{now=Date.UTC(2026,11,12,12);passExpiresAt=now/1000+1800;}, stale:()=>{stale=true;},
    signedOut:()=>{authenticated=false;},
    flowPass:()=>{included=true;passExpiresAt=now/1000+86_400;},
  };
}

test("a direct lookup requests only the typed broker pair, yielding its own candles, checks and levels", async()=>{
  const h=harness();
  const res=await h.get("symbol=usd%2Fjpy");
  assert.equal(res.status,200);
  assert.match(res.headers.get("cache-control")!,/no-store/);
  const answer=await res.json();
  const scan:CashtrapScan=answer.scan;
  assert.equal(answer.symbol,"USD/JPY");assert.equal(answer.cost,0);assert.equal(scan.scannedCount,1);
  assert.deepEqual(h.calls,["USDJPY"]);
  assert.equal(scan.expiresAt,scan.watchExpiresAt);assert.equal(scan.records.length,1);
  const row=scan.records[0];assert.equal(row.pair,"USD/JPY");assert.equal(row.bars.length,288);
  assert.equal(row.result?.confirmations.length,6);
  assert.ok(row.result && (Number.isFinite(row.result.entry) || row.result.watch.some(w=>Number.isFinite(w.level))));
  await h.get("symbol=USD-JPY");assert.deepEqual(h.calls,["USDJPY"]);
  for(const input of ["symbol=XAUUSD","symbol=USDJPYOTC","symbol=BTCUSD","symbol=EURJPY&symbol=USDJPY","symbol=USDJPY&payout=100","symbol=","symbol=USDJPY%2Fextra",""]) {
    assert.equal((await h.get(input)).status,400,input);
  }
  assert.equal(h.calls.length,1);
});

test("FLOW Pass access includes direct chart search and currency strength beyond thirty minutes",async()=>{
  const h=harness();h.flowPass();h.advance(1801);
  const pair=await h.get(), strength=await h.strength();
  assert.equal(pair.status,200);assert.equal(strength.status,200);
  const pairBody=await pair.json(), strengthBody=await strength.json();
  assert.equal(pairBody.accessType,"flow_pass");assert.equal(strengthBody.accessType,"flow_pass");
  assert.equal(pairBody.cost,0);assert.equal(strengthBody.cost,0);
});

test("a lookup fails closed on expiry during fetch, absent pass, stale data and weekend closure",async()=>{
  const closed=harness();closed.close();assert.equal((await closed.get()).status,503);assert.equal(closed.calls.length,0);
  const stale=harness();stale.stale();assert.equal((await stale.get()).status,503);
  const expired=harness();expired.expiring();assert.equal((await expired.get()).status,403);
  assert.equal((await expired.get()).status,403);assert.equal(expired.calls.length,1);
  const denied=harness();denied.signedOut();assert.equal((await denied.get()).status,401);assert.equal(denied.calls.length,0);
});

test("a full scan ranks ten of the verified pool, a pair lookup preserves its order, and existing five-pair watches restore",async()=>{
  const h=harness();
  const scan=await h.market.scanMarket();
  const original=Array.from(scan.records,r=>r.pair);
  assert.equal(scan.scannedCount,25);assert.equal(original.length,10);assert.equal(new Set(original).size,10);assert.equal(h.calls.length,25);
  const smaller=await h.market.scanMarket({broker:{observedAt:scan.asOf*1000,pairs:[{pair:"AUD/CAD",payout:90},{pair:"USD/JPY",payout:78}]}});
  assert.equal(smaller.records.length,2);
  await h.get();assert.equal(h.calls.length,25);
  h.advance(300);
  const watch=await h.market.refreshMarketWatch(scan);
  assert.deepEqual(Array.from(watch.records,r=>r.pair),original);
  assert.equal(h.calls.length,35);
  const old=await h.market.refreshMarketWatch({...scan,records:scan.records.slice(0,5)});
  assert.deepEqual(Array.from(old.records,r=>r.pair),original.slice(0,5));
});

test("currency strength inverts base/quote returns, includes thin crosses, reports ties, and shares light reads across members",async()=>{
  const h=harness();h.moves({USD:1,JPY:-1});
  const [res,other]=await Promise.all([h.strength(),h.strength()]);
  assert.equal(res.status,200);assert.equal(other.status,200);assert.match(res.headers.get("cache-control")!,/no-store/);
  const data:import("../src/lib/cashtrap/strength").CurrencyStrength=await res.json();
  const rows=new Map(data.currencies.map(row=>[row.currency,row]));
  assert.ok(rows.get("USD")!.score!>50);assert.ok(rows.get("JPY")!.score!<50);
  assert.ok(rows.get("SEK")!.score!<50);assert.equal(rows.get("SEK")!.pairs,1);assert.equal(rows.get("SEK")!.availablePairs,1);
  assert.equal(rows.get("CNH")!.score,rows.get("SEK")!.score);
  assert.equal(data.freshCount,25);assert.equal(data.asOf-data.window,120);
  assert.deepEqual(h.limits,Array(25).fill(3));await h.strength();assert.equal(h.calls.length,25);
  const flat=harness();flat.moves({});
  const equal=await (await flat.strength()).json();
  assert.ok(equal.currencies.every((row:{score:number})=>row.score===50));
});

test("partial strength honestly reports missing currencies, withholds insufficient or stale cross-market readings, and enforces pass/expiry",async()=>{
  const h=harness();h.moves({USD:1});h.drop(["JPY","SEK"]);
  const partial=await (await h.strength()).json();
  assert.ok(partial.freshCount>=13 && partial.freshCount<25);
  assert.equal(partial.currencies.find((r:{currency:string})=>r.currency==="JPY").score,null);
  h.drop([]);h.advance(11);await h.strength();assert.equal(h.calls.length,25+25-partial.freshCount);
  const thin=harness();thin.drop(["EUR","USD","JPY","CHF"]);assert.equal((await thin.strength()).status,503);
  const late=harness();late.stale();assert.equal((await late.strength()).status,503);
  const end=harness();end.expiring();assert.equal((await end.strength()).status,403);
  const closed=harness();closed.close();assert.equal((await closed.strength()).status,503);assert.equal(closed.calls.length,0);
  const denied=harness();denied.signedOut();assert.equal((await denied.strength()).status,401);assert.equal(denied.calls.length,0);
  const invalid=harness();assert.equal((await invalid.strength("?pairs=USDJPY")).status,400);assert.equal(invalid.calls.length,0);
  const locked=harness();locked.advance(1801);assert.equal((await locked.strength()).status,403);assert.equal(locked.calls.length,0);
});

test("an existing scan supplies all meter candles, signal results stay identical and a meter-only rate limit never blocks a scan",async()=>{
  const h=harness();
  const before=await h.market.scanMarket();
  const status=await h.strength();assert.equal(status.status,200);assert.equal(h.calls.length,25);
  assert.deepEqual(h.limits,Array(25).fill(288));
  const after=await h.market.scanMarket();assert.deepEqual(after.records,before.records);
  const throttled=harness();throttled.throttle();assert.equal((await throttled.strength()).status,503);
  const same=await throttled.market.scanMarket();assert.deepEqual(JSON.parse(JSON.stringify(same.records)),JSON.parse(JSON.stringify(before.records)));
});
