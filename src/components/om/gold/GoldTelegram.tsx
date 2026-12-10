"use client";

import { useEffect, useState } from "react";
import type { ForwardEvidence } from "@/lib/gold/forwardEvidence";
import { Send } from "lucide-react";

const labels = { original:"Original", aggressive:"Aggressive", fiveDayBreak:"5-day breakout", alignedSweep:"Trend sweep" };
type Feed = {profile:keyof typeof labels; open:string|null; closed:number|null; fresh:boolean; evidence:ForwardEvidence|null};
type FeedStatus = {
  enabled:boolean; channel_title:string|null; mainAvailable:boolean;
  last: {profile:string; opened_at:string; delivery:string}|null;
  feeds:Feed[]; trials:Feed[]|null;
};

const usd = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
function ForwardResults({feed}:{feed:Feed}){
  const e = feed.evidence;
  const status = !e ? "Journal unavailable" : !feed.fresh ? "Awaiting scanner" :
    !e.running ? "Entries paused" : e.open?.toUpperCase() || "Watching";
  return <article className="gold-forward-result">
    <header><h3>{labels[feed.profile]}</h3><span>{status}</span></header>
    {e ? <>
      <p>Since {new Date(e.since).toLocaleDateString()} · {e.count} closed · {e.wins} wins · {e.days} trading {e.days===1?"day":"days"}</p>
      <dl>
        <div><dt>Net P&amp;L</dt><dd>{e.netUsd===null?"—":usd.format(e.netUsd)}</dd></div>
        <div><dt>Mean per trade</dt><dd>{e.meanR===null?"—":e.meanR.toFixed(3)+" R"}</dd></div>
        <div><dt>Profit factor</dt><dd>{e.profitFactor===null?"—":e.profitFactor.toFixed(2)}</dd></div>
        <div><dt>Max. drawdown</dt><dd>{e.maxDrawdownPct===null?"—":e.maxDrawdownPct.toFixed(2)+"%"}</dd></div>
        <div><dt>Net at 2× costs</dt><dd>{e.doubleCostNetUsd===null?"—":usd.format(e.doubleCostNetUsd)}</dd></div>
      </dl>
      {e.ambiguous>0&&<p>Ambiguous entry candles counted as stops · {e.ambiguous}</p>}
    </> : <p>Waiting for a complete, reconciled paper journal.</p>}
  </article>;
}

export function GoldTelegram(){
  const [data,setData]=useState<FeedStatus|null>(null);
  const [main,setMain]=useState(false),[chat,setChat]=useState("");
  const [verified,setVerified]=useState<{id:string;title:string}|null>(null);
  const [error,setError]=useState(""),[busy,setBusy]=useState(false);
  const url="/api/gold/telegram";
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try {
        const r=await fetch(url,{cache:"no-store"});
        if(r.status===403||r.status===401){if(active){setData(null);setError("");}return;}
        if(!r.ok)throw new Error();
        const value=await r.json();
        if(active){setData(value);setError(e=>e==="Could not refresh Telegram settings."?"":e);}
      } catch {if(active){setData(null);setError("Could not refresh Telegram settings.");}}
    };
    void load();
    const id=setInterval(()=>void load(),30_000);
    return ()=>{active=false;clearInterval(id);};
  },[]);
  async function change(action:"verify"|"enable"|"pause"){
    setBusy(true);setError("");
    try{
      const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,main,chat:chat.trim(),confirmId:verified?.id})});
      const value=await r.json();
      if(!r.ok)throw new Error(value.detail||"Unable to change Telegram settings.");
      if(action==="verify")setVerified(value);
      else{
        setData(d=>d&&({...d,enabled:value.enabled,channel_title:verified?.title??d.channel_title}));
        setVerified(null);setChat("");
      }
    }catch(e){setError(e instanceof Error?e.message:"Unable to change Telegram settings.");}
    finally{setBusy(false);}
  }
  if(!data)return error?<p role="alert" className="gold-inline-error">{error}</p>:null;
  return <section className="gold-context-card gold-telegram" aria-labelledby="gold-tg-title">
    <div className="gold-section-heading">
      <h2 id="gold-tg-title"><Send size={17}/>Telegram signals</h2>
      <span className="gold-state" data-state={data.enabled?"ready":"waiting"}><i/>{data.enabled?"Enabled":"Off"}</span>
    </div>
    <p>Original follows the Gold rules. Aggressive adds sweeps of the previous hour’s high or low. Each feed tracks a separate paper account. Neither places broker orders.</p>
    {data.last&&<p>Last paper signal · {data.last.profile} · {new Date(data.last.opened_at).toLocaleString()} · {data.last.delivery==="sent"?"Telegram accepted":data.last.delivery==="disabled"?"Delivery off":data.last.delivery==="claimed"?"Delivery unconfirmed":data.last.delivery}</p>}
    {data.enabled?<div className="gold-feed-controls"><strong>{data.channel_title}</strong>
      <button className="gold-button" disabled={busy} onClick={()=>void change("pause")}>Pause Telegram</button></div>:<>
      <div className="gold-feed-controls">
        <select aria-label="Telegram destination" value={main?"main":"custom"} disabled={busy} onChange={e=>{setMain(e.target.value==="main");setVerified(null);setError("");}}>
          <option value="custom">Choose a chat</option>{data.mainAvailable&&<option value="main">Main One Mission channel</option>}
        </select>
        {!main&&<input aria-label="Telegram chat ID or username" placeholder="@channel or chat ID" autoComplete="off" maxLength={33}
          value={chat} disabled={busy} onChange={e=>{setChat(e.target.value);setVerified(null);setError("");}}/>}
        <button type="button" className="gold-button" disabled={busy||(!main&&!chat.trim())} onClick={()=>void change("verify")}>Verify chat</button>
      </div>
      {verified?<div className="gold-feed-controls"><strong>{verified.title} · {verified.id}</strong>
        <button className="gold-button gold-button-primary" disabled={busy} onClick={()=>void change("enable")}>Enable both paper feeds</button></div>
        :<p>Give the One Mission bot permission to post. Verification sends no message.</p>}
    </>}
    <div className="gold-forward">
      <div className="gold-section-heading">
        <h2>Forward test</h2><span className="gold-state" data-state="waiting"><i/>Paper only</span>
      </div>
      <div className="gold-forward-grid">{data.feeds.map(f=><ForwardResults key={f.profile} feed={f}/>)}</div>
      <div className="gold-section-heading">
        <h2>Private experiments</h2><span className="gold-state" data-state="waiting"><i/>No Telegram</span>
      </div>
      <p>M15 · 0.25% paper risk per trade · 20:30 UTC exit</p>
      <p>Breakout needs a close beyond the prior 460 trading bars. Trend sweep needs a four-hour sweep and reclaim aligned with the trend. Both lost money in 2020–23 testing.</p>
      {data.trials ? <div className="gold-forward-grid">{data.trials.map(f=><ForwardResults key={f.profile} feed={f}/>)}</div>
        : <p>Experiment results unavailable.</p>}
      <p>Closed trades on live market data include modeled costs. Broker fills are unverified. These results never activate live orders.</p>
      <details><summary>How to read the results</summary>
        <p>R measures each result against its planned risk. Profit factor divides total gains by total losses and stays blank until a loss. Drawdown uses closed equity. The 2× estimate charges the same costs again with sizes and fills fixed. Small samples cannot establish profitability.</p>
      </details>
    </div>
    {error&&<p role="alert" className="gold-inline-error">{error}</p>}
  </section>;
}
