"use client";

import { SendToLiveButton } from "@/components/stream/SendToLiveButton";
import { toolStreamDraft } from "@/lib/stream-tool-drafts";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert, Clock3, Crosshair, ExternalLink, Globe2, Layers3, Loader2, LockKeyhole, Pause, Play, Radio, RefreshCw, ShieldCheck, TrendingDown, TrendingUp, Waves } from "lucide-react";
import type { GoldBar, GoldCandidate, GoldMacroFeed, GoldSnapshot, GoldStrategy, GoldTimeframe } from "@/lib/gold/types";
import type { GoldPaperState } from "@/lib/gold/paper";
import type { GoldResearchReport } from "@/lib/gold/research";
import { useExperienceMode } from "../experience";
import { GoldChart, type ChartLevel, type ChartZone } from "./GoldChart";
import { GoldResearch } from "./GoldResearch";
import { GoldBrokerLink } from "./GoldBrokerLink";
import { GoldTelegram } from "./GoldTelegram";
import "./gold.css";

type GoldStatus = {
  analysis: GoldSnapshot | null; frames: Record<GoldTimeframe,GoldBar[]>;
  paper: GoldPaperState | null;
  health: { status: "ok" | "waiting" | "degraded"; message: string };
  access: { active: boolean; canManageSignals?: boolean; canUseAlgo?: boolean };
  worker: { lastHeartbeat: string | null; stale: boolean };
  quote?: {price:number;at:number;source:string}|null;
  research?: GoldResearchReport | null;
};
const FRAMES: { key: GoldTimeframe; label: string; role: string }[] = [
  { key:"h4",label:"4H",role:"Direction" },{key:"h1",label:"1H",role:"Structure"},{key:"m15",label:"15M",role:"Location"},{key:"m5",label:"5M",role:"Entry"},
];
const STRATEGIES: {key:GoldStrategy;label:string;short:string;icon:typeof Globe2}[] = [
  {key:"london_breakout",label:"London breakout",short:"Asia range → London expansion",icon:Globe2},
  {key:"liquidity_sweep",label:"Liquidity sweep",short:"Sweep → reclaim → reversal",icon:Waves},
  {key:"trend_continuation",label:"Trend continuation",short:"Trend → pullback → confirmation",icon:TrendingUp},
];
const LIQUIDITY_LABELS = {previous_day_high:"PDH",previous_day_low:"PDL",asia_high:"Asia H",asia_low:"Asia L",equal_highs:"EQH",equal_lows:"EQL"};
const money = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:2});
const price = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
const dateTime = (value: number | string | null | undefined) => value == null ? "Not recorded" : new Date(value).toLocaleString("en-US",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false,timeZone:"UTC"})+" UTC";
const stampDate = (value:number) => new Date(value).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
const validMacroTime = (value:number|null|undefined):value is number => typeof value==="number"&&Number.isFinite(value)&&value>0&&Number.isFinite(new Date(value).getTime());
const age = (at: number | null | undefined,now:number) => {if(!at||!now)return "Waiting for market data"; const s=Math.max(0,Math.round((now-at)/1000));return s<60?`${s}s ago`:s<3600?`${Math.floor(s/60)}m ago`:`${Math.floor(s/3600)}h ago`;};
const biasLabel = (value: string | undefined) => value === "bullish" ? "Bullish" : value === "bearish" ? "Bearish" : value === "range" ? "Range" : "Reading";
const biasIcon = (value: string | undefined) => value === "bullish" ? TrendingUp : value === "bearish" ? TrendingDown : Waves;
function validStatus(value: unknown): value is GoldStatus {
  if(!value||typeof value!=="object")return false;
  const data=value as GoldStatus;
  if(!data.health||typeof data.health.message!=="string"||!data.access||typeof data.access.active!=="boolean"||!data.worker)return false;
  if(data.analysis!==null&&(!data.analysis||data.analysis.symbol!=="XAUUSD"||data.analysis.mode!=="paper"||!Array.isArray(data.analysis.candidates)||!data.analysis.structures||!data.analysis.health||!data.analysis.session||!data.analysis.news))return false;
  return data.paper===null||!!data.paper&&data.paper.mode==="paper"&&typeof data.paper.running==="boolean"&&Array.isArray(data.paper.trades)&&!!data.paper.settings&&!!data.paper.daily;
}
function CandidateStatus({candidate,fresh,now}:{candidate:GoldCandidate|undefined;fresh:boolean;now:number}) {
  const state = candidate?.status === "ready" && (!fresh || !candidate.plan || candidate.plan.expiresAt <= now) ? "held" : candidate?.status ?? "waiting";
  return <span className="gold-state" data-state={state}><i/>{state==="ready"?"Paper setup ready":state==="blocked"||state==="held"?"Entry held":"Watching"}</span>;
}
function Emblem(){return <span className="gold-emblem" aria-hidden="true"><svg viewBox="0 0 40 40"><path d="M20 4 35 13v14L20 36 5 27V13Z"/><path d="m5 13 15 9 15-9M20 22v14M12.5 8.5 27.5 18M12.5 26.5l7.5-4.5"/></svg></span>;}

