import test from "node:test";
import assert from "node:assert/strict";
import {stepTrial} from "../src/lib/gold/forwardTrial";
import {forwardEvidence} from "../src/lib/gold/forwardEvidence";
import {goldMarketOpen} from "../src/lib/gold/engine";
import {createPaperState,setPaperRunning} from "../src/lib/gold/paper";
import type {GoldBar,GoldSnapshot} from "../src/lib/gold/types";

const M=60_000,T=Date.parse("2026-12-10T15:00:00Z");
const m15:GoldBar[]=[];
for(let t=T-15*M;m15.length<461;t-=15*M)if(goldMarketOpen(t))m15.unshift({t,o:3000,h:3001,l:2999,c:3000});
Object.assign(m15.at(-1)!,{h:3004,c:3003});
const row={profile:"fiveDayBreak" as const,revision:1,last_signal:0,state:setPaperRunning(createPaperState(T-M,{riskPct:.25}),true,T-M)};
function tick(lag=70_000,price=3003,m5:GoldBar[]=[]){
 const now=T+lag;
 return {now,quote:{at:now,price},input:{now,frames:{m5,m15,h1:[],h4:[]},news:{available:true,checkedAt:now,events:[]}},
 snapshot:{mode:"paper",symbol:"XAUUSD",session:{marketOpen:true},status:"waiting",health:{fresh:true},asOf:now,news:{status:"clear"}} as GoldSnapshot};
}
test("M15 paper booking is causal, late enough, bounded and independent",()=>{
 const opened=stepTrial(row,tick());
 assert.equal(opened.state.position?.side,"buy");
 assert.ok(opened.state.position!.riskUsd<=25);
 assert.equal(opened.state.position!.tp2,3023);
 assert.equal(stepTrial(row,tick(59000)).state.position,null);
 assert.equal(stepTrial(row,tick(120000)).state.position,null);
 assert.equal(stepTrial({...row,profile:"alignedSweep"},tick()).state.position,null);
 const bad=tick();bad.snapshot.news.status="blocked";
 assert.equal(stepTrial(row,bad).state.position,null);
 const stale=tick();stale.quote.at=T+20_000;
 assert.equal(stepTrial(row,stale).state.position,null);
 const rejected=stepTrial(row,tick(60_000,3006));
 assert.equal(stepTrial({...row,...rejected},tick(90_000)).state.position,null);
 assert.throws(()=>stepTrial({...row,state:null as any},tick()));
});
test("A session exit includes costs and cannot credit a price after cutoff or skip missing bars",()=>{
 const opened=stepTrial(row,tick());
 const bars=Array.from({length:66},(_,n)=>({t:T+n*5*M,o:3003,c:3004,l:3001,h:3005}));
 const after={...row,...opened,revision:2};
 assert.throws(()=>stepTrial(after,tick(333*M,3050,bars.slice(1))),/history_gap/);
 const closed=stepTrial(after,tick(333*M,3050,bars));
 assert.equal(closed.state.position,null);
 assert.equal(closed.state.trades[0].outcome,"session_exit");
 assert.equal(closed.state.trades[0].exit,3003.75);
 assert.equal(closed.state.trades[0].closedAt,T+330*M);
 assert.equal(forwardEvidence(closed.state)?.count,1);
 bars[0].l=2990;
 const stopped=stepTrial(after,tick(333*M,3050,bars)).state.trades[0];
 assert.equal(stopped.outcome,"stop");assert.equal(stopped.ambiguousEntryBar,true);
});
test("A sweep into the trend is distinct from a 5-day breakout",()=>{
 const data=tick(70_000,3000);
 data.input.frames.m15=m15.map((b,i)=>i<444?{...b,o:2990,c:2990,h:2991,l:2989}:{...b});
 Object.assign(data.input.frames.m15.at(-1)!,{l:2998,c:3000.5,h:3001});
 assert.equal(stepTrial({...row,profile:"alignedSweep"},data).state.position?.side,"buy");
 assert.equal(stepTrial(row,data).state.position,null);
});
