import { analyzeGold } from "./engine";
import type { GoldAnalyzeInput, GoldBar, GoldNewsEvent, GoldPlan, GoldSnapshot, GoldTimeframe } from "./types";
import { closePaperPosition, openPaperPosition, paperSettings, resolvePaperBar,
  type GoldPaperPosition, type GoldPaperRisk, type GoldPaperSettings, type GoldPaperTrade } from "./paper";

const FRAME_MS: Record<GoldTimeframe,number> = { m5:300_000,m15:900_000,h1:3_600_000,h4:14_400_000 };
const FRAME_WINDOW: Record<GoldTimeframe,number> = {m5:900,m15:600,h1:320,h4:160};
const MINUTE = 60_000;
const round = (n:number) => Number(n.toFixed(8));
const finite = (n:unknown): n is number => typeof n === "number" && Number.isFinite(n);
const date = (at:number) => new Date(at).toISOString().slice(0,10);
export type GoldResearchMetrics = {
  totalTrades:number; wins:number; losses:number; breakeven:number; winRatePct:number|null;
  netPnl:number; netR:number; expectancyR:number|null; profitFactor:number|null;
  maxDrawdownPct:number; totalCosts:number; startingEquity:number; endingEquity:number;
};
export type GoldResearchReport = {
  version:string; mode:"historical_model"; generatedAt:number; status:"complete"|"insufficient_data";
  period:{ from:number|null; to:number|null; bars:number; splitAt:number|null };
  settings:GoldPaperSettings; summary:GoldResearchMetrics; inSample:GoldResearchMetrics; holdout:GoldResearchMetrics;
  walkForward:{ method:string; windows:Array<{ from:number; to:number; metrics:GoldResearchMetrics }>; profitableWindows:number };
  monteCarlo:{ simulations:number; seed:number; sampleSize:number; drawdownP50Pct:number; drawdownP95Pct:number;
    endingEquityP05:number; endingEquityP50:number; endingEquityP95:number; method:string }|null;
  trades:GoldPaperTrade[]; equityCurve:Array<{at:number;equity:number;drawdownPct:number}>;
  dataQuality:{ inputBars:number; validBars:number; rejectedBars:number; duplicateTimestamps:number;
    gapCount:number; skippedFillGaps:number; analyzedBars:number; analysisErrors:number;
    frameCounts:Record<GoldTimeframe,number>; boundaryCrossingTrades:number };
  newsFilter:"historical_calendar"|"omitted_no_history";
  assumptions:string[]; warnings:string[];
  validation:{ eligibleForLive:false; adequateSample:boolean; reason:string };
};
export type GoldReplayInput = {
  frames:Record<GoldTimeframe,GoldBar[]>; startingEquity?:number; riskPct?:GoldPaperRisk;
  costs?:Partial<Pick<GoldPaperSettings,"spreadUsd"|"slippageUsd"|"commissionPerLot"|"contractSize">>;
  newsHistory?:{ events:GoldNewsEvent[]; coverageStart:number; coverageEnd:number };
  now?:number; maxBars?:number; monteCarloRuns?:number; seed?:number;
};

type Normalized = { bars:GoldBar[]; rejected:number; duplicates:number };
function normalize(input:GoldBar[],ms:number,now:number):Normalized {
  const seen = new Map<number,GoldBar[]>();
  let rejected = 0;
  for (const b of input) {
    if (!b || ![b.t,b.o,b.h,b.l,b.c].every(n=>finite(n)&&n>0) || b.t%ms!==0 || b.t+ms>now ||
      b.h<Math.max(b.o,b.c) || b.l>Math.min(b.o,b.c) || b.h<b.l) { rejected++; continue; }
    seen.set(b.t,[...(seen.get(b.t)??[]),b]);
  }
  const duplicates = [...seen.values()].filter(v=>v.length>1).length;
  const bars = [...seen.values()].filter(v=>v.length===1).map(v=>({...v[0]})).sort((a,b)=>a.t-b.t);
  rejected += [...seen.values()].filter(v=>v.length>1).reduce((n,v)=>n+v.length,0);
  return {bars,rejected,duplicates};
}

