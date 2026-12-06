import test from "node:test";
import assert from "node:assert/strict";
import {replayGold,monteCarloGold,researchMetrics} from "../src/lib/gold/research";
import {paperSettings,openPaperPosition,closePaperPosition} from "../src/lib/gold/paper";
import {GOLD_FRAMES} from "../src/lib/gold/data";
import type {GoldAnalyzeInput,GoldBar,GoldPlan,GoldSnapshot,GoldTimeframe} from "../src/lib/gold/types";

const T=Date.UTC(2026,11,7,12),M5=300_000;
const ms:Record<GoldTimeframe,number>={m5:M5,m15:900_000,h1:3_600_000,h4:14_400_000};
const bar=(t:number,changes:Partial<GoldBar>={}):GoldBar=>({t,o:3000,h:3002,l:2998,c:3000,...changes});
const frames=(m5:GoldBar[])=>({m5,m15:[],h1:[],h4:[]});
function plan(at:number):GoldPlan{return {id:`test:${at}`,strategy:"liquidity_sweep",side:"buy",symbol:"XAUUSD",mode:"paper",
  signalAt:at,expiresAt:at+M5,entry:3000,sl:2995,tp1:3005,tp2:3010,tp3:3015,riskPerUnit:5,rewardRisk:2,
  targetBasis:"test",referenceLevel:2996,invalidation:"test"};}
function analyzer(at:number|"every",observe?:(input:GoldAnalyzeInput)=>void){return (input:GoldAnalyzeInput):GoldSnapshot=>{
  observe?.(input);const p=at==="every"||input.now===at?plan(input.now):null;
  return {symbol:"XAUUSD",mode:"paper",asOf:input.now,status:p?"ready":"waiting",health:{fresh:true,blockers:[],warnings:[]},
    session:{marketOpen:true},news:{status:"clear"},candidates:p?[{status:"ready",plan:p}]:[]} as unknown as GoldSnapshot;
};}

test("replay enters at the next open; pre-signal OHLC cannot determine its result",()=>{
  const bars=[bar(T,{h:3030,l:2970}),bar(T+M5),bar(T+2*M5,{h:3011}),bar(T+3*M5)];
  const report=replayGold({frames:frames(bars),now:T+4*M5},analyzer(T+M5));
  assert.equal(report.trades.length,1);
  assert.equal(report.trades[0].openedAt,T+M5);assert.equal(report.trades[0].closedAt,T+3*M5);
  assert.equal(report.trades[0].outcome,"target");assert.ok(report.trades[0].pnl>0);
  assert.ok(report.trades[0].entry>bars[1].o);assert.ok(report.summary.totalCosts>0);
  assert.equal(report.newsFilter,"omitted_no_history");assert.ok(report.warnings.some(w=>w.includes("Historical news filtering is omitted")));
  assert.equal(report.validation.eligibleForLive,false);
});

test("every timeframe is filtered by candle CLOSE and supplied future bars cannot change earlier trades",()=>{
  const m5=Array.from({length:15},(_,i)=>bar(T+i*M5,i===2?{h:3012}:{}));
  const data={m5,m15:[bar(T),bar(T+900_000),bar(T+3_600_000)],h1:[bar(T),bar(T+3_600_000)],h4:[bar(T)]};
  let observations=0;
  const a=analyzer(T+M5,input=>{observations++;for(const tf of Object.keys(ms) as GoldTimeframe[])
    assert.ok(input.frames[tf].every(b=>b.t+ms[tf]<=input.now),`${tf} leaked a forming or future candle`);});
  const base=replayGold({frames:data,now:T+15*M5},a);
  const future={...data,m5:[...m5,bar(T+30*M5,{h:9000,l:100})],h4:[...data.h4,bar(T+14_400_000,{h:9000,l:100})]};
  const after=replayGold({frames:future,now:T+15*M5},analyzer(T+M5));
  assert.equal(observations,15);assert.deepEqual(after.trades,base.trades);
});

test("pending entries are skipped across gaps and malformed/duplicate rows are not silently used",()=>{
  const data=[bar(T),bar(T+2*M5),bar(T+3*M5),bar(T+3*M5,{h:3050}),bar(T+4*M5,{h:2990})];
  const report=replayGold({frames:frames(data),now:T+5*M5},analyzer(T+M5));
  assert.equal(report.trades.length,0);assert.equal(report.dataQuality.skippedFillGaps,1);
  assert.equal(report.dataQuality.duplicateTimestamps,1);assert.equal(report.dataQuality.rejectedBars,3);
});

