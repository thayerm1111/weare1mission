"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, BarChart3, Download, FlaskConical, Layers3, Loader2, ShieldCheck, Shuffle } from "lucide-react";
import type { GoldResearchMetrics, GoldResearchReport } from "@/lib/gold/research";

const money=(value:number)=>value.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:2});
const fixed=(value:number|null,places=2)=>value===null?"—":value.toFixed(places);
const stamp=(value:number|null)=>value===null?"—":new Date(value).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
function validReport(raw:unknown):raw is GoldResearchReport {
  if(!raw||typeof raw!=="object")return false;
  const r=raw as GoldResearchReport;
  return r.mode==="historical_model"&&!!r.summary&&Number.isFinite(r.summary.totalTrades)&&Number.isFinite(r.summary.netPnl)&&
    !!r.holdout&&!!r.inSample&&!!r.period&&!!r.settings&&Array.isArray(r.equityCurve)&&Array.isArray(r.assumptions)&&Array.isArray(r.warnings)&&
    !!r.validation&&r.validation.eligibleForLive===false;
}
function EquityChart({report}:{report:GoldResearchReport}){
  const rows=report.equityCurve.filter(p=>[p.at,p.equity].every(Number.isFinite));
  const chart=useRef<SVGSVGElement>(null),[width,setWidth]=useState(620);
  useEffect(()=>{if(!chart.current)return;const observer=new ResizeObserver(entries=>setWidth(Math.max(280,Math.round(entries[0].contentRect.width))));observer.observe(chart.current);return()=>observer.disconnect();},[rows.length]);
  if(!rows.length)return <p className="gold-research-note">No equity path is available for this sample.</p>;
  const w=width,h=220,l=8,r=60,t=15,b=28;
  const low=Math.min(...rows.map(p=>p.equity),report.settings.startingEquity),high=Math.max(...rows.map(p=>p.equity),report.settings.startingEquity);
  const margin=Math.max(report.settings.startingEquity*.003,(high-low)*.12),min=low-margin,max=high+margin;
  const from=rows[0].at,to=Math.max(from+1,rows.at(-1)!.at);
  const x=(at:number)=>l+(at-from)/(to-from)*(w-l-r),y=(equity:number)=>t+(max-equity)/(max-min)*(h-t-b);
  const d=rows.map((p,i)=>`${i?"L":"M"}${x(p.at).toFixed(1)},${y(p.equity).toFixed(1)}`).join(" ");
  return <svg ref={chart} className="gold-equity-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Modeled equity from ${money(report.settings.startingEquity)} to ${money(report.summary.endingEquity)}. Closed trades with costs only.`}>
    {[0,1,2,3].map(i=>{const value=min+(max-min)*i/3;return <g key={i}><line x1={l} x2={w-r} y1={y(value)} y2={y(value)} className="gold-equity-grid"/><text x={w-r+8} y={y(value)+3}>{Math.round(value).toLocaleString("en-US")}</text></g>;})}
    {report.period.splitAt!==null&&report.period.splitAt>=from&&report.period.splitAt<=to&&<g><line x1={x(report.period.splitAt)} x2={x(report.period.splitAt)} y1={t} y2={h-b} className="gold-equity-grid"/><text x={x(report.period.splitAt)+5} y={t+6}>Holdout</text></g>}
    <path d={d} className="gold-equity-line"/>{rows.length===1&&<circle cx={x(rows[0].at)} cy={y(rows[0].equity)} r={3} fill="#6ca9d8"/>}
    <text x={l} y={h-5}>{stamp(from)}</text><text x={w-r} y={h-5} textAnchor="end">{stamp(to)}</text>
  </svg>;
}
function SampleComparison({report}:{report:GoldResearchReport}){
  const rows:{label:string;value:(m:GoldResearchMetrics)=>string}[]=[
    {label:"Trades",value:m=>String(m.totalTrades)},
    {label:"Net result",value:m=>money(m.netPnl)},
    {label:"Expectancy",value:m=>m.expectancyR===null?"—":`${m.expectancyR.toFixed(2)}R`},
    {label:"Profit factor",value:m=>fixed(m.profitFactor)},
    {label:"Max drawdown",value:m=>`${m.maxDrawdownPct.toFixed(2)}%`},
  ];
  return <table className="gold-research-table"><thead><tr><th>Metric</th><th>Earlier 70%</th><th>Holdout 30%</th></tr></thead><tbody>{rows.map(row=><tr key={row.label}><td>{row.label}</td><td>{row.value(report.inSample)}</td><td>{row.value(report.holdout)}</td></tr>)}</tbody></table>;
}
export function GoldResearch({enabled=true,initialReport=null}:{enabled?:boolean;initialReport?:GoldResearchReport|null}){
  const [report,setReport]=useState<GoldResearchReport|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{if(validReport(initialReport))setReport(current=>!current||initialReport.generatedAt>current.generatedAt?initialReport:current);},[initialReport]);
  async function run(){
    if(busy||!enabled)return;
    const controller=new AbortController();pending.current=controller;setBusy(true);setError("");
    try{
      const response=await fetch("/api/gold/research",{method:"POST",headers:{"content-type":"application/json"},body:"{}",signal:controller.signal});
      const out=await response.json().catch(()=>null);
      if(!response.ok||!validReport(out?.report))throw new Error(out?.detail||out?.message||"Research could not be completed. Please try again when history is available.");
      if(!controller.signal.aborted)setReport(out.report);
    }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:"Research is temporarily unavailable.");}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  function download(){if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download=`one-mission-gold-research-${new Date(report.generatedAt).toISOString().slice(0,10)}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1_000);}
  return <section className="gold-research-card" aria-labelledby="gold-research-title"><div className="gold-research-intro"><div><p className="gold-eyebrow">RESEARCH LAB</p><h2 id="gold-research-title">Test the rules against history.</h2><p>Replay the three strategies on available XAUUSD candles, including modeled spreads, slippage and commission. Compare the earlier sample with a chronological holdout.</p></div><div className="gold-research-actions">{report&&<button type="button" className="gold-button" onClick={download} aria-label="Download gold research report"><Download size={15}/></button>}<button type="button" className="gold-button" onClick={()=>void run()} disabled={busy||!enabled}>{busy?<Loader2 size={15} className="gold-spin"/>:<FlaskConical size={15}/>} {busy?"Running replay…":report?"Run again":"Run research"}{!busy&&<ArrowRight size={13}/>}</button></div></div>
    {error&&<p className="gold-inline-error" role="alert">{error}</p>}
    {!report?<div className="gold-research-empty"><span><BarChart3 size={14}/>Causal historical replay</span><span><Layers3 size={14}/>Chronological holdout</span><span><Shuffle size={14}/>Monte Carlo sampling</span><span><ShieldCheck size={14}/>Trading costs included</span></div>:<>
      <p className="gold-research-window">{stamp(report.period.from)} – {stamp(report.period.to)} · {report.period.bars.toLocaleString("en-US")} completed M5 candles · {report.summary.totalTrades} modeled trades · {report.newsFilter==="historical_calendar"?"Historical event filter included":"Historical news filter omitted"}</p>
      <div className="gold-research-metrics"><div><span>Net modeled return</span><strong data-direction={report.summary.netPnl>=0?"bullish":"bearish"}>{money(report.summary.netPnl)}</strong><small>After modeled costs</small></div><div><span>Win rate</span><strong>{report.summary.winRatePct===null?"—":`${report.summary.winRatePct.toFixed(1)}%`}</strong><small>{report.summary.wins} wins · {report.summary.losses} losses</small></div><div><span>Expectancy</span><strong>{report.summary.expectancyR===null?"—":`${report.summary.expectancyR.toFixed(2)}R`}</strong><small>Mean net R per trade</small></div><div><span>Profit factor</span><strong>{fixed(report.summary.profitFactor)}</strong><small>{report.summary.profitFactor===null?"No measurable loss denominator":"Gross gains / gross losses"}</small></div><div><span>Max drawdown</span><strong>{report.summary.maxDrawdownPct.toFixed(2)}%</strong><small>Closed-trade equity</small></div><div><span>Modeled costs</span><strong>{money(report.summary.totalCosts)}</strong><small>Spread, slippage, commission</small></div></div>
      <div className="gold-research-detail"><div><h3>Modeled equity path</h3><EquityChart report={report}/><p className="gold-research-note">{report.summary.totalTrades?"The curve shows this sample’s completed outcomes. It is not a forecast.":"No trades qualified in this sample. A flat curve is not evidence of profitable or low-risk behavior."}</p></div><div><h3>Chronological sample comparison</h3><SampleComparison report={report}/><p className="gold-research-note">{report.validation.reason}</p>{report.walkForward&&<p className="gold-research-note">{report.walkForward.profitableWindows} / {report.walkForward.windows.length} consecutive holdout windows had positive modeled P&amp;L. Rules remain fixed across windows.</p>}</div></div>
      <div className="gold-monte-carlo"><Shuffle size={19}/><div><strong>Monte Carlo robustness</strong>{report.monteCarlo?<><p>{report.monteCarlo.simulations.toLocaleString("en-US")} seeded resamples of {report.monteCarlo.sampleSize} recorded trade outcomes. The 95th-percentile drawdown was {report.monteCarlo.drawdownP95Pct.toFixed(2)}%; the median was {report.monteCarlo.drawdownP50Pct.toFixed(2)}%.</p><p>Ending equity: {money(report.monteCarlo.endingEquityP05)} at the 5th percentile, {money(report.monteCarlo.endingEquityP50)} at the median, {money(report.monteCarlo.endingEquityP95)} at the 95th percentile.</p><p>{report.monteCarlo.method}</p></>:<p>At least five modeled trades are needed to generate resampled scenarios. No robustness result has been inferred.</p>}</div></div>
      <details className="gold-research-limitations" open={report.warnings.length>0}><summary>Model assumptions and data quality{report.warnings.length?` · ${report.warnings.length} notes`:""}</summary><ul>{report.warnings.map((warning,i)=><li key={`w-${i}`}>{warning}</li>)}{report.assumptions.map((assumption,i)=><li key={`a-${i}`}>{assumption}</li>)}<li>{report.dataQuality.rejectedBars} M5 candles rejected; {report.dataQuality.gapCount} history gaps; {report.dataQuality.skippedFillGaps} fills skipped across gaps.</li></ul></details>
    </>}
  </section>;
}