export function researchMetrics(trades:GoldPaperTrade[],startingEquity:number):GoldResearchMetrics {
  let equity=startingEquity,peak=startingEquity,maxDrawdownPct=0,gains=0,lossesUsd=0;
  let wins=0,losses=0,breakeven=0,netR=0,totalCosts=0;
  for (const t of trades) {
    equity=equity+t.pnl; peak=Math.max(peak,equity);
    maxDrawdownPct=Math.max(maxDrawdownPct,peak>0?(peak-equity)/peak*100:0);
    if(t.pnl>1e-8){wins++;gains+=t.pnl;}else if(t.pnl<-1e-8){losses++;lossesUsd-=t.pnl;}else breakeven++;
    netR+=t.netR; totalCosts+=t.costUsd;
  }
  return {totalTrades:trades.length,wins,losses,breakeven,winRatePct:trades.length?round(wins/trades.length*100):null,
    netPnl:round(equity-startingEquity),netR:round(netR),expectancyR:trades.length?round(netR/trades.length):null,
    profitFactor:lossesUsd>0?round(gains/lossesUsd):null,maxDrawdownPct:round(maxDrawdownPct),
    totalCosts:round(totalCosts),startingEquity,endingEquity:round(equity)};
}

function randomSource(seed:number) {
  let value=seed>>>0;
  return ()=>{value+=0x6d2b79f5;let z=value;z=Math.imul(z^(z>>>15),z|1);z^=z+Math.imul(z^(z>>>7),z|61);return ((z^(z>>>14))>>>0)/4294967296;};
}
const quantile = (list:number[],p:number) => {const a=[...list].sort((x,y)=>x-y);return a[Math.min(a.length-1,Math.floor((a.length-1)*p))];};
export function monteCarloGold(trades:GoldPaperTrade[],settings:GoldPaperSettings,runs=300,seed=20261206):GoldResearchReport["monteCarlo"] {
  if(trades.length<5) return null;
  const simulations=Math.min(1_000,Math.max(100,Math.floor(runs))),rng=randomSource(seed);
  const endings:number[]=[],drawdowns:number[]=[];
  for(let n=0;n<simulations;n++) {
    let equity=settings.startingEquity,peak=equity,maxDrawdown=0;
    for(let i=0;i<trades.length;i++) {
      const r=trades[Math.floor(rng()*trades.length)].netR;
      equity=equity*(1+r*settings.riskPct/100); peak=Math.max(peak,equity);
      maxDrawdown=Math.max(maxDrawdown,peak>0?(peak-equity)/peak*100:100);
      if(equity<=0)break;
    }
    endings.push(equity);drawdowns.push(maxDrawdown);
  }
  return {simulations,seed:seed>>>0,sampleSize:trades.length,drawdownP50Pct:round(quantile(drawdowns,.5)),
    drawdownP95Pct:round(quantile(drawdowns,.95)),endingEquityP05:round(quantile(endings,.05)),
    endingEquityP50:round(quantile(endings,.5)),endingEquityP95:round(quantile(endings,.95)),
    method:"Seeded IID bootstrap of net trade R with fixed fractional risk. Trading stops if modeled equity reaches zero or below. Serial dependence, gaps, and daily pauses are not reconstructed; these scenarios are not forecasts."};
}

