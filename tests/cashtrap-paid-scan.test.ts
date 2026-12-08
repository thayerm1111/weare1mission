import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Exercise the actual routes with a fake wallet and market. Database locking,
// RLS grants and transactional rollback are covered by the migration tests.
function load<T>(relative: string, dependencies: Record<string, unknown>): T {
  const source = readFileSync(new URL(relative, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, {
    module, exports: module.exports, URL, Number, Date, Promise, Object, Array, String, Response, RangeError,
    require: (name: string) => { assert.ok(name in dependencies, name); return dependencies[name]; },
  });
  return module.exports as T;
}
const A="aaaaaaaa-0000-4000-8000-000000000001", B="bbbbbbbb-0000-4000-8000-000000000002";
const U="33333333-0000-4000-8000-000000000003";
function harness({ signed=true, active=true, wallet=8, fresh=true }={}) {
  let fullRuns=0, pinnedRuns=0, debits=0, balance=wallet;
  let stored: { requestId:string; state:string; snapshot?:any; watchExpiresAt?:number; balance?:number }|null=null;
  const db={
    async rpc(fn:string,args:any){
      assert.equal(args.p_user,U);
      if(fn==="cashtrap_begin_paid_scan"){
        if(stored?.requestId===args.p_request && stored?.state==="complete")return {data:{...stored,status:"complete"}};
        if(balance<3)return {data:{status:"insufficient",balance}};
        stored={requestId:args.p_request,state:"claimed"};return {data:{status:"claimed",leaseId:"test-lease"}};
      }
      assert.equal(fn,"cashtrap_finish_paid_scan");assert.equal(args.p_lease,"test-lease");
      assert.deepEqual(Object.keys(args.p_snapshot.records[0]).sort(),["pair","payout"]);
      assert.ok(JSON.stringify(args.p_snapshot).length<1024);
      balance-=3;debits++;stored={requestId:args.p_request,state:"complete",snapshot:args.p_snapshot,balance,watchExpiresAt:args.p_snapshot.watchExpiresAt};
      return {data:{...stored,status:"complete"}};
    },
    from(name:string){
      assert.equal(name,"cashtrap_scan_receipts");
      const filters:Record<string,unknown>={};let deleting=false;
      const q={
        delete(){deleting=true;return q},select(){return q},eq(k:string,v:unknown){filters[k]=v;return q},
        not(){return q},order(){return q},limit(){return q},gt(){return q},
        async is(k:string,v:unknown){assert.equal(k,"completed_at");assert.equal(v,null);assert.equal(filters.user_id,U);
          if(deleting && stored?.state==="claimed" && stored.requestId===filters.request_id)stored=null;
          return {error:null};},
        async maybeSingle(){assert.equal(filters.user_id,U);return {data:stored?.state==="complete" && (!filters.request_id || stored.requestId===filters.request_id)
          ? {request_id:stored.requestId,watch_expires_at:new Date(stored.watchExpiresAt!*1000).toISOString(),snapshot:stored.snapshot}:null};}
      };return q;
    }
  };
  const http={ respond:(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"private, no-store"}}), smallJson:(r:Request)=>r.json() };
  const window=Math.floor(Date.now()/300000)*300;
  const market={scanMarket:async()=>{
    fullRuns++;
    return {window,purchaseWindow:window,expiresAt:window+300,watchExpiresAt:window+900,freshCount:fresh?1:0,
      broker:{source:"captured",observedAt:Date.now()},records:fresh?[{pair:"EUR/USD",payout:91,status:"fresh",result:{direction:"WAIT"},bars:[[1,2,3,4,5]]}]:[]};
  },refreshMarketWatch:async(initial:any)=>{
    pinnedRuns++;assert.deepEqual(Object.keys(initial.records[0]).sort(),["pair","payout"]);
    return {...initial,records:initial.records.map((r:any)=>({...r,result:{direction:"WAIT"}}))};
  }};
  const purchase=load("../src/lib/cashtrap/purchase.ts",{
    "@/app/api/stream/http":http,"@/lib/creditConfig":{CREDIT_COST:{cashtrap_scan:3}},
    "@/lib/memberAccess":{memberAccessDenied:async()=>active?null:http.respond({error:"denied"},403)},
    "@/lib/supabase/admin":{createAdminClient:()=>db},
    "@/lib/supabase/bearer":{authedContext:async()=>({configured:true,user:signed?{id:U}:null})},"./scan":market});
  const deps={"@/app/api/stream/http":http,"@/lib/cashtrap/purchase":purchase,"@/lib/cashtrap/scan":market};
  const {POST}=load<{POST:(r:Request)=>Promise<Response>}>("../src/app/api/cashtrap/scan/route.ts",deps);
  const {GET}=load<{GET:(r:Request)=>Promise<Response>}>("../src/app/api/cashtrap/watch/route.ts",deps);
  return {post:(body:object={requestId:A},origin="https://weare1mission.com")=>POST(new Request("https://weare1mission.com/api/cashtrap/scan",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)})),
    get:(query="")=>GET(new Request("https://weare1mission.com/api/cashtrap/watch"+query)),counts:()=>({fullRuns,pinnedRuns,debits,balance})};
}

test("a paid WAIT-only basket, retry, restore, and fixed-basket refresh charge once; an explicit second scan costs three more",async()=>{
  const h=harness();assert.equal((await h.get()).status,404);
  const first=await h.post();assert.equal(first.status,200);const body=await first.json();
  assert.equal(body.cost,3);assert.equal(body.balance,5);assert.equal(body.scan.records[0].result.direction,"WAIT");
  for(const response of [await h.post(),await h.get(),await h.get("?requestId="+A)])assert.equal(response.status,200);
  assert.deepEqual(h.counts(),{fullRuns:1,pinnedRuns:3,debits:1,balance:5});
  assert.equal((await h.get("?requestId="+B)).status,404);
  assert.equal((await h.post({requestId:B})).status,200);assert.equal(h.counts().balance,2);
});
test("access, scoped inputs, balance and fresh market failures never release a result or debit",async()=>{
  for(const [options,status] of [[{signed:false},401],[{active:false},403],[{wallet:2},402],[{fresh:false},503]] as const){
    const h=harness(options);const res=await h.post();assert.equal(res.status,status);assert.equal((await res.json()).scan,undefined);
    assert.equal(h.counts().debits,0);if(status!==503)assert.equal(h.counts().fullRuns,0);
  }
  const h=harness();assert.equal((await h.post({requestId:A,userId:U})).status,400);
  assert.equal((await h.post({requestId:A},"https://wrong.example")).status,403);
  assert.equal((await h.get("?symbols=GBP%2FJPY")).status,400);
  assert.equal((await h.get("?requestId="+A+"&requestId="+B)).status,400);
  assert.equal(h.counts().debits,0);
});
