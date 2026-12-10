import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { authenticatedGoldLedger,goldConsentDecision } from "../src/lib/gold/executionLedger";
import type { GoldLedger, ExecutionSignal, GoldAccount } from "../src/lib/gold/protectedExecution";
const a:GoldAccount={memberId:"owner",accountId:"111",accNum:"1",connectionId:"login",env:"live"};
const s={id:"1",version:"v1"} as ExecutionSignal;
const i={account:a,signal:s,revision:1,key:"gold:live:111:1"} as Parameters<GoldLedger["claim"]>[0];
function setup() {
  let user="owner", reserved=false, claims=0;
  const auth={auth:{getUser:async()=>({data:{user:{id:user}},error:null})}};
  const admin={rpc:async(name:string,params:Record<string,unknown>)=>{
    assert.equal(params.p_owner,"owner");
    if (name==="gold_review_permission") return {data:{account:a,enabled:true,revision:1,version:"v1"}};
    if (name==="gold_review_claim") {
      claims++; if (reserved) return {data:false}; reserved=true;return {data:true};
    }
    if (name==="gold_review_consent") return {data:params.p_action==="revoke"};
    return {error:"offline",data:false};
  }};
  return {make:()=>authenticatedGoldLedger(auth,admin as never),switch:(id:string)=>{user=id},claims:()=>claims,
    revoke:()=>goldConsentDecision(auth,admin as never,1,"revoke")};
}
test("Consent and reservation require the authenticated owner throughout",async()=>{
  const f=setup(),l=await f.make();
  assert.equal(await f.revoke(),true);
  assert.equal(await l.permission({...a,memberId:"other"},s),null);
  assert.ok(await l.permission(a,s));
  f.switch("other");
  assert.equal(await l.claim(i),false);
  assert.equal(f.claims(),0);
  f.switch(""); await assert.rejects(f.make(),/authenticated_owner/);
});
test("Only a successful atomic claim can send. Failed recording leaves the account reserved",async()=>{
  const f=setup(),[x,y]=await Promise.all([f.make(),f.make()]);
  await Promise.all([x.permission(a,s),y.permission(a,s)]);
  assert.deepEqual(await Promise.all([x.claim(i),x.claim(i),y.claim(i)]),[true,false,false]);
  assert.equal(f.claims(),2);
  await assert.rejects(x.record({status:"unknown",key:i.key,receipt:{}}),/unconfirmed_journal/);
  const restart=await f.make();await restart.permission(a,s);
  assert.equal(await restart.claim(i),false);
});
test("Review migration grants RPC access only to service role and never releases unresolved intents",()=>{
  const sql=readFileSync("gold/review/gold-execution-ledger.sql","utf8");
  assert.match(sql,/pg_advisory_xact_lock/);
  assert.match(sql,/unique index gold_one_exposure.*where state <> 'settled'/);
  assert.match(sql,/from public,anon,authenticated/);
  assert.match(sql,/grant execute on function[\s\S]+to service_role/);
  assert.equal((sql.match(/enable row level security/g)??[]).length,3);
  assert.doesNotMatch(sql,/grant .* to (authenticated|anon|public)|delete from|set state='settled'/i);
});
