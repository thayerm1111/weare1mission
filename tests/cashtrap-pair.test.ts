import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import type { CashtrapScan } from "../src/lib/cashtrap/scan";

function harness() {
  let now = Date.UTC(2026, 11, 8, 5, 2, 0);
  let authenticated = true, passExpiresAt = now / 1000 + 1800, stale = false, delayMs = 0;
  const calls: string[] = [];
  class Clock extends Date {
    constructor(value?: number | string) { super(value ?? now); }
    static now() { return now; }
  }
  async function quotes(input: string) {
    const url = new URL(input);
    assert.equal(url.origin, "https://biquote.io");
    const compact = url.pathname.split("/")[2];
    calls.push(compact);
    const bucket = Math.floor(now / 300000) * 300;
    const bars = Array.from({length:288}, (_,i) => {
      const open=160+Math.sin(i/6)*.22, close=open+Math.cos(i/4)*.035;
      return { open,close,high: Math.max(open,close)+.03,low: Math.min(open,close)-.03,
        isOpen:false,openTime:new Date((bucket-(288-i+(stale?1:0))*300)*1000).toISOString() };
    });
    now += delayMs;
    return Response.json({symbol:compact,interval:"5m",bars});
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
    activePass:async()=>now/1000<passExpiresAt ? {expiresAt:passExpiresAt} : null,
  };
  const { GET } = load<{GET:(r: Request)=>Promise<Response>}>("../src/app/api/cashtrap/pair/route.ts",{
    "@/app/api/stream/http":{respond},"@/lib/cashtrap/purchase":purchase,"@/lib/cashtrap/scan":market,
  });
  return {
    get:(q="symbol=USDJPY")=>GET(new Request("https://weare1mission.com/api/cashtrap/pair?"+q)),
    market, calls, advance:(s:number)=>{now+=s*1000;}, expiring:()=>{passExpiresAt=now/1000+1;delayMs=2000;},
    close:()=>{now=Date.UTC(2026,11,12,12);passExpiresAt=now/1000+1800;}, stale:()=>{stale=true;},
    signedOut:()=>{authenticated=false;},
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