function MacroProvenance({feed,at,hasValue,daily=false,label}:{feed?:GoldMacroFeed;at?:number|null;hasValue:boolean;daily?:boolean;label:string}) {
  let sourceHref:string|undefined;
  try {const url=new URL(feed?.sourceUrl??"");if(url.protocol==="https:"&&!url.username&&!url.password)sourceHref=url.href;}catch{/* No source link is inferred. */}
  const state=hasValue?(feed?.status??"observed"):"unavailable";
  return <div className="gold-macro-provenance">
    <span className="gold-macro-feed-state" data-status={state}><i/>{state==="cached"?"Cached observation":state==="unavailable"?"Unavailable":"Observed"}</span>
    <small>{validMacroTime(at)?`${daily?"Observation date":"Quote time"}: ${daily?stampDate(at):dateTime(at)}`:hasValue?"Observation time unavailable":"Awaiting a verified observation"}</small>
    {feed?.source&&(sourceHref?<a href={sourceHref} target="_blank" rel="noopener noreferrer" aria-label={`View ${feed.source} source for ${label} (opens in a new tab)`}>{feed.source}<ExternalLink size={11} aria-hidden="true"/></a>:<small>{feed.source}</small>)}
    <small>{validMacroTime(feed?.checkedAt)?`Checked ${dateTime(feed.checkedAt)}`:"Source check not yet recorded"}</small>
    {feed?.error&&<small className="gold-macro-feed-note">{feed.error}</small>}
  </div>;
}

