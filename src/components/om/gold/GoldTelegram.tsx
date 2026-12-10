"use client";

import { useEffect, useState } from "react";
import { Send } from "lucide-react";

type FeedStatus = {
  enabled:boolean; channel_title:string|null; mainAvailable:boolean;
  last: {profile:string; opened_at:string; delivery:string}|null;
  feeds:{profile:string; open:string|null; closed:number; fresh:boolean}[];
};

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
        if(r.status===403)return;
        if(!r.ok)throw new Error();
        const value=await r.json();
        if(active)setData(value);
      } catch {if(active)setError("Could not refresh Telegram settings.");}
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
    <div className="gold-feed-summary">{data.feeds.map(f=><span key={f.profile}><b>{f.profile==="original"?"Original":"Aggressive"}</b> · {f.fresh?f.open?.toUpperCase()||"Watching":"Awaiting scanner"} · {f.closed} closed</span>)}</div>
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
    {error&&<p role="alert" className="gold-inline-error">{error}</p>}
  </section>;
}
