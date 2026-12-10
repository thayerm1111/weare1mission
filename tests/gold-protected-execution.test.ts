import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { executeGoldOnce, protectedOrder, matchGoldFill, type GoldAccount, type ExecutionSignal, type GoldLedger, type GoldBroker } from "../src/lib/gold/protectedExecution";

const t=1_800_000_012_000;
const a:GoldAccount={memberId:"owner",connectionId:"login",accountId:"111",accNum:"1",env:"demo"};
const s:ExecutionSignal={id:"buy",version:"test",symbol:"XAUUSD",side:"buy",mode:"execution",
  signalAt:t-1000,expiresAt:t+60000,entry:3000,sl:2995,tp:3010};
type Intent = Parameters<GoldBroker["place"]>[0];
function setup(account=a) {
  const consent={account,version:s.version,revision:1,armedAt:t-10000,armedUntil:t+90000,
    enabled:true,allowRealMoney:false,approvedVersion:true,memberActive:true,newsClear:true,marketOpen:true,
    dataFresh:true,isolated:true,checkedAt:t,riskPct:.25,maxLossUsd:30,remainingTodayUsd:40,commissionPerLot:8,
    slippagePerSide:.1,maxSpread:.4,minDistance:1,marketAt:t,marketMid:2999.90,expectedUnits:100,expectedInstrumentId:"700"};
  const snapshot={instrumentId:"700",routeId:"11",infoId:"22",tick:.01,units:100,lotStep:.01,minLot:.01,
    maxLot:20,leverage:30,equity:10000,freeMargin:9900,bid:2999.80,ask:3000,asOf:t};
  const claims=new Set<string>(), sent: Intent[]=[], records:string[]=[];
  const ledger:GoldLedger={permission:async()=>consent,claim:async i=>{
    if (claims.has(i.key)) return false;
    claims.add(i.key); return true;
  },record:async r=>{records.push(r.status)}};
  const broker:GoldBroker={inspect:async()=>snapshot,place:async i=>{sent.push(i);return {positionId:"77"}},
    confirm:async i=>({positionId:"77",entry:i.signal.entry,qty:i.qty,sl:i.signal.sl,tp:i.signal.tp})};
  return {consent,snapshot,ledger,broker,sent,records,claims,run:(signal=s,now=()=>t)=>executeGoldOnce(account,signal,ledger,broker,now)};
}
test("No grant, linkage alone, unarmed live, wrong owner, version or paper mode never authorizes a trade",async()=>{
  const live=setup({...a,env:"live"});
  let reads=0;
  live.broker.inspect=async()=>{reads++;return live.snapshot};
  assert.equal((await live.run()).status,"blocked");
  live.ledger.permission=async()=>null;
  assert.equal((await live.run()).status,"blocked");
  assert.equal(reads,0);
  const f=setup();
  f.consent.account={...a,memberId:"foreign"};
  assert.equal((await f.run()).status,"blocked");
  f.consent.account=a;
  for(const bad of [{version:"changed"},{mode:"paper"},{symbol:"XAGUSD"},{signalAt:t+1},{expiresAt:t-1},
    {sl:2984},{sl:3001},{sl:2995.001},{sl:NaN},{tp:3007},{tp:undefined},{entry:2998}])
    assert.equal((await f.run({...s,...bad} as ExecutionSignal)).status,"blocked");
  assert.equal(f.sent.length,0);
});
test("Fresh independent quote, validated market/calendar, isolation and account loss limits required",async()=>{
  for(const bad of [{approvedVersion:false},{isolated:false},{enabled:false},{marketOpen:false},{newsClear:false},
    {dataFresh:false},{memberActive:false},{armedUntil:t},{armedAt:t},{checkedAt:t-6000},{marketAt:t-6000},
    {marketMid:2998},{expectedUnits:1},{riskPct:.26},{commissionPerLot:NaN},{remainingTodayUsd:4},{minDistance:10}]) {
    const f=setup(); Object.assign(f.consent,bad);
    assert.equal((await f.run()).status,"blocked",JSON.stringify(bad));
    assert.equal(f.claims.size,0);
  }
  for(const bad of [{asOf:t-3000},{asOf:t+1},{units:1},{tick:0},{lotStep:NaN},{minLot:.1},{freeMargin:1},
    {ask:2999.7},{bid:2999},{bid:3001,ask:3001.1},{instrumentId:"702"}]){
    const f=setup(); Object.assign(f.snapshot,bad);
    assert.equal((await f.run()).status,"blocked",JSON.stringify(bad));
  }
  const f=setup();
  f.broker.inspect=async()=>null;
  assert.equal((await f.run()).status,"blocked");
  assert.equal(f.claims.size,0);
});
test("Both directions size down after costs, submit native protection and share the same candle claim",async()=>{
  const f=setup(), sell={...s,id:"sell",side:"sell" as const,entry:2999.8,sl:3004.8,tp:2989.8};
  const pair=await Promise.all([f.run(),f.run({...sell,signalAt:s.signalAt+100})]);
  assert.deepEqual(pair.map(x=>x.status).sort(),["blocked","protected"]);
  assert.equal(f.sent.length,1);
  const i=f.sent[0], request=protectedOrder(i);
  assert.equal(i.maxLossUsd,25); assert.equal(i.qty,.04); assert.equal(request.type,"market");
  assert.equal(request.routeId,"11"); assert.equal(request.exactlyOnce,true); assert.equal(request.validity,"IOC");
  assert.equal(request.stopLoss,i.signal.sl); assert.equal(request.takeProfit,i.signal.tp);
  assert.ok(i.strategyId.length<=31); assert.equal(request.notAfterMs,t+2000);
  const g=setup(); g.consent.remainingTodayUsd=12;
  assert.equal((await g.run(sell)).status,"protected"); assert.equal(g.sent[0].qty,.02);
});
test("Ambiguous response, expired claim and journal failure never trigger a second submission",async()=>{
  const f=setup(); let calls=0;
  f.broker.place=async()=>{calls++;throw new Error("ambiguous")};
  assert.equal((await f.run()).status,"unknown");
  assert.equal((await f.run()).status,"blocked"); assert.equal(calls,1);
  const d=setup(); let now=t;
  d.ledger.claim=async()=>{now+=3000;return true};
  assert.equal((await d.run(s,()=>now)).status,"unknown"); assert.equal(d.sent.length,0);
  const g=setup();
  g.ledger.record=async()=>{throw new Error("journal error")};
  await assert.rejects(g.run(),/journal error/);
  assert.equal((await g.run()).status,"blocked"); assert.equal(g.sent.length,1);
});
test("A receipt alone cannot prove a protected fill",async()=>{
  for(const bad of [{sl:null},{tp:null},{qty:.02},{positionId:""},{entry:3000.3},{sl:2994}]){
    const f=setup(), orig=f.broker.confirm;
    f.broker.confirm=async(i,r)=>({...((await orig(i,r))!),...bad});
    assert.equal((await f.run()).status,"safety_review");
  }
  const f=setup(); f.broker.place=async()=>({});
  assert.equal((await f.run()).status,"unknown");
});
test("Only attributed working stop and limit prices count. Decode named columns, never positional guesses",async()=>{
  const f=setup(); await f.run(); const i=f.sent[0];
  const tag={strategyId:i.strategyId,tradableInstrumentId:"700",side:"buy"};
  const h=[{...tag,id:"2",status:"Filled",positionId:"77"}];
  const p={...tag,id:"77",qty:i.qty,avgPrice:s.entry,stopLossId:"30",takeProfitId:"31"};
  const o={positionId:"77",tradableInstrumentId:"700",side:"sell",qty:i.qty,status:"Working"};
  const orders=[{...o,id:"30",type:"stop",stopPrice:s.sl},{...o,id:"31",type:"limit",price:s.tp}];
  const cfg={positionsConfig:{columns:Object.keys(p).map(id=>({id}))}};
  const match=(settings:Record<string,unknown>,work:unknown[],history:unknown[]=h)=>matchGoldFill(i,{orderId:"2"},settings,[Object.values(p)],work,history);
  assert.equal(match({},orders),null);
  assert.equal(match(cfg,orders,[{...h[0],strategyId:"not-ours"}]),null);
  assert.equal(match(cfg,orders)?.sl,s.sl);
  assert.equal(match(cfg,orders)?.tp,s.tp);
  assert.equal(match(cfg,[{...orders[0],status:"Cancelled"},orders[1]])?.sl,null);
});