export function GoldWorkspace() {
  const {isSimple}=useExperienceMode();
  const [data,setData]=useState<GoldStatus|null>(null);
  const [loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false);
  const [error,setError]=useState(""),[actionError,setActionError]=useState(""),[notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false),[now,setNow]=useState(0),[receivedAt,setReceivedAt]=useState(0);
  const [strategy,setStrategy]=useState<GoldStrategy>("london_breakout"),[timeframe,setTimeframe]=useState<GoldTimeframe>("m5");
  const [riskPct,setRiskPct]=useState(.5);
  const [journalLimit,setJournalLimit]=useState(20);
  const pending=useRef<AbortController|null>(null);
  const savedRisk=useRef<number|null>(null);
  const refresh=useCallback(async()=>{
    pending.current?.abort();const controller=new AbortController();pending.current=controller;
    setRefreshing(true);
    try{
      const response=await fetch("/api/gold/status",{cache:"no-store",signal:controller.signal});
      const result=await response.json().catch(()=>null);
      if(!response.ok||!validStatus(result))throw new Error(result?.detail||result?.message||(response.status===401?"Sign in to view your gold workspace.":response.status===403?"Your One Mission membership needs to be active to use this workspace.":"Gold market data is temporarily unavailable. Please refresh."));
      if(!controller.signal.aborted){setData(result);setReceivedAt(Date.now());setError("");if(result.paper&&(result.paper.running||savedRisk.current!==result.paper.settings.riskPct)){setRiskPct(result.paper.settings.riskPct);savedRisk.current=result.paper.settings.riskPct;}}
    }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:"Unable to refresh gold.");}
    finally{if(!controller.signal.aborted){setLoading(false);setRefreshing(false);}}
  },[]);
  useEffect(()=>{setNow(Date.now());void refresh();const tick=setInterval(()=>setNow(Date.now()),1000);const poll=setInterval(()=>{if(document.visibilityState==="visible")void refresh();},30_000);const visible=()=>{if(document.visibilityState==="visible")void refresh();};document.addEventListener("visibilitychange",visible);return()=>{clearInterval(tick);clearInterval(poll);pending.current?.abort();document.removeEventListener("visibilitychange",visible);};},[refresh]);
  const analysis=data?.analysis??null,paper=data?.paper??null;
  const referenceQuote=data?.quote&&Number.isFinite(data.quote.price)&&Number.isFinite(data.quote.at)&&now-data.quote.at<=15_000&&now-data.quote.at>=-2_000&&!error?data.quote:null;
  const fresh=!!analysis?.health.fresh&&!error&&now>0&&receivedAt>0&&now-receivedAt<65_000&&now-analysis.asOf<90_000;
  const newsUsable=!!analysis?.news.checkedAt&&!error&&receivedAt>0&&now-receivedAt<65_000&&now-analysis.news.checkedAt<=900_000;
  const candidate=analysis?.candidates.find(c=>c.strategy===strategy);
  const plan=candidate?.plan??null;
  const planCurrent=!!plan&&candidate?.status==="ready"&&fresh&&plan.expiresAt>now;
  const shareDraft=toolStreamDraft({symbol:plan?.symbol,side:plan?.side,entry:plan?.entry,stop:plan?.sl,targets:plan?[plan.tp1,plan.tp2,plan.tp3]:[],
    generatedAt:plan?.signalAt,expiresAt:plan?.expiresAt,headline:`Gold Automation · Paper only · ${candidate?.label??"Setup"}`,
    entryCondition:plan?`Paper research scenario only. ${plan.invalidation}`:null});
  const structure=analysis?.structures[timeframe];
  const Direction=biasIcon(analysis?.overallBias);
  const chartLevels:ChartLevel[]=(analysis?.liquidity??[]).map(l=>({id:l.id,label:LIQUIDITY_LABELS[l.kind],price:l.price,kind:"liquidity"}));
  if(planCurrent&&plan)chartLevels.push({id:"entry",label:"ENTRY",price:plan.entry,kind:"entry"},{id:"sl",label:"SL",price:plan.sl,kind:"stop"},...([plan.tp1,plan.tp2,plan.tp3] as number[]).map((value,i)=>({id:`tp${i+1}`,label:`TP${i+1}`,price:value,kind:"target" as const})));
  const chartZones:ChartZone[]=(analysis?.zones??[]).filter(z=>z.timeframe===timeframe).map(z=>({id:z.id,label:z.kind==="fvg"?"FVG":"Order block",low:z.low,high:z.high,kind:z.kind}));
  const blockers=analysis?.health.blockers??[];
  async function changePaper(action:"start"|"pause"){
    if(busy)return;setBusy(true);setActionError("");setNotice("");
    try{
      const response=await fetch("/api/gold/paper",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action,...(action==="start"?{riskPct}:{})})});
      const result=await response.json().catch(()=>null);
      if(!response.ok)throw new Error(result?.detail||result?.message||"Paper automation could not be updated.");
      setNotice(action==="start"?"Paper automation started. Qualified setups will be recorded by the background worker.":"New paper entries are paused. Any open paper trade continues to be tracked.");
      await refresh();
    }catch(err){setActionError(err instanceof Error?err.message:"Paper automation could not be updated.");}finally{setBusy(false);}
  }
  return <div className="gold-workspace" aria-busy={loading}>
    <header className="gold-header"><div className="gold-brand"><Emblem/><div><p className="gold-eyebrow">ONE MISSION / XAUUSD</p><h1>Gold Automation<span>01</span></h1><p className="gold-subtitle">Market intelligence. Defined rules. Measured risk.</p></div></div><div className="gold-header-actions"><span className="gold-mode-badge"><ShieldCheck size={14}/>Paper automation</span><button className="gold-icon-button" type="button" aria-label="Refresh gold workspace" onClick={()=>void refresh()} disabled={refreshing}><RefreshCw size={17} className={refreshing?"gold-spin":""}/></button></div></header>
    {data?.access.canUseAlgo && <Link href="/portal/gold/algo" className="gold-button gold-button-primary" style={{alignSelf:"flex-start", width:"fit-content"}}><ShieldCheck size={16}/> Gold Algo · Connect TradeLocker <ArrowRight size={15}/></Link>}
    {error&&<div className="gold-alert" role="alert"><CircleAlert size={18}/><span>{error}</span><button type="button" onClick={()=>void refresh()}>Retry</button></div>}
    {!error&&data?.health.status!=="ok"&&data?.health.message&&<div className="gold-service-note"><Radio size={16}/><span>{data.health.message}</span></div>}
    <div className="gold-overview-grid">
      <section className="gold-market-card" aria-labelledby="gold-market-title">
        <div className="gold-market-top"><span className="gold-kicker"><Activity size={14}/>GOLD INTELLIGENCE</span><span className="gold-feed-state" data-fresh={fresh}><i/>{analysis?.session.marketOpen===false?"Market closed":fresh?"Market data current":loading?"Connecting":"Waiting for data"}</span></div>
        <div className="gold-market-body"><div><p id="gold-market-title" className="gold-market-label">GOLD / U.S. DOLLAR</p><div className="gold-price">{price(referenceQuote?.price??analysis?.price)}<span>USD</span></div><p className="gold-price-source">{referenceQuote?"Reference market quote":"Completed 5-minute close"} · {age(referenceQuote?.at??analysis?.priceAt,now)}</p></div><div className="gold-direction" data-direction={analysis?.overallBias??"unknown"}><Direction size={35} strokeWidth={1.5}/><span>{biasLabel(analysis?.overallBias)}</span><small>Higher timeframe bias</small></div></div>
        <div className="gold-market-summary"><span className="gold-small-ring"/><p>{loading?"Building your gold market view…":blockers[0]??(analysis?.status==="ready"?"A rule-based setup has completed its checks. Review its entry and risk below.":analysis?"Watching for the next setup to complete its rules.":"Market analysis will appear once the feed is available.")}</p></div>
        <div className="gold-frame-strip" aria-label="Multi-timeframe market structure">{FRAMES.map(f=>{const s=analysis?.structures[f.key],Icon=biasIcon(s?.bias);return <button key={f.key} type="button" aria-pressed={timeframe===f.key} onClick={()=>setTimeframe(f.key)}><span className="gold-frame-label">{f.label}<small>{f.role}</small></span><span data-direction={s?.bias??"unknown"}><Icon size={17}/>{biasLabel(s?.bias)}</span></button>;})}</div>
      </section>
      <section className="gold-paper-card" aria-labelledby="gold-paper-title"><div className="gold-section-heading"><div><p className="gold-eyebrow">AUTOMATION</p><h2 id="gold-paper-title">Paper account</h2></div><span className="gold-state" data-state={paper?.running&&!data?.worker.stale?"ready":"waiting"}><i/>{paper?.running?(data?.worker.stale?"Waiting for worker":"Running"):"Paused"}</span></div><div className="gold-paper-balance"><span>Simulated equity</span><strong>{money(paper?.equity)}</strong><small>{paper?`Started with ${money(paper.settings.startingEquity)}`:"Paper account initializes when the service is ready."}</small></div><div className="gold-risk-settings"><label htmlFor="gold-risk">Risk per trade</label><select id="gold-risk" value={riskPct} onChange={e=>setRiskPct(Number(e.target.value))} disabled={busy||!!paper?.running||!!paper?.position}><option value={.25}>0.25%</option><option value={.5}>0.5%</option><option value={1}>1%</option></select></div><dl className="gold-paper-facts"><div><dt>Daily loss limit</dt><dd>{paper?.settings.dailyLossLimitPct??2}%</dd></div><div><dt>Maximum open trades</dt><dd>1</dd></div><div><dt>{paper && paper.daily.date!==new Date(now||Date.now()).toISOString().slice(0,10)?"Last recorded day loss":"Loss used today"}</dt><dd>{money(paper?.daily.realizedLoss)}</dd></div></dl><button type="button" className="gold-button gold-button-primary" onClick={()=>void changePaper(paper?.running?"pause":"start")} disabled={busy||loading||!data?.access.active||!paper||!!error||(!paper.running&&!!data?.worker.stale)}>{busy?<Loader2 size={17} className="gold-spin"/>:paper?.running?<Pause size={16}/>:<Play size={16}/>} {busy?"Updating…":paper?.running?"Pause new entries":"Start paper automation"}</button>{actionError&&<p role="alert" className="gold-inline-error">{actionError}</p>}{notice&&<p role="status" className="gold-inline-notice">{notice}</p>}<p className="gold-paper-footnote"><LockKeyhole size={12}/>Simulated orders. Real-money execution is locked.</p></section>
    </div>

    {data?.access.active && <GoldBrokerLink />}
    <section className="gold-strategies" aria-labelledby="gold-strategies-title"><div className="gold-section-heading"><div><p className="gold-eyebrow">THREE SYSTEMATIC PLAYBOOKS</p><h2 id="gold-strategies-title">What gold is setting up.</h2></div><span className="gold-muted">Select a strategy to inspect</span></div><div className="gold-strategy-grid">{STRATEGIES.map(item=>{const c=analysis?.candidates.find(c=>c.strategy===item.key),passed=c?.rules.filter(r=>r.passed).length??0,total=c?.rules.length??0;const Icon=item.icon;return <button type="button" key={item.key} className="gold-strategy-card" aria-pressed={strategy===item.key} onClick={()=>setStrategy(item.key)}><div className="gold-strategy-top"><span className="gold-strategy-icon"><Icon size={20}/></span><CandidateStatus candidate={c} fresh={fresh} now={now}/></div><h3>{item.label}</h3><p>{item.short}</p><div className="gold-rule-meter"><span style={{width:`${total?passed/total*100:0}%`}}/></div><div className="gold-strategy-bottom"><span>{total?`${passed} / ${total} checks complete`:"Waiting for analysis"}</span><ArrowRight size={16}/></div></button>;})}</div></section>

    <div className="gold-desk-grid"><section className="gold-chart-card" aria-label="Gold price chart"><div className="gold-chart-heading"><div><h2>XAUUSD <span>{timeframe.toUpperCase()}</span></h2><p>{structure?.summary??"Structure, liquidity and your selected strategy."}</p></div><div className="gold-timeframes" role="group" aria-label="Chart timeframe">{FRAMES.map(f=><button key={f.key} type="button" aria-pressed={timeframe===f.key} onClick={()=>setTimeframe(f.key)}>{f.label}</button>)}</div></div><GoldChart bars={data?.frames?.[timeframe]??[]} levels={chartLevels} zones={chartZones} timeframe={timeframe.toUpperCase()} stale={!fresh}/></section>
      <section className="gold-setup-card" aria-labelledby="gold-setup-title"><div className="gold-section-heading"><div><p className="gold-eyebrow">SELECTED PLAYBOOK</p><h2 id="gold-setup-title">{candidate?.label??STRATEGIES.find(s=>s.key===strategy)?.label}</h2></div></div><CandidateStatus candidate={candidate} fresh={fresh} now={now}/>{plan?<><div className="gold-plan-direction" data-direction={plan.side==="buy"?"bullish":"bearish"}>{plan.side==="buy"?<ArrowUpRight size={24}/>:<ArrowDownRight size={24}/>}<strong>{plan.side.toUpperCase()} {planCurrent?"GOLD":"REFERENCE"}</strong><span>{plan.rewardRisk.toFixed(2)}R</span></div><dl className="gold-plan-levels">{[["Entry",plan.entry],["Stop loss",plan.sl],["TP1",plan.tp1],["TP2 · paper exit",plan.tp2],["TP3",plan.tp3]].map(([label,value])=><div key={label} data-kind={String(label).startsWith("TP")?"target":label==="Stop loss"?"stop":"entry"}><dt>{label}</dt><dd>{price(Number(value))}</dd></div>)}</dl><p className="gold-plan-expiry">{planCurrent?`Valid until ${dateTime(plan.expiresAt)}`:"Reference plan · new entries held"}</p></>:<div className="gold-no-plan"><Crosshair size={28} strokeWidth={1.25}/><strong>Let the setup develop.</strong><p>{candidate?.reasons[0]??"The engine will show entry, stop and targets when this strategy has a valid setup."}</p></div>}
      <SendToLiveButton source="gold" sourceId={plan?.id} draft={shareDraft??undefined} eligible={!!shareDraft}/>
      <details className="gold-checks" open={!isSimple}><summary>Strategy checklist<span>{candidate?.rules.filter(r=>r.passed).length??0}/{candidate?.rules.length??0}<ChevronDown size={14}/></span></summary><ol>{candidate?.rules.map(rule=><li key={rule.id} data-passed={rule.passed}><span className="gold-check-icon">{rule.passed?<Check size={12}/>:<span/>}</span><div><strong>{rule.label}</strong><p>{rule.detail}</p></div></li>)??<li>Waiting for the first market read.</li>}</ol></details>{plan&&!isSimple&&<p className="gold-invalidation"><b>Invalidation</b>{plan.invalidation}</p>}</section></div>

    <div className="gold-context-grid"><section className="gold-context-card"><div className="gold-section-heading"><h2><Clock3 size={17}/>Session intelligence</h2></div><div className="gold-session-grid"><div data-active={analysis?.session.active.some(s=>/asia|tokyo/i.test(s))}><small>ASIA</small><strong>{analysis?.session.asiaRangeComplete?"Range set":"Building range"}</strong><span>00:00–07:00 UTC</span></div><div data-active={analysis?.session.londonEntryWindow}><small>LONDON</small><strong>{analysis?.session.londonLocalTime??"—"}</strong><span>{analysis?.session.londonEntryWindow?"Entry window open":"08:00–10:00 local"}</span></div><div data-active={analysis?.session.active.some(s=>/new.?york/i.test(s))}><small>NEW YORK</small><strong>{analysis?.session.newYorkLocalTime??"—"}</strong><span>New York local time</span></div></div><p className="gold-context-note">{analysis?.session.explanation??"Session windows use their stated timezone and account for daylight saving time."}</p></section>
      <section className="gold-context-card"><div className="gold-section-heading"><h2><ShieldCheck size={17}/>Event protection</h2><span className="gold-state" data-state={newsUsable&&analysis?.news.status==="clear"?"ready":"blocked"}><i/>{newsUsable&&analysis?.news.status==="clear"?"Clear":analysis?.news.status==="blocked"?"News hold":"Checking feed"}</span></div><p className="gold-context-note">{analysis?.news.reason??"Entries require a current economic calendar."}</p><div className="gold-event-list">{analysis?.news.events.filter(e=>e.currency==="USD"&&e.at>=now-900_000).slice(0,3).map(e=><div key={e.id}><span className="gold-event-impact" data-impact={e.impact}/><div><strong>{e.title}</strong><small>{dateTime(e.at)}</small></div></div>)}{analysis?.news.status==="clear"&&!analysis.news.events.some(e=>e.currency==="USD"&&e.at>=now-900_000)&&<p>No upcoming USD events in the verified feed window.</p>}</div><p className="gold-data-source">Calendar checked {age(analysis?.news.checkedAt,now)}</p></section></div>

    <section className="gold-macro-section" aria-labelledby="gold-macro-title">
      <div className="gold-section-heading"><div><p className="gold-eyebrow">MACRO CONTEXT</p><h2 id="gold-macro-title">The bigger picture.</h2></div><span className="gold-muted">Reference observations · no entry signal</span></div>
      <div className="gold-macro-grid">
        <div><span>U.S. dollar index</span><strong>{price(analysis?.macro.dollarIndex)}</strong><small>DXY · delayed reference quote</small>
          <MacroProvenance feed={analysis?.macro.dollarIndexFeed} at={analysis?.macro.dollarIndexAt} hasValue={typeof analysis?.macro.dollarIndex==="number"&&Number.isFinite(analysis.macro.dollarIndex)} label="U.S. dollar index"/>
        </div>
        <div><span>10-year real yield</span><strong>{typeof analysis?.macro.realYield10y==="number"&&Number.isFinite(analysis.macro.realYield10y)?`${analysis.macro.realYield10y.toFixed(2)}%`:"—"}</strong><small>Daily TIPS yield observation</small>
          <MacroProvenance feed={analysis?.macro.realYieldFeed} at={analysis?.macro.realYieldAt} hasValue={typeof analysis?.macro.realYield10y==="number"&&Number.isFinite(analysis.macro.realYield10y)} daily label="10-year TIPS real yield"/>
        </div>
        <div className="gold-macro-source"><span><Radio size={15}/>Source status</span><p>{analysis?.macro.note??"Macro observations have not been supplied. No values are inferred."}</p><small>{analysis?.macro.source??"Awaiting verified sources"}</small><small>{validMacroTime(analysis?.macro.observedAt)?`Checked ${dateTime(analysis.macro.observedAt)}`:"Source checks pending"}</small></div>
      </div>
    </section>

    <section className="gold-journal-card" aria-labelledby="gold-journal-title"><div className="gold-section-heading"><div><p className="gold-eyebrow">EVERY OUTCOME COUNTS</p><h2 id="gold-journal-title">Paper trade journal</h2></div><span className="gold-muted">{paper?.trades.length??0} completed · {paper?.position?"1 open":"0 open"}</span></div>{paper?.position&&<div className="gold-open-position"><span className="gold-position-tag"><Activity size={15}/>OPEN PAPER TRADE</span><strong data-direction={paper.position.side==="buy"?"bullish":"bearish"}>{paper.position.side.toUpperCase()} XAUUSD</strong><dl><div><dt>Entry</dt><dd>{price(paper.position.entry)}</dd></div><div><dt>Stop</dt><dd>{price(paper.position.sl)}</dd></div><div><dt>Exit target</dt><dd>{price(paper.position.tp2)}</dd></div><div><dt>Risk</dt><dd>{money(paper.position.riskUsd)}</dd></div></dl></div>}{paper?.trades.length?<div className="gold-table-scroll"><table className="gold-journal-table"><thead><tr><th>Closed (UTC)</th><th>Strategy</th><th>Side</th><th>Entry / exit</th><th>Result</th><th>Net P&amp;L</th></tr></thead><tbody>{[...paper.trades].reverse().slice(0,journalLimit).map(trade=><tr key={trade.id}><td>{dateTime(trade.closedAt).replace(" UTC","")}</td><td>{STRATEGIES.find(s=>s.key===trade.strategy)?.label??trade.strategy}</td><td><span data-direction={trade.side==="buy"?"bullish":"bearish"}>{trade.side.toUpperCase()}</span></td><td>{price(trade.entry)}<span className="gold-table-secondary">{price(trade.exit)}</span></td><td>{trade.ambiguousEntryBar?"Ambiguous stop":trade.outcome==="target"?"Target":trade.outcome==="stop"?"Stopped":"Marked to market"}<span className="gold-table-secondary">{trade.netR.toFixed(2)}R</span>{trade.ambiguousEntryBar&&<details className="gold-trade-resolution"><summary>Entry timing uncertain</summary><p>{trade.resolutionNote??"The entry candle touched the stop, but the wick may have preceded the fill. Conservatively scored as a modeled stop."}</p></details>}</td><td data-direction={trade.pnl>=0?"bullish":"bearish"}>{money(trade.pnl)}</td></tr>)}</tbody></table></div>:<div className="gold-empty-journal"><Layers3 size={27} strokeWidth={1.2}/><div><strong>Your record starts with the first qualified setup.</strong><p>Every simulated trade appears here, including losses and modeled trading costs.</p></div></div>}{paper&&paper.trades.length>journalLimit&&<button type="button" className="gold-button gold-journal-more" onClick={()=>setJournalLimit(limit=>Math.min(paper.trades.length,limit+50))}>Show {Math.min(50,paper.trades.length-journalLimit)} more trades<ChevronDown size={13}/></button>}<p className="gold-paper-model-note">Paper fills use sampled reference prices and completed candles. An entry-candle stop with uncertain timing is marked as an ambiguous modeled stop; its extremes cannot establish a target win. Brief moves between samples may be missed. Full positions exit at TP2.</p><div className="gold-journal-footer"><span>{paper?.lastDecision??"Start paper automation to record qualified gold setups."}</span><span>Worker {data?.worker.stale?"awaiting heartbeat":data?.worker.lastHeartbeat?age(Date.parse(data.worker.lastHeartbeat),now):"not yet observed"}</span></div></section>

    {data?.access.canManageSignals&&<GoldTelegram/>}
    <GoldResearch enabled={data?.access.active===true} initialReport={data?.research??null}/>
    <footer className="gold-workspace-footer"><span><ShieldCheck size={14}/>Paper first. Research every rule.</span><p>This version models orders and costs. It does not place broker orders or establish a proven trading edge.</p><Link href="/portal/academy">Build your gold knowledge<ArrowRight size={14}/></Link></footer>
  </div>;
}