test("a bar touching stop and target is a loss, and adverse opening gaps increase that loss",()=>{
  const both=[bar(T),bar(T+M5,{h:3012,l:2990})];
  const result=replayGold({frames:frames(both),now:T+2*M5},analyzer(T+M5));
  assert.equal(result.trades[0].outcome,"stop");assert.ok(result.trades[0].pnl<0);
  const gap=[bar(T),bar(T+M5),bar(T+3*M5,{o:2990,h:2992,l:2989,c:2991})];
  const adverse=replayGold({frames:frames(gap),now:T+4*M5},analyzer(T+M5));
  assert.equal(adverse.trades[0].outcome,"stop");assert.ok(adverse.trades[0].pnl<result.trades[0].pnl);
});

test("replay enforces one position and a non-replenishing daily loss limit",()=>{
  const losses=Array.from({length:20},(_,i)=>bar(T+i*M5,{h:3001,l:2994}));
  const report=replayGold({frames:frames(losses),now:T+20*M5},analyzer("every"));
  assert.ok(report.trades.length<=4);assert.ok(report.trades.length>0);
  assert.ok(-report.summary.netPnl<=200);
  const quiet=Array.from({length:20},(_,i)=>bar(T+i*M5));
  const holding=replayGold({frames:frames(quiet),now:T+20*M5},analyzer("every"));
  assert.equal(holding.trades.length,1);assert.equal(holding.trades[0].outcome,"end_of_data");
});

test("historical calendar coverage is explicit, and segment metrics do not claim training",()=>{
  const bars=Array.from({length:100},(_,i)=>bar(T+i*M5,i%3===2?{h:3011}:{}));
  let passedCalendar=false;
  const report=replayGold({frames:frames(bars),now:T+100*M5,newsHistory:{events:[],coverageStart:T-86_400_000,coverageEnd:T+86_400_000}},
    analyzer("every",input=>{passedCalendar=input.news.source==="Supplied historical calendar";}));
  assert.equal(passedCalendar,true);assert.equal(report.newsFilter,"historical_calendar");
  assert.equal(report.period.splitAt,T+70*M5);assert.equal(report.walkForward.windows.length,3);
  assert.match(report.walkForward.method,/unchanged rules/);assert.match(report.walkForward.method,/No parameter optimization/);
  assert.equal(report.validation.eligibleForLive,false);assert.ok(report.holdout.totalTrades>0);
});

test("profit factor is null without losses and the seeded Monte Carlo scenarios are reproducible",()=>{
  const settings=paperSettings(),position=openPaperPosition(plan(T),3000,T,10000,200,settings).position!;
  const gain=closePaperPosition(position,3010,T+M5,"target",settings);
  const loss=closePaperPosition(position,2994.9,T+M5,"stop",settings);
  assert.equal(researchMetrics([gain,gain],10000).profitFactor,null);
  assert.equal(researchMetrics([],10000).winRatePct,null);
  const trades=[gain,loss,gain,loss,loss,gain];
  assert.deepEqual(monteCarloGold(trades,settings,200,7),monteCarloGold(trades,settings,200,7));
  const mc=monteCarloGold(trades,settings,200,7)!;
  assert.ok(mc.drawdownP95Pct>=mc.drawdownP50Pct);
  assert.ok(mc.endingEquityP95>=mc.endingEquityP50&&mc.endingEquityP50>=mc.endingEquityP05);
  assert.match(mc.method,/not forecasts/);assert.equal(monteCarloGold([gain],settings),null);
});

test("empty and short datasets produce honest insufficient-data reports without fabricated results",()=>{
  const empty=replayGold({frames:frames([]),now:T});
  assert.equal(empty.status,"insufficient_data");assert.equal(empty.summary.totalTrades,0);
  assert.equal(empty.summary.profitFactor,null);assert.equal(empty.monteCarlo,null);
  const short=replayGold({frames:frames([bar(T)]),now:T+M5});
  assert.equal(short.status,"insufficient_data");assert.equal(short.summary.totalTrades,0);
});


test("replay uses the same bounded history windows as the live scanner",()=>{
  const end=T+1000*M5;
  const input=Object.fromEntries((Object.keys(ms) as GoldTimeframe[]).map(tf=>{
    const cutoff=Math.floor(end/ms[tf])*ms[tf];
    return [tf,Array.from({length:1001},(_,i)=>bar(cutoff-(1001-i)*ms[tf]))];
  })) as Record<GoldTimeframe,GoldBar[]>;
  let finalCounts:Record<GoldTimeframe,number>|null=null;
  replayGold({frames:input,now:end,maxBars:1000},analyzer(-1,observed=>{
    if(observed.now===end)finalCounts=Object.fromEntries((Object.keys(ms) as GoldTimeframe[]).map(tf=>[tf,observed.frames[tf].length])) as Record<GoldTimeframe,number>;
  }));
  assert.deepEqual(finalCounts,Object.fromEntries((Object.keys(ms) as GoldTimeframe[]).map(tf=>[tf,GOLD_FRAMES[tf].count])));
});
