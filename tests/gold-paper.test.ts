import test from "node:test";
import assert from "node:assert/strict";
import type { GoldBar,GoldPlan,GoldSnapshot } from "../src/lib/gold/types";
import {advancePaper,createPaperState,setPaperRunning,validatePaperState,paperSettings,
  openPaperPosition,resolvePaperBar,closePaperPosition} from "../src/lib/gold/paper";

const M5=300_000,T=Date.UTC(2026,11,7,12);
function plan(changes:Partial<GoldPlan>={}):GoldPlan {
  return {id:"test:buy:1",strategy:"liquidity_sweep",side:"buy",symbol:"XAUUSD",mode:"paper",
    signalAt:T,expiresAt:T+M5,entry:3000,sl:2995,tp1:3005,tp2:3010,tp3:3015,riskPerUnit:5,
    rewardRisk:2,targetBasis:"Test opposite liquidity",referenceLevel:2996,invalidation:"Below swept low",...changes};
}
function snapshot(now=T+1_000,p=plan(),changes:Partial<GoldSnapshot>={}):GoldSnapshot {
  return {mode:"paper",symbol:"XAUUSD",asOf:now,status:"ready",health:{fresh:true,blockers:[],warnings:[]},
    news:{status:"clear",checkedAt:now,source:"test",events:[],blockingEvents:[],reason:"clear"},
    session:{marketOpen:true},candidates:[{strategy:p.strategy,label:"Test",status:"ready",side:p.side,rules:[],reasons:[],plan:p}],
    ...changes} as GoldSnapshot;
}
const running=()=>setPaperRunning(createPaperState(T-M5),true,T);
const opened=()=>advancePaper(running(),{now:T+1_000,snapshot:snapshot(),bars:[],quote:{price:3000,at:T+1_000}});
function bar(at:number,changes:Partial<GoldBar>={}):GoldBar{return {t:at,o:3000,h:3003,l:2998,c:3001,...changes};}

test("paper risk is bounded, state starts paused, and invalid persisted states never reset silently",()=>{
  const s=createPaperState(T);
  assert.equal(s.running,false);assert.equal(s.settings.riskPct,.5);assert.equal(s.settings.dailyLossLimitPct,2);
  assert.deepEqual(validatePaperState(s),s);
  for(const risk of [.25,.5,1] as const)assert.equal(paperSettings({riskPct:risk}).riskPct,risk);
  assert.throws(()=>paperSettings({riskPct:5 as .5}));
  assert.equal(validatePaperState({...s,equity:NaN}),null);
  assert.equal(validatePaperState({...s,running:true}),null);
  assert.equal(validatePaperState({...s,consumedPlanIds:["x","x"]}),null);
  assert.throws(()=>advancePaper({...s,schemaVersion:2} as unknown as typeof s,{now:T,snapshot:snapshot(),bars:[]}));
});

test("activation waits for a new signal and a fresh reference quote",()=>{
  const state=running(),before=JSON.stringify(state);
  for(const update of [
    {now:T+1_000,snapshot:snapshot(T+1_000,plan({signalAt:T-1})),quote:{price:3000,at:T+1_000}},
    {now:T+20_000,snapshot:snapshot(T+20_000),quote:{price:3000,at:T}},
    {now:T+1_000,snapshot:snapshot(),quote:undefined},
    {now:T+1_000,snapshot:snapshot(),quote:{price:3000,at:T-1}},
    {now:T+1_000,snapshot:snapshot(),quote:{price:3000,at:T+1_001}},
    {now:T+M5,snapshot:snapshot(T+M5),quote:{price:3000,at:T+M5}},
  ]) assert.equal(advancePaper(state,{...update,bars:[]}).position,null);
  assert.equal(JSON.stringify(state),before,"pure update must not mutate input");
  const valid=opened();assert.ok(valid.position);assert.ok(valid.position.riskUsd<=50);
  assert.ok(valid.position.entry>3000,"entry includes adverse spread and slippage");
  assert.deepEqual(valid.consumedPlanIds,["test:buy:1"]);
});

test("unverified news, closed market, stale data and excessive entry drift block entries",()=>{
  const n=T+1_000;
  for(const s of [snapshot(n,plan(),{status:"blocked"}),snapshot(n,plan(),{health:{fresh:false,blockers:["stale"],warnings:[]}}),
    snapshot(n,plan(),{news:{status:"unavailable",checkedAt:null,source:null,events:[],blockingEvents:[],reason:"unknown"}}),
    snapshot(n,plan(),{session:{marketOpen:false} as GoldSnapshot["session"]}),snapshot(n-61_000)]) {
    assert.equal(advancePaper(running(),{now:n,snapshot:s,bars:[],quote:{price:3000,at:n}}).position,null);
  }
  assert.equal(advancePaper(running(),{now:n,snapshot:snapshot(n),bars:[],quote:{price:3001,at:n}}).position,null);
});

