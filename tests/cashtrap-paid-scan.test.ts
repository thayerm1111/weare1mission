import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

type Handler = (r: Request) => Promise<Response>;
type Row = Record<string, any>;
const A = "aaaaaaaa-0000-4000-8000-000000000001", B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003", D = "dddddddd-0000-4000-8000-000000000004";
const USER = "33333333-0000-4000-8000-000000000003";
const BASE = "https://weare1mission.com";

function harness({ signed = true, member = true, initialBalance = 24, included = false } = {}) {
  let now = Date.UTC(2026, 11, 8, 5, 2, 17);
  let fresh = true, delay = 0, ledgerUnavailable = false, closed = false;
  let startsAt = 0, endsAt = 0, balance = initialBalance, debits = 0, runs = 0;
  let subscriptionEnd = included ? now / 1000 + 86_400 : 0, entitlementUnavailable = false, revokeDuringScan = false;
  const unlocks = new Map<string, number>(), watches = new Map<string, Row>();
  class Clock extends Date {
    constructor(value?: string | number) { super(value ?? now); }
    static now() { return now; }
  }
  const http = {
    respond: (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } }),
    smallJson: (r: Request) => r.json(),
  };
  const secs = () => Math.floor(now / 1000);
  const iso = (s: number) => new Date(s * 1000).toISOString();
  const currentWindow = () => Math.floor(secs() / 300) * 300;
  const market = {
    scanMarket: async ({ broker }: {broker?: unknown}) => {
      if (broker === "bad") throw new RangeError("invalid");
      runs++;
      const window = currentWindow();
      now += delay * 1000;
      if (revokeDuringScan) subscriptionEnd = 0;
      return { window, purchaseWindow: window, expiresAt: window + 300, watchExpiresAt: window + 900,
        freshCount: fresh ? 1 : 0, broker: { source: "captured", observedAt: now },
        records: fresh ? [{pair: "EUR/USD", payout: 91, result: { direction: "WAIT" }, bars: [[1,2,3,4,5]]}] : [] };
    },
    refreshMarketWatch: async (snapshot: Row) => {
      assert.equal(snapshot.watchExpiresAt, snapshot.window + 900);
      assert.deepEqual(Object.keys(snapshot.records[0]).sort(), ["pair", "payout"]);
      return { ...snapshot, expiresAt: currentWindow() + 300, records: snapshot.records.map((r: Row) => ({...r, result: {direction: "WAIT"}})) };
    },
  };
  const db = {
    async rpc(fn: string, a: Row) {
      assert.equal(a.p_user, USER);
      if (fn === "cashtrap_flow_pass_access") {
        if (entitlementUnavailable) return { error: "offline" };
        return { data: { eligible: subscriptionEnd > secs(), startsAt: secs(), expiresAt: subscriptionEnd } };
      }
      if (fn === "cashtrap_unlock_pass") {
        if (ledgerUnavailable || entitlementUnavailable) return { error: "offline" };
        if (subscriptionEnd > secs()) return {data: {status:"active", included:true, charged:false,
          startsAt:secs(), expiresAt:subscriptionEnd}};
        const prior = unlocks.get(a.p_request);
        if (prior && secs() >= prior) return { data: {status: "expired"} };
        let charged = false;
        if (secs() >= endsAt) {
          if (closed) return {data: {status:"no_market"}};
          if (balance < 10) return {data: {status:"insufficient", balance}};
          charged = true; balance -= 10; debits++; startsAt = secs(); endsAt = startsAt + 1800;
        }
        unlocks.set(a.p_request, endsAt);
        return {data: {status:"active", charged, balance, startsAt, expiresAt: endsAt}};
      }
      const subscription = fn === "cashtrap_save_subscription_scan";
      if (!subscription) assert.equal(fn, "cashtrap_save_pass_scan");
      if (subscription && secs() >= subscriptionEnd) return {data: {status:"subscription_expired"}};
      if (!subscription && (secs() >= endsAt || a.p_pass !== A)) return {data: {status:"pass_expired"}};
      const old = watches.get(a.p_request);
      if (old) return {data: {status:"complete", replayed:true, requestId:a.p_request, snapshot:old.snapshot, watchExpiresAt: Date.parse(old.watch_expires_at)/1000}};
      const watchExpiresAt = Math.min(a.p_snapshot.watchExpiresAt, subscription ? subscriptionEnd : endsAt);
      watches.set(a.p_request, {request_id:a.p_request, pass_id:subscription ? null : A,
        subscription_access:subscription, snapshot:a.p_snapshot, watch_expires_at:iso(watchExpiresAt)});
      return {data: {status:"complete", replayed:false, requestId:a.p_request, snapshot:a.p_snapshot, watchExpiresAt}};
    },
    from(name: string) {
      assert.ok(["cashtrap_scan_receipts","cashtrap_time_passes"].includes(name));
      const filters: Row = {};
      const q = {
        eq(k: string, v: unknown) { filters[k] = v; return q; }, gt(k: string, v: unknown) { filters[k] = v; return q; },
        select(){return q}, not(){return q}, order(){return q}, limit(){return q},
        async maybeSingle() {
          assert.equal(filters.user_id, USER);
          if (name === "cashtrap_time_passes") return {data: endsAt > secs() ? {id:A, starts_at:iso(startsAt), expires_at:iso(endsAt)} : null};
          const result = filters.request_id ? watches.get(filters.request_id) :
            [...watches.values()].reverse().find(row => row.watch_expires_at > filters.watch_expires_at);
          return {data: result ?? null};
        },
      };
      return q;
    },
  };
  function load<T>(relative: string, deps: Record<string, unknown>): T {
    const source = readFileSync(new URL(relative, import.meta.url), "utf8");
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const module = {exports:{}};
    vm.runInNewContext(js, {module, exports:module.exports, URL, Date:Clock, RangeError,
      require: (name: string) => { assert.ok(name in deps, name); return deps[name]; }});
    return module.exports as T;
  }
  const purchase = load("../src/lib/cashtrap/purchase.ts", {
    "@/app/api/stream/http":http,"@/lib/creditConfig":{CREDIT_COST:{cashtrap_pass:10}},
    "@/lib/memberAccess":{memberAccessDenied:async()=>member ? null : http.respond({error:"denied"},403)},
    "@/lib/supabase/admin":{createAdminClient:()=>db},
    "@/lib/supabase/bearer":{authedContext:async()=>({configured:true,user:signed?{id:USER}:null})},"./scan":market,
  });
  const deps = {"@/app/api/stream/http":http, "@/lib/cashtrap/purchase":purchase, "@/lib/cashtrap/scan":market};
  const pass = load<{POST:Handler;GET:Handler}>("../src/app/api/cashtrap/pass/route.ts",deps);
  const {POST:scan} = load<{POST:Handler}>("../src/app/api/cashtrap/scan/route.ts",deps);
  const {GET:watch} = load<{GET:Handler}>("../src/app/api/cashtrap/watch/route.ts",deps);
  function post(path: string, body: Row, origin: string) {
    return new Request(BASE+"/api/cashtrap/"+path, {method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
  }
  return {
    status: () => pass.GET(new Request(BASE+"/api/cashtrap/pass")),
    unlock: (body: Row = {requestId:A}, origin = BASE) => pass.POST(post("pass",body,origin)),
    scan: (body: Row = {requestId:B}, origin = BASE) => scan(post("scan",body,origin)),
    watch: (q="") => watch(new Request(BASE+"/api/cashtrap/watch"+q)),
    counts: () => ({balance,debits,runs}), advance: (s:number) => {now += s * 1000;},
    setDelay:(s:number)=>{delay=s;}, setFresh:(value:boolean)=>{fresh=value;},
    outage:()=>{ledgerUnavailable=true;}, closeForex:()=>{closed=true;},
    entitlementOutage:()=>{entitlementUnavailable=true;},
    subscribe:(seconds=86_400)=>{subscriptionEnd=secs()+seconds;}, unsubscribe:()=>{subscriptionEnd=0;},
    revokeDuringScan:()=>{revokeDuringScan=true;},
    addLegacy: () => {const w=currentWindow(); watches.set(C, {request_id:C,pass_id:null,watch_expires_at:iso(w+900),
      snapshot:{window:w, watchExpiresAt:w+900, records:[{pair:"GBP/JPY",payout:90}]} });},
  };
}

test("only explicit unlock spends; repeated scans, polls, restore and unlock retries preserve the same expiry", async () => {
  const h = harness();
  const before = await (await h.status()).json();
  assert.deepEqual([before.active,before.cost,before.durationSeconds,before.expiresAt],[false,10,1800,null]);
  assert.equal((await h.scan()).status,403); assert.equal((await h.watch()).status,404);
  const [first,retry,otherTab] = await Promise.all([h.unlock(),h.unlock(),h.unlock({requestId:D})]);
  const results = await Promise.all([first.json(),retry.json(),otherTab.json()]);
  assert.deepEqual(results.map(s=>s.charged),[true,false,false]);
  assert.deepEqual(results.map(s=>s.balance),[14,undefined,undefined]);
  const end = results[0].expiresAt;
  assert.equal(end-results[0].startsAt,1800);
  h.advance(77);
  assert.equal((await (await h.status()).json()).expiresAt,end);
  const body = await (await h.scan()).json();
  assert.equal(body.cost,0); assert.equal(body.accessType,"pass"); assert.equal(body.scan.records[0].result.direction,"WAIT");
  for (const res of [await h.scan(),await h.watch(),await h.watch("?requestId="+B),await h.scan({requestId:C})]) assert.equal(res.status,200);
  assert.deepEqual(h.counts(),{balance:14,debits:1,runs:2});
  assert.equal((await (await h.status()).json()).expiresAt,end);
  h.advance(1723);
  assert.equal((await h.unlock({requestId:D})).status,410);
  assert.equal((await h.scan({requestId:D})).status,403);
  assert.equal((await (await h.status()).json()).active,false);
  assert.equal(h.counts().debits,1);
  assert.equal((await h.unlock({requestId:C})).status,200);
  assert.equal(h.counts().debits,2);
});

test("the $99 FLOW Pass includes scans and watches without an unlock or any credit balance", async () => {
  const h = harness({included:true,initialBalance:0});
  const before = await (await h.status()).json();
  assert.equal(before.active,true); assert.equal(before.included,true); assert.equal(before.accessType,"flow_pass");
  assert.equal(before.cost,0); assert.equal(before.durationSeconds,null);
  const first = await (await h.scan()).json();
  assert.equal(first.accessType,"flow_pass"); assert.equal(first.cost,0);
  for (const res of [await h.scan(), await h.watch(), await h.watch("?requestId="+B)]) assert.equal(res.status,200);
  const staleClientUnlock = await (await h.unlock()).json();
  assert.equal(staleClientUnlock.included,true); assert.equal(staleClientUnlock.charged,false);
  assert.equal(staleClientUnlock.cost,0); assert.equal(staleClientUnlock.balance,undefined);
  h.advance(1801);
  assert.equal((await (await h.status()).json()).included,true);
  assert.equal((await h.scan({requestId:C})).status,200);
  assert.deepEqual(h.counts(),{balance:0,debits:0,runs:2});
});

test("subscription scans stop on expiry or revoked benefits, including a change while fetching the market", async () => {
  const h = harness({included:true});
  h.subscribe(8);
  const first = await (await h.scan()).json();
  const access = await (await h.status()).json();
  assert.equal(first.watchExpiresAt,access.expiresAt);
  h.unsubscribe();
  assert.equal((await h.watch("?requestId="+B)).status,410);
  assert.equal((await h.scan({requestId:C})).status,403);
  assert.equal((await (await h.status()).json()).included,false);
  assert.equal(h.counts().debits,0);
  const racing = harness({included:true});
  racing.revokeDuringScan();
  assert.equal((await (await racing.scan()).json()).error,"pass_required");
  assert.equal(racing.counts().debits,0);
  const expiring = harness({included:true});
  expiring.subscribe(1); expiring.setDelay(2);
  assert.equal((await expiring.scan()).status,403);
});

test("an existing paid pass survives a subscription change and lookup failures never become a debit", async () => {
  const h = harness();
  await h.unlock();
  const paidExpiry = (await (await h.status()).json()).expiresAt;
  h.subscribe();
  assert.equal((await (await h.status()).json()).included,true);
  await h.unlock({requestId:C});
  h.unsubscribe();
  const fallback = await (await h.status()).json();
  assert.equal(fallback.active,true); assert.equal(fallback.included,false); assert.equal(fallback.expiresAt,paidExpiry);
  assert.equal((await (await h.scan()).json()).accessType,"pass");
  assert.equal(h.counts().debits,1);
  const unavailable = harness({included:true});
  unavailable.entitlementOutage();
  for (const res of [await unavailable.status(),await unavailable.unlock(),await unavailable.scan()]) assert.equal(res.status,503);
  assert.deepEqual(unavailable.counts(),{balance:24,debits:0,runs:0});
  const denied = harness({included:true,member:false});
  for (const res of [await denied.status(),await denied.unlock(),await denied.scan(),await denied.watch()]) assert.equal(res.status,403);
  assert.equal(denied.counts().debits,0);
});

test("near-expiry results cap the three-candle watch; no scan can finish or release data after expiry", async () => {
  const h = harness();
  const {expiresAt:end} = await (await h.unlock()).json();
  h.advance(1794);
  const body = await (await h.scan()).json();
  assert.equal(body.scan.watchExpiresAt,end); assert.equal(body.watchExpiresAt,end);
  assert.equal((await h.watch("?requestId="+B)).status,200);
  h.setDelay(7);
  assert.equal((await (await h.scan({requestId:C})).json()).error,"pass_required");
  assert.equal((await h.watch("?requestId="+B)).status,410);
  assert.equal((await h.watch()).status,404);
  assert.equal(h.counts().debits,1);
});

test("legacy paid baskets remain watchable until their original expiry without buying a pass", async () => {
  const h = harness();
  h.addLegacy();
  for (const res of [await h.watch(),await h.watch("?requestId="+C),await h.scan({requestId:C})]) {
    const b=await res.json(); assert.equal(res.status,200); assert.equal(b.accessType,"legacy"); assert.equal(b.scan.records[0].pair,"GBP/JPY");
  }
  assert.equal((await h.scan()).status,403);
  h.advance(901); assert.equal((await h.watch("?requestId="+C)).status,410);
  assert.deepEqual(h.counts(),{balance:24,debits:0,runs:0});
});

test("unauthorized, invalid, closed market and unavailable billing fail safely; unavailable quotes never debit", async () => {
  for (const [options,status] of [[{signed:false},401],[{member:false},403]] as const) {
    const h = harness(options);
    for (const res of [await h.status(),await h.unlock(),await h.scan(),await h.watch()]) assert.equal(res.status,status);
    assert.equal(h.counts().debits,0);
  }
  const short = harness({initialBalance:9});
  assert.equal((await short.unlock()).status,402); assert.equal((await short.status()).status,200); assert.equal(short.counts().debits,0);
  const h = harness();
  assert.equal((await h.unlock({requestId:A,userId:USER})).status,400);
  assert.equal((await h.unlock({requestId:A},"https://wrong.example")).status,403);
  assert.equal((await h.scan({requestId:A,userId:USER})).status,400);
  assert.equal((await h.scan({requestId:B},"https://wrong.example")).status,403);
  assert.equal((await h.watch("?symbols=GBP%2FJPY")).status,400);
  assert.equal((await h.watch("?requestId="+A+"&requestId="+B)).status,400);
  assert.equal(h.counts().debits,0);
  await h.unlock(); h.closeForex();
  assert.equal((await h.unlock({requestId:D})).status,200);
  h.setFresh(false); assert.equal((await h.scan()).status,503);
  assert.equal((await h.scan({requestId:B,broker:"bad"})).status,400);
  assert.equal(h.counts().debits,1);
  const closed = harness(); closed.closeForex();
  assert.equal((await (await closed.unlock()).json()).error,"market_closed"); assert.equal(closed.counts().debits,0);
  const offline = harness(); offline.outage();
  assert.equal((await offline.unlock()).status,503); assert.equal(offline.counts().debits,0);
});
