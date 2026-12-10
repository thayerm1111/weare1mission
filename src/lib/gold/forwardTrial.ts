import { goldMarketOpen } from "./engine";
import { advancePaper, closePaperPosition, createPaperState, recordClose, setPaperRunning,
  validatePaperState, validPaperBar, type GoldPaperQuote } from "./paper";
import type { GoldAnalyzeInput, GoldPlan, GoldSnapshot } from "./types";
import type { GoldAdmin } from "./store";
import { structuralPlans, trialPlans, type Probe } from "./validationModel";

const minute=60_000, m5=5*minute, m15=15*minute, day=86400000;
const start=(t:number)=>t-t%day;
const profiles=["fiveDayBreak","alignedSweep"] as const;
type Profile=typeof profiles[number];
type Stored={profile:Profile;revision:number;state:unknown;last_signal:number};
type Scan={input:GoldAnalyzeInput;snapshot:GoldSnapshot;quote:GoldPaperQuote|null;now:number};

function paperPlan(s:Probe):GoldPlan {
  const dir=s.side==="buy"?1:-1;
  return {mode:"paper",symbol:s.symbol,id:s.id,side:s.side,
    strategy:s.version.endsWith("alignedSweep")?"liquidity_sweep":"trend_continuation",
    signalAt:s.signalAt,expiresAt:s.signalAt+2*minute,entry:s.entry,sl:s.sl,
    tp1:s.entry+dir*s.distance,tp2:s.tp,tp3:s.entry+dir*s.distance*3,
    riskPerUnit:s.distance,rewardRisk:2,targetBasis:"Research only • fixed 2R",
    referenceLevel:s.entry,invalidation:"Stop or 20:30 UTC"};
}

// These journals are independent of member settings, the broadcast service and broker accounts.
export function stepTrial(row:Stored,{input,snapshot,quote,now}:Scan) {
  const prior=row.revision===0 && row.state===null
    ? setPaperRunning(createPaperState(now,{riskPct:.25}),true,now) : validatePaperState(row.state);
  if(!profiles.includes(row.profile)||!prior||!Number.isSafeInteger(row.revision)||row.revision<0||
    !Number.isSafeInteger(row.last_signal)||row.last_signal<0||prior.settings.riskPct!==.25||
    prior.settings.startingEquity!==10000||prior.updatedAt>now)throw Error("invalid_trial");
  let last_signal=row.last_signal;
  const position=prior.position;
  const cutoff=position?start(position.openedAt)+1230*minute:Infinity;
  const bars=input.frames.m5.filter(b=>b.t+m5<=cutoff && b.t+m5<=now);
  // Do not credit a price across a hole in the exit record. Wait for candle backfill.
  if(position){
    const seen=new Set<number>();
    let next=Math.max(position.openedAt-position.openedAt%m5,(prior.lastProcessedBarAt??0)+m5);
    for(const b of bars){
      if(b.t<next)continue;
      if(!validPaperBar(b)||seen.has(b.t))throw Error("bad_trial_candle");
      seen.add(b.t);
    }
    for(;next+m5<=Math.min(cutoff,now-120_000);next+=m5)
      if(!seen.has(next))throw Error("trial_history_gap");
    if(now>=cutoff && !bars.some(b=>b.t===cutoff-m5 && validPaperBar(b)))throw Error("awaiting_cutoff");
  }
  let plan:GoldPlan|null=null;
  const candles=input.frames.m15.filter(b=>b.t+m15<=now&&goldMarketOpen(b.t));
  const at=(candles.at(-1)?.t??0)+m15;
  const entries=prior.trades.filter(t=>t.openedAt>=start(now)).length;
  // One attempt only at the first observation 60–119 s after the M15 close.
  // No optimization by retrying until the quote becomes favorable.
  if(!position&&entries<2&&at>last_signal&&at>=prior.createdAt&&now-at>=minute&&now-at<2*minute){
    last_signal=at;
    const history=candles.slice(row.profile==="fiveDayBreak"?-461:-81);
    if(history.every((b,i)=>validPaperBar(b)&&b.t%m15===0&&(!i||b.t>history[i-1].t))&&
       quote&&quote.at>=at+minute&&goldMarketOpen(now)&&snapshot.status!=="blocked"&&
       snapshot.health.fresh&&snapshot.news.status==="clear"&&snapshot.session.marketOpen){
      const s=row.profile==="fiveDayBreak"?structuralPlans(history).fiveDayBreak:trialPlans(history).alignedSweep;
      if(s&&s.signalAt===at)plan=paperPlan(s);
    }
  }
  // Never allow Original's candidates to enter an experimental book.
  const candidates:GoldSnapshot["candidates"]=plan?[{strategy:plan.strategy,label:row.profile,status:"ready",
    side:plan.side,rules:[],reasons:[],plan}]:[];
  const state=advancePaper(prior,{now,bars,quote:now>=cutoff?null:quote,snapshot:{...snapshot,candidates}});
  const p=state.position;
  if(p&&now>=cutoff){
    const last=bars.find(b=>b.t===cutoff-m5);
    if(!last||!p.entryBarChecked)throw Error("incomplete_session");
    const exit=last.c-(p.side==="buy"?1:-1)*(state.settings.spreadUsd/2+state.settings.slippageUsd);
    recordClose(state,closePaperPosition(p,exit,cutoff,"session_exit",state.settings));
  }
  if(!validatePaperState(state))throw Error("invalid_trial_result");
  return {state,last_signal};
}

export async function runValidation(admin:GoldAdmin,input:GoldAnalyzeInput,snapshot:GoldSnapshot,quote:GoldPaperQuote|null){
  const table="gold_validation_accounts";
  const stored=await admin.from(table).select("profile,revision,last_signal,state").abortSignal(AbortSignal.timeout(2500));
  if(stored.error||!stored.data)throw Error("trial_storage_unavailable");
  return Object.fromEntries(await Promise.all(profiles.map(async profile=>{
    const row=stored.data.find(r=>r.profile===profile);
    if(!row)return [profile,"missing"];
    try{
      const now=Date.now();
      const next=stepTrial(row,{input,snapshot,quote,now});
      const saved=await admin.from(table).update({...next,revision:row.revision+1,updated_at:new Date(now).toISOString()})
        .eq("profile",profile).eq("revision",row.revision).select("revision").abortSignal(AbortSignal.timeout(2500)).single();
      return [profile,saved.error?"conflict":next.state.position?"tracking":"watching"];
    }catch{return [profile,"awaiting_valid_journal_or_bars"];}
  })));
}