test("paused state continues stop monitoring and a consumed setup cannot reopen",()=>{
  const open=opened();assert.ok(open.position);
  const paused=setPaperRunning(open,false,T+2_000);
  const closed=advancePaper(paused,{now:T+3_000,snapshot:snapshot(T+3_000),bars:[],quote:{price:2990,at:T+3_000}});
  assert.equal(closed.position,null);assert.equal(closed.trades.length,1);assert.equal(closed.trades[0].outcome,"stop");
  assert.ok(closed.trades[0].pnl<0);assert.equal(closed.daily.realizedLoss,-closed.trades[0].pnl);
  const restarted=setPaperRunning(closed,true,T+4_000);
  const repeated=advancePaper(restarted,{now:T+5_000,snapshot:snapshot(T+5_000,plan({signalAt:T+4_000})),bars:[],quote:{price:3000,at:T+5_000}});
  assert.equal(repeated.position,null);assert.equal(repeated.trades.length,1);
});

test("the entry candle cannot award a target from uncertain wick timing; later full candles can",()=>{
  const open=opened();
  const partial=bar(T,{h:3020,l:2998,c:3000});
  const after=advancePaper(open,{now:T+M5,snapshot:snapshot(T+M5),bars:[partial],quote:{price:3000,at:T+M5}});
  assert.ok(after.position);assert.equal(after.trades.length,0);
  const next=bar(T+M5,{h:3011,l:2998,c:3009});
  const closed=advancePaper(after,{now:T+2*M5,snapshot:snapshot(T+2*M5),bars:[partial,next]});
  assert.equal(closed.position,null);assert.equal(closed.trades[0].outcome,"target");
  assert.ok(closed.trades[0].pnl>0);
});

test("OHLC resolves ambiguous touch order at the stop and models stop gaps adversely for both sides",()=>{
  const settings=paperSettings();
  for(const side of ["buy","sell"] as const){
    const p=side==="buy"?plan():plan({side,id:"test:sell",sl:3005,tp1:2995,tp2:2990,tp3:2985});
    const position=openPaperPosition(p,3000,T,10000,200,settings).position!;
    const both=resolvePaperBar(position,bar(T,{h:3012,l:2988}),settings)!;
    assert.equal(both.outcome,"stop");assert.ok(both.pnl<0);
    const gap=side==="buy"?bar(T,{o:2990,h:2992,l:2988,c:2991}):bar(T,{o:3010,h:3012,l:3008,c:3011});
    const adverse=resolvePaperBar(position,gap,settings)!;
    assert.equal(adverse.outcome,"stop");assert.ok(adverse.pnl<both.pnl);
    assert.ok(adverse.costUsd>0);
  }
});

test("daily losses do not replenish after wins; exhausted budget blocks until the next UTC date",()=>{
  const base=running();base.daily.realizedLoss=200;
  const held=advancePaper(base,{now:T+1_000,snapshot:snapshot(),bars:[],quote:{price:3000,at:T+1_000}});
  assert.equal(held.position,null);assert.match(held.lastDecision,/Daily paper loss/);
  const tomorrow=T+86_400_000;
  const resumed=advancePaper(held,{now:tomorrow,snapshot:snapshot(tomorrow,plan({id:"tomorrow",signalAt:tomorrow,expiresAt:tomorrow+M5})),bars:[],quote:{price:3000,at:tomorrow}});
  assert.ok(resumed.position);assert.equal(resumed.daily.realizedLoss,0);
  const partial=running();partial.daily.realizedLoss=150;
  const open=advancePaper(partial,{now:T+1_000,snapshot:snapshot(),bars:[],quote:{price:3000,at:T+1_000}});
  const pending=advancePaper(open,{now:T+2_000,snapshot:snapshot(T+2_000),bars:[],quote:{price:3012,at:T+2_000}});
  assert.equal(pending.trades.length,0);
  const won=advancePaper(pending,{now:T+M5,snapshot:snapshot(T+M5),bars:[bar(T,{h:3013,l:2998,c:3010})]});
  assert.ok(won.trades[0].pnl>0);assert.equal(won.daily.realizedLoss,150);
});

test("invalid and duplicate bars cannot supply exits; replaying the same observation is idempotent",()=>{
  const open=opened(),b=bar(T+M5,{l:2980});
  const noExit=advancePaper(open,{now:T+2*M5,snapshot:snapshot(T+2*M5),bars:[b,{...b,c:3002}]});
  assert.ok(noExit.position);
  const closed=advancePaper(open,{now:T+2*M5,snapshot:snapshot(T+2*M5),bars:[b]});
  assert.equal(closed.trades.length,1);
  const repeat=advancePaper(closed,{now:T+2*M5,snapshot:snapshot(T+2*M5),bars:[b]});
  assert.equal(repeat.trades.length,1);assert.equal(repeat.equity,closed.equity);
});