/** Strictly causal fixed-rule replay. The analyzer hook exists for deterministic behavioral tests. */
export function replayGold(input:GoldReplayInput,analyze:(input:GoldAnalyzeInput)=>GoldSnapshot=analyzeGold):GoldResearchReport {
  const settings=paperSettings({startingEquity:input.startingEquity,riskPct:input.riskPct,...input.costs});
  const now=input.now??Date.now();
  if(!finite(now)||now<=0) throw new Error("research_clock_invalid");
  const tfKeys=Object.keys(FRAME_MS) as GoldTimeframe[];
  const normalized=Object.fromEntries(tfKeys.map(tf=>[tf,normalize(input.frames[tf]??[],FRAME_MS[tf],now)])) as Record<GoldTimeframe,Normalized>;
  const maxBars=Math.max(1,Math.min(5_000,Math.floor(input.maxBars??5_000)));
  const m5=normalized.m5.bars.slice(-maxBars);
  const splitIndex=Math.floor(m5.length*.7),splitAt=m5[splitIndex]?.t??null;
  const initialMetrics=researchMetrics([],settings.startingEquity);
  const report:GoldResearchReport={version:"om-gold-research-v1",mode:"historical_model",generatedAt:now,
    status:m5.length>=100?"complete":"insufficient_data",period:{from:m5[0]?.t??null,to:m5.at(-1)?m5.at(-1)!.t+FRAME_MS.m5:null,bars:m5.length,splitAt},
    settings,summary:initialMetrics,inSample:initialMetrics,holdout:initialMetrics,
    walkForward:{method:"Three consecutive holdout windows with unchanged rules. No parameter optimization or retraining.",windows:[],profitableWindows:0},
    monteCarlo:null,trades:[],equityCurve:[],
    dataQuality:{inputBars:input.frames.m5?.length??0,validBars:m5.length,rejectedBars:normalized.m5.rejected,
      duplicateTimestamps:normalized.m5.duplicates,gapCount:0,skippedFillGaps:0,analyzedBars:0,analysisErrors:0,
      frameCounts:Object.fromEntries(tfKeys.map(tf=>[tf,normalized[tf].bars.length])) as Record<GoldTimeframe,number>,boundaryCrossingTrades:0},
    newsFilter:input.newsHistory?"historical_calendar":"omitted_no_history",
    assumptions:[
      "Reference OHLC candles, not broker tick fills. Signals are evaluated at completed M5 closes and filled at the next contiguous M5 open.",
      "Causal analysis windows retain at most 900 M5, 600 M15, 320 H1, and 160 H4 completed candles at each decision.",
      "A candle touching both stop and TP2 is scored as a stop. Stops may gap adversely; favorable gaps do not improve target fills.",
      "Full position exits at TP2; TP1 and TP3 are reference levels. One modeled position at a time, 0.01-lot steps, maximum 100 lots.",
      `Costs: $${settings.spreadUsd.toFixed(2)} full spread + $${settings.slippageUsd.toFixed(2)} slippage per side + $${settings.commissionPerLot.toFixed(2)} round-trip commission per modeled ${settings.contractSize}-oz lot.`,
      "Sizing uses current equity; gross realized losses consume a fixed 2% UTC-day allowance, and winning trades do not replenish it.",
      "Drawdown uses realized equity at trade closes. Intrabar unrealized drawdown is not measured by this report.",
      "The chronological split uses 70% of M5 bars as the earlier segment and 30% as holdout. Trades crossing the split are excluded from both segment metrics; segment equity ignores their unrealized exposure and later P&L, so segmented equity is not an independent account simulation.",
      "Any open position at the history endpoint is marked closed at the final reference close with modeled exit costs; it is labeled end_of_data.",
    ],warnings:[],validation:{eligibleForLive:false,adequateSample:false,reason:"Research results cannot enable live execution."}};
  report.warnings.push("This zero-delay benchmark assumes an immediate fill. The scanner waits for candle confirmation and a fresh quote. Entry eligibility and outcomes can change with delay.");
  if(!input.newsHistory) {
    const note="Historical news filtering is omitted because a point-in-time calendar was not supplied. These results do not validate the production news guard.";
    report.warnings.push(note); report.assumptions.push(note);
  }
  if(m5.length<100) report.warnings.push("Fewer than 100 completed M5 candles are available; the sample is insufficient for a strategy assessment.");
  if(!m5.length) return report;
  let equity=settings.startingEquity,peak=equity,position:GoldPaperPosition|null=null,pending:GoldPlan|null=null;
  let daily={date:date(m5[0].t),startEquity:equity,realizedLoss:0};
  const consumed=new Set<string>();
  const frameEnds:Record<GoldTimeframe,number>={m5:0,m15:0,h1:0,h4:0};
  const close=(trade:GoldPaperTrade)=>{
    const d=date(trade.closedAt);
    if(d>daily.date) daily={date:d,startEquity:equity,realizedLoss:0};
    equity=round(equity+trade.pnl);daily.realizedLoss=round(daily.realizedLoss+Math.max(0,-trade.pnl));
    report.trades.push(trade);position=null;peak=Math.max(peak,equity);
    report.equityCurve.push({at:trade.closedAt,equity,drawdownPct:round(peak>0?(peak-equity)/peak*100:0)});
  };
  report.equityCurve.push({at:m5[0].t,equity,drawdownPct:0});
  for(let i=0;i<m5.length;i++) {
    const bar=m5[i],asOf=bar.t+FRAME_MS.m5;
    if(date(bar.t)>daily.date) daily={date:date(bar.t),startEquity:equity,realizedLoss:0};
    if(i>0&&bar.t!==m5[i-1].t+FRAME_MS.m5) report.dataQuality.gapCount++;
    if(pending&&!position) {
      const contiguous=i>0&&bar.t===m5[i-1].t+FRAME_MS.m5;
      if(!contiguous) report.dataQuality.skippedFillGaps++;
      if(contiguous&&pending.signalAt<=bar.t&&pending.expiresAt>bar.t&&!consumed.has(pending.id)) {
        const remaining=daily.startEquity*settings.dailyLossLimitPct/100-daily.realizedLoss;
        const opened=openPaperPosition(pending,bar.o,bar.t,equity,remaining,settings);
        if(opened.position){position=opened.position;consumed.add(pending.id);}
      }
      pending=null;
    }
    if(position) {
      const trade=resolvePaperBar(position,bar,settings);
      if(trade) close(trade);
    }
    // Truncate every timeframe by its own CLOSE time. Future higher-frame closes cannot leak into a decision.
    const frames=Object.fromEntries(tfKeys.map(tf=>{
      const all=normalized[tf].bars;
      while(frameEnds[tf]<all.length&&all[frameEnds[tf]].t+FRAME_MS[tf]<=asOf)frameEnds[tf]++;
      return [tf,all.slice(Math.max(0,frameEnds[tf]-FRAME_WINDOW[tf]),frameEnds[tf])];
    })) as Record<GoldTimeframe,GoldBar[]>;
    const history=input.newsHistory;
    const news=history?{available:true,checkedAt:asOf,events:history.events.filter(e=>e.at>=asOf-86_400_000&&e.at<=asOf+86_400_000),
      coverageStart:history.coverageStart,coverageEnd:history.coverageEnd,source:"Supplied historical calendar"}:
      {available:true,checkedAt:asOf,events:[],coverageStart:asOf-15*MINUTE,coverageEnd:asOf+15*MINUTE,
        source:"Research-only assumption: historical news filter omitted"};
    try {
      const snapshot=analyze({now:asOf,frames,news});report.dataQuality.analyzedBars++;
      if(!position&&equity>0&&snapshot.status!=="blocked"&&snapshot.health.fresh&&snapshot.session.marketOpen&&snapshot.news.status==="clear") {
        pending=snapshot.candidates.filter(c=>c.status==="ready"&&c.plan)
          .map(c=>c.plan!).find(p=>p.signalAt===asOf&&p.expiresAt>asOf&&!consumed.has(p.id))??null;
      }
    }catch{report.dataQuality.analysisErrors++;pending=null;}
  }
  if(position) {
    const last=m5.at(-1)!,dir=(position as GoldPaperPosition).side==="buy"?1:-1;
    close(closePaperPosition(position,last.c-dir*(settings.spreadUsd/2+settings.slippageUsd),last.t+FRAME_MS.m5,"end_of_data",settings));
  }
  report.summary=researchMetrics(report.trades,settings.startingEquity);
  if(splitAt!==null) {
    const earlier=report.trades.filter(t=>t.closedAt<=splitAt);
    const later=report.trades.filter(t=>t.openedAt>=splitAt);
    const holdoutEquity=settings.startingEquity+earlier.reduce((n,t)=>n+t.pnl,0);
    report.inSample=researchMetrics(earlier,settings.startingEquity);
    report.holdout=researchMetrics(later,holdoutEquity);
    report.dataQuality.boundaryCrossingTrades=report.trades.filter(t=>t.openedAt<splitAt&&t.closedAt>splitAt).length;
    const holdoutBars=m5.slice(splitIndex),windowSize=Math.max(1,Math.ceil(holdoutBars.length/3));
    for(let n=0;n<3;n++) {
      const subset=holdoutBars.slice(n*windowSize,(n+1)*windowSize);if(!subset.length)continue;
      const from=subset[0].t,to=subset.at(-1)!.t+FRAME_MS.m5;
      const trades=report.trades.filter(t=>t.openedAt>=from&&t.closedAt<=to);
      const initial=settings.startingEquity+report.trades.filter(t=>t.closedAt<=from).reduce((sum,t)=>sum+t.pnl,0);
      report.walkForward.windows.push({from,to,metrics:researchMetrics(trades,initial)});
    }
    report.walkForward.profitableWindows=report.walkForward.windows.filter(w=>w.metrics.netPnl>0).length;
  }
  report.monteCarlo=monteCarloGold(report.trades,settings,input.monteCarloRuns,input.seed);
  report.validation.adequateSample=report.trades.length>=100&&report.holdout.totalTrades>=30;
  report.validation.reason=report.validation.adequateSample?
    "The minimum reporting sample is met. Broker execution quality, independent holdout periods, complete news history, and forward paper observation are still required; live execution remains disabled.":
    "Fewer than 100 total trades or 30 holdout trades. This sample is insufficient to assess reliability; live execution remains disabled.";
  if(!report.validation.adequateSample) report.warnings.push(report.validation.reason);
  if(report.dataQuality.rejectedBars) report.warnings.push(`${report.dataQuality.rejectedBars} invalid, future, or duplicate M5 rows were excluded.`);
  if(report.dataQuality.gapCount) report.warnings.push(`${report.dataQuality.gapCount} M5 gaps were detected; pending entries were skipped across gaps. Open-position gap risk is modeled conservatively at the next observed open.`);
  if(report.dataQuality.analysisErrors) report.warnings.push(`${report.dataQuality.analysisErrors} analysis steps failed and produced no entries.`);
  return report;
}