// The real private adapter runs in an isolated context with no network, env or external modules.
test("TradeLocker checks login, account, live link, contract and all exposure before a protected order",async()=>{
  const selected:GoldAccount={...a,env:"live"}, f=setup(selected);
  f.consent.allowRealMoney=true;
  const credentials={user_id:"owner",environment:"live"};
  const rows:Record<string,Record<string,unknown>>={
    flow_broker_connections:{...credentials,id:"login",broker:"tradelocker",status:"connected"},
    flow_broker_accounts:{...credentials,account_id:"111",connection_id:"login",acc_num:"1",manage_trades:true,autotrade_enabled:true},
    gold_live_links:{user_id:"owner",account_id:"111"},
  };
  const admin={from(name:string){
    const data=rows[name];let match=true;
    return {select(){return this},eq(k:string,v:unknown){match=match&&data[k]===v;return this},maybeSingle:()=>({data:match?data:null})};
  }};
  const ok=(data:unknown)=>({ok:true,data});
  const spec={name:"XAUUSD",quotingCurrency:"USD",symbolStatus:"FULLY_OPEN",lotSize:100,lotStep:.01,
    minLot:.01,maxLot:20,leverage:30,tickSize:[{tickSize:.01}]};
  const requests: ReturnType<typeof protectedOrder>[]=[];
  let occupied=false,pending=false,reads=0;
  const api={
    listAccounts:()=>ok([{accountId:"111",accNum:"1",currency:"USD"}]),
    listInstruments:()=>ok([{brokerSymbol:"XAUUSD",tradableInstrumentId:"700",routeId:"11",infoRouteId:"22",
      raw:{routes:[{type:"TRADE",id:11},{type:"INFO",id:22}]}}]),
    getConfig:()=>ok({}),brokerResponseError:()=>null,getQuote:()=>ok({bid:2999.8,ask:3000}),
    getAccountState:()=>ok({projectedBalance:10000,freeMargin:9900,positionsCount:0}),
    getInstrumentDetails:(...args:string[])=>{assert.equal(args[4],"22");return ok({d:spec})},
    listOrders:()=>ok(pending?[{}]:[]),
    listPositions:()=>ok(requests.length?[{id:"77",strategyId:requests[0].strategyId,tradableInstrumentId:"700",
      side:"buy",avgPrice:3000,qty:.04,stopLoss:s.sl,takeProfit:s.tp}]:occupied?[[]]:[]),
    createOrder:(env:string,_session:unknown,p:ReturnType<typeof protectedOrder>)=>{
      assert.equal(env,"live");requests.push(p);return ok({positionId:"77"});
    },
  };
  const deps:Record<string,unknown>={"node:crypto":{createHash},"../flow/tradelocker":api,
    "../flow/connection":{connectionToken:()=>{reads++;return {ok:true,env:"live"}}},
    "../flow/permissions":{can:()=>({allowed:true})}};
  const code=ts.transpileModule(readFileSync("src/lib/gold/protectedExecution.ts","utf8"),
    {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const lib={} as typeof import("../src/lib/gold/protectedExecution");
  vm.runInNewContext("(function(require,exports){"+code+"\n})",{Date:{now:()=>t}})((path:string)=>{
    if (!(path in deps)) throw new Error("Unexpected dependency"); return deps[path];
  },lib);
  const run=()=>lib.executeGoldTradeLockerOnce(selected,s,f.ledger,admin as never);
  for(const key of Object.keys(rows)){
    rows[key].user_id="other"; assert.equal((await run()).status,"blocked"); rows[key].user_id="owner";
  }
  rows.flow_broker_accounts.kill_switch_at="now";
  assert.equal((await run()).status,"blocked"); delete rows.flow_broker_accounts.kill_switch_at;
  assert.equal(reads,0);
  occupied=true; assert.equal((await run()).status,"blocked"); occupied=false;
  pending=true; assert.equal((await run()).status,"blocked"); pending=false;
  spec.symbolStatus="CLOSED"; assert.equal((await run()).status,"blocked"); spec.symbolStatus="FULLY_OPEN";
  spec.lotSize=.01; assert.equal((await run()).status,"blocked"); spec.lotSize=100;
  assert.equal(requests.length,0);
  assert.equal((await run()).status,"protected");
  assert.equal(requests.length,1);assert.equal(requests[0].stopLoss,s.sl);assert.equal(requests[0].takeProfit,s.tp);
});