test("modeled P&L includes full round-trip fees and protective risk budgets include costs",()=>{
  const settings=paperSettings(),position=openPaperPosition(plan(),3000,T,10000,200,settings).position!;
  const trade=closePaperPosition(position,position.sl-settings.slippageUsd,T+M5,"stop",settings);
  assert.ok(Math.abs(trade.pnl+position.riskUsd)<1e-6);
  assert.ok(position.riskUsd<=10000*settings.riskPct/100);
  assert.ok(trade.costUsd>position.entryCostUsd);
  const tooSmall=openPaperPosition(plan(),3000,T,100,0.01,settings);
  assert.equal(tooSmall.position,null);
});


test("an extreme modeled gap preserves losses beyond the starting balance and blocks new entries",()=>{
  const open=opened();
  const depleted=advancePaper(open,{now:T+2_000,snapshot:snapshot(T+2_000),bars:[],quote:{price:1,at:T+2_000}});
  assert.ok(depleted.equity<0);assert.ok(depleted.trades[0].pnl<-10_000);
  assert.ok(validatePaperState(depleted));
  const tomorrow=T+86_400_000;
  const next=advancePaper(depleted,{now:tomorrow,snapshot:snapshot(tomorrow,plan({id:"after-gap",signalAt:tomorrow,expiresAt:tomorrow+M5})),bars:[],quote:{price:3000,at:tomorrow}});
  assert.equal(next.position,null);assert.ok(validatePaperState(next));
});


test("opening-candle stops are recorded conservatively and never use a prefill open as a gap",()=>{
  const settings=paperSettings();
  for(const side of ["buy","sell"] as const){
    const p=side==="buy"?plan():plan({side,id:"ambiguous:sell",sl:3005,tp1:2995,tp2:2990,tp3:2985});
    const position=openPaperPosition(p,3000,T+1_000,10000,200,settings).position!;
    const candle=side==="buy"?bar(T,{o:2990,h:3012,l:2989,c:3000}):bar(T,{o:3010,h:3011,l:2988,c:3000});
    const trade=resolvePaperBar(position,candle,settings)!;
    assert.equal(trade.outcome,"stop");assert.equal(trade.ambiguousEntryBar,true);
    assert.match(trade.resolutionNote!,/may have preceded entry/);
    assert.equal(trade.exit,position.sl+(side==="buy"?-1:1)*settings.slippageUsd);
    assert.equal(resolvePaperBar(position,{...candle,t:T-M5},settings),null,"a candle ending before the fill is irrelevant");
  }
});

test("a sampled target cannot outrun reconciliation of an ambiguous opening-candle stop",()=>{
  const open=opened();
  const pending=advancePaper(open,{now:T+30_000,snapshot:snapshot(T+30_000),bars:[],quote:{price:3012,at:T+30_000}});
  assert.equal(pending.trades.length,0);assert.equal(pending.position!.pendingTargetQuoteAt,T+30_000);
  assert.match(pending.lastDecision,/Waiting for the entry candle/);
  const stopped=advancePaper(pending,{now:T+M5,snapshot:snapshot(T+M5),bars:[bar(T,{h:3013,l:2990,c:3010})]});
  assert.equal(stopped.trades[0].outcome,"stop");assert.equal(stopped.trades[0].ambiguousEntryBar,true);
  assert.match(stopped.lastDecision,/Ambiguous entry candle/);
  const won=advancePaper(pending,{now:T+M5,snapshot:snapshot(T+M5),bars:[bar(T,{h:3013,l:2998,c:3010})]});
  assert.equal(won.trades[0].outcome,"target");assert.equal(won.trades[0].closedAt,T+30_000);
  assert.ok(validatePaperState(won));
  const latePending=advancePaper(open,{now:T+M5+30_000,snapshot:snapshot(T+M5+30_000),bars:[],quote:{price:3012,at:T+M5+30_000}});
  const caughtUp=advancePaper(latePending,{now:T+2*M5,snapshot:snapshot(T+2*M5),bars:[bar(T),bar(T+M5,{h:3013,l:2990,c:3010})]});
  assert.equal(caughtUp.trades[0].outcome,"stop","a target from a later candle cannot skip intervening completed stop evidence");
});

test("the15-dollar owner stop cap is checked again after modeled execution costs",()=>{
  const settings=paperSettings();
  for(const side of ["buy","sell"] as const){
    const d=side==="buy"?1:-1;
    const exact=plan({side,id:`cap:${side}`,sl:3000-d*14.75,tp1:3000+d*15,tp2:3000+d*30,tp3:3000+d*45});
    const accepted=openPaperPosition(exact,3000,T,10000,200,settings);
    assert.ok(accepted.position);assert.equal(Math.abs(accepted.position.entry-accepted.position.sl),15);
    const tooWide=openPaperPosition({...exact,sl:3000-d*14.76},3000,T,10000,200,settings);
    assert.equal(tooWide.position,null);assert.match(tooWide.reason,/beyond \$15.00/);
    const nominal15=openPaperPosition({...exact,sl:3000-d*15},3000,T,10000,200,settings);
    assert.equal(nominal15.position,null,"a nominal15stop becomes too wide after spread/slippage and is skipped");
  }
});
