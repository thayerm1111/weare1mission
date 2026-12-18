"use client";
import { useEffect, useState } from "react";
import { COST, RISK, type Book } from "@/lib/eurusd/engine";
import css from "./paper.module.css";

type Data = {book:Book; revision:number; checkedAt:string; accounts:{end:string;usd:number;at:string}[]; accountError:boolean};
const stamp=(t:number)=>new Date(t*1000).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const signed=(x:number,d=1)=>(x>0?"+":"")+x.toFixed(d);
const usd=(n:number)=>n.toLocaleString("en-US",{style:"currency",currency:"USD"});

export default function PaperDesk(){
  const [data,set]=useState<Data|null>(null), [err,error]=useState(false), [busy,save]=useState(false);
  const [scale,setScale]=useState(""), [now,clock]=useState(0);
  async function refresh(){
    try{
      const res=await fetch("/api/eurusd",{cache:"no-store"});
      if(!res.ok) throw Error();
      const next:Data=await res.json();
      set(prev=>!prev||next.revision>=prev.revision?next:prev);
      error(false); clock(Date.now()/1000);
    } catch {error(true);}
  }
  useEffect(()=>{void refresh();const id=setInterval(refresh,30000);return()=>clearInterval(id);},[]);
  async function toggle(){
    if(!data||busy) return;
    save(true);
    try {
      const res=await fetch("/api/eurusd",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({enabled:!data.book.enabled,revision:data.revision})});
      await refresh();
      if(!res.ok) error(true);
    }catch{error(true);} finally{save(false);}
  }
  const s=data?.book;
  const lag=!s?.last || now-s.last>720;
  const pos=s?.position;
  const account=data?.accounts.find(a=>a.end===scale && scale!=="");
  const risk=(account?.usd??10000)*RISK;
  return <main className={css.desk}>
    <header><div><small>ONE MISSION &nbsp; / &nbsp; PAPER TRADING</small><h1>EUR/USD</h1></div>
      <a href="/portal/trading?view=flow">Flow accounts ↗</a></header>
    <p>Five-minute simulation · No broker orders</p>
    {err && <p role="alert">Could not verify the latest state. <button onClick={refresh}>Refresh</button></p>}
    {!err && !s && <p role="status">Checking the paper account…</p>}
    {s && data && <>
      <section className={css.panel}>
        <header><strong role="status">{err?"Status unavailable":s.frozen?"Review required":!s.enabled?"Entries paused":lag?"Waiting for data":pos?"Paper trade open":s.pending?"Entry pending":"Scanning"}</strong>
          <button onClick={toggle} disabled={err||busy||s.frozen}>{busy?"Saving…":s.enabled?"Pause entries":"Resume entries"}</button></header>
        <p>{lag&&s.enabled&&!s.frozen?"Market closed or feed delayed. New entries require a current candle.":s.reason}</p>
        {pos&&<p><b>{pos.side===1?"Buy":"Sell"} · {pos.entry.toFixed(5)}</b> &nbsp; Stop {pos.stop.toFixed(5)} &nbsp; Target {pos.target.toFixed(5)}</p>}
        <small>Last bar close {s.last?stamp(s.last+300):"pending"} · Local time</small>
      </section>
      <h2>Forward results</h2>
      <div className={css.grid}>{[
        ["Net pips",signed(s.net)],["Win rate",s.count?(100*s.wins/s.count).toFixed(1)+"%":"—"],
        ["Closed",s.count],["Max drawdown",s.drawdown.toFixed(2)+"R"]
      ].map(([k,v])=><div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
      <p>Closed simulations since launch. Each includes {COST} pips in estimated costs. One R is the planned loss at the stop including costs.</p>
      <section className={css.panel}>
        <label htmlFor="equity">Size the simulation with a balance</label>
        <select id="equity" value={scale} onChange={e=>setScale(e.target.value)}>
          <option value="">$10,000 paper balance</option>
          {data.accounts.map((a,i)=><option key={i} value={a.end}>Flow demo · •{a.end} · {usd(a.usd)}</option>)}
        </select>
        <p>0.10% per trade · {usd(risk)} at risk · {usd(risk*s.totalR)} modeled net</p>
        <small>{data.accountError?"Demo balances unavailable.":account?"Demo snapshot from "+stamp(Date.parse(account.at)/1000)+".":"Choose a connected USD demo account to see its scale."} Display only. Applies one fixed balance to the entire history.</small>
      </section>
      <h2>Recent trades</h2>
      {s.trades.length===0?<p>No closed trades yet. Results appear after the first exit.</p>:
      s.trades.slice(0,20).map(x=><details key={x.at}><summary>{stamp(x.at)} · {x.side===1?"Buy":"Sell"} <strong>{signed(x.pips)} pips</strong></summary>
        <p>{x.entry.toFixed(5)} → {x.exit.toFixed(5)} · {x.reason} · {signed(x.r,2)}R</p>
        <small>Stop {x.stop.toFixed(5)} · Target {x.target.toFixed(5)} · Exit bar closed {stamp(x.end)}</small></details>)}
      <details><summary>How entries and exits work</summary>
        <p>Scans closed candles around the clock. Entries require a weekday signal from 01:00 to 18:55 UTC, two aligned moving averages, and a pullback that reverses with the trend. A simulated order waits one full candle and skips large price changes.</p>
        <p>One position at a time. Up to four starts per UTC day, stopping after two losses. The target is twice the stop distance before costs. Exit after four hours or at the close of the 20:00 UTC bar, whichever comes first.</p>
        <p>Pausing cancels pending simulations and keeps tracking an open position. Broker spreads, fills and slippage can differ from the model.</p>
      </details>
    </>}
  </main>;
}
