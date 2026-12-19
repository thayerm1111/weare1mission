"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, ArrowRight, CircleAlert, Link2, LockKeyhole, Pause, RefreshCw, ShieldCheck, X } from "lucide-react";
import s from "./algo.module.css";
import GoldLogin from "./GoldLogin";

const api = "/api/ore";
const keyOf = a => a.connectionId + "|" + a.accountId;
const tail = id => String(id).slice(-4);
const pct = n => Number.isFinite(n) ? n + "%" : "—";
const usd = n => Number.isFinite(n) ? n.toLocaleString("en-US",{style:"currency",currency:"USD"}) : "—";
const stamp = t => Number.isFinite(t) && t > 0 ? new Date(t).toLocaleString("en-US",{
  month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZone:"UTC"
}) + " UTC" : "No reading";
const fresh = (t,now,mode) => Number.isFinite(t) && t>0 && now-t>=-5000 && now-t<(["watch","paused"].includes(mode)?95000:35000);
const modeNames = {watch:"Monitor only",armed:"Trading enabled",paused:"Entries paused",review:"Review required",locked:"Locked",stopping:"Closing all"};
const fields = [["risk","Per trade",0.05,0.5],["daily","Daily loss",0.25,2],["trail","Peak drawdown",1,5]];
const defaults = {risk:"0.25",daily:"0.75",trail:"3"};
const flowUrl = "/portal/trading?view=flow";

function Metric({label,children}) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function Confirmation({action,accountId,env,limits,cancel,send}) {
  const ref = useRef(null);
  const [text,setText] = useState("");
  const [ack,setAck] = useState(false);
  const arm = action==="arm", flat = action==="flatten", live = env==="live";
  const phrase = arm ? env.toUpperCase()+" "+tail(accountId) : action.toUpperCase();
  const title = arm ? live ? "Enable real-money trading" : "Enable demo trading" : flat ? "Close the entire account’s positions" : "Reset to monitoring";
  const valid = text === phrase && (!arm || ack);
  useEffect(()=>{
    const el=ref.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog ref={ref} className={s.dialog} aria-labelledby="confirm-title" onCancel={e=>{e.preventDefault();cancel()}}>
    <div className={s.row}>
      <span className={s.eyebrow}>{env || "Account"} · ••••{tail(accountId)}</span>
      <button type="button" aria-label="Cancel" className={s.icon} onClick={cancel}><X size={18}/></button>
    </div>
    <h2 id="confirm-title">{title}</h2>
    {arm ? <>
      <p className={live?s.red:""}>{live?"This allows automatic orders with real money. You can lose money.":"This allows automated orders on your demo account."}</p>
      <p>{pct(limits.risk)} per trade · {pct(limits.daily)} daily loss · {pct(limits.trail)} peak drawdown</p>
      <p>An equity stop or emergency exit can close <strong>every position and cancel every pending order</strong> on this account, including manual trades. Polling, outages, price gaps and slippage can cause losses beyond your limits.</p>
      <label className={s.consent}><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>I authorize this automation on my dedicated USD account. FLOW auto trading and all other automation are off.</label>
    </> : flat ? <p className={s.red}>Request closure of all positions and cancellation of all pending orders on this account, including manual trades. Check TradeLocker until the account is flat.</p> :
      <p>Reset equity limits and return to monitoring only after verifying all positions and orders are closed in TradeLocker. Trading will stay off until you authorize it again.</p>}
    <label className={s.phrase}>Type <strong>{phrase}</strong> to confirm
      <input autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="characters" value={text} onChange={e=>setText(e.target.value)}/>
    </label>
    <div className={s.actions}>
      <button type="button" className={s.secondary} onClick={cancel}>Cancel</button>
      <button type="button" className={(arm&&live)||flat?s.danger:s.primary} disabled={!valid} onClick={()=>{if(valid)send(text)}}>
        {arm?live?"Enable live trading":"Enable demo":flat?"Close all":"Reset lock"}
      </button>
    </div>
  </dialog>;
}

export default function GoldAlgo() {
  const [data,setData]=useState(null), [choice,setChoice]=useState("");
  const [busy,setBusy]=useState(""), [error,setError]=useState(""), [issue,setIssue]=useState("");
  const [denied,setDenied]=useState(false), [now,setNow]=useState(0);
  const [settings,setSettings]=useState(defaults), [modal,setModal]=useState(null);
  const pending=useRef(null), writing=useRef(false), lastKey=useRef(null), lastMode=useRef(null);

  const refresh=useCallback(async()=>{
    if(pending.current || writing.current)return;
    const controller=new AbortController();
    pending.current=controller;
    const timeout=setTimeout(()=>controller.abort(),9000);
    try {
      const res=await fetch(api,{cache:"no-store",signal:controller.signal});
      if(controller!==pending.current)return;
      if(res.status===403 || res.status===401){
        setDenied(true);setData(null);setModal(null);setIssue("");setError("");return;
      }
      const next=await res.json();
      if(controller!==pending.current)return;
      if(!res.ok || !Array.isArray(next?.accounts) || (next.selected!=null && typeof next.selected!=="string"))
        throw new Error("Unavailable");
      if(next.selected!==lastKey.current){
        setSettings(defaults);setModal(null);setChoice("");lastKey.current=next.selected;
      }
      if(next.state?.mode==="paused" && lastMode.current!=="paused" && fields.every(([key])=>Number.isFinite(next.state[key]))){
        setSettings(Object.fromEntries(fields.map(([key])=>[key,String(next.state[key])])));
      }
      lastMode.current=next.state?.mode;

      setData(next);setNow(Date.now());setError("");setDenied(false);
    } catch {
      if(controller===pending.current)setError("Account status unavailable. Verify orders and equity directly in TradeLocker.");
    } finally {
      clearTimeout(timeout);
      if(controller===pending.current)pending.current=null;
    }
  },[]);

  useEffect(()=>{
    const update=()=>{if(document.visibilityState==="visible"){setNow(Date.now());void refresh()}};
    update();
    const timer=setInterval(update,5000),clock=setInterval(()=>setNow(Date.now()),1000);
    document.addEventListener("visibilitychange",update);
    return ()=>{
      clearInterval(timer);clearInterval(clock);
      document.removeEventListener("visibilitychange",update);
      pending.current?.abort();pending.current=null;
    };
  },[refresh]);

  const selected=data?.selected, state=data?.state, mode=state?.mode, position=state?.position;
  const account=data?.accounts.find(a=>keyOf(a)===(selected||choice));
  const [connectionId,accountId]=(selected||choice).split("|");
  const env=account?.environment;
  const money=n=>account?.currency && account.currency!=="USD" ?
    (Number.isFinite(n)?n.toLocaleString("en-US",{maximumFractionDigits:2})+" "+account.currency:"—"):usd(n);
  const limits={risk:Number(settings.risk),daily:Number(settings.daily),trail:Number(settings.trail)};
  const valid=fields.every(([k,,min,max])=>limits[k]>=min && limits[k]<=max) &&
    limits.risk<=limits.daily && limits.daily<=limits.trail;
  const readOK=!error && fresh(state?.tick,now,mode);
  const engineOK=!error && fresh(data?.heartbeat,now,mode);
  const configurable=mode==="watch" || mode==="paused";
  const canClose=state?.authorized===true && ["armed","paused","review","stopping"].includes(mode);
  const quiet=!state?.command && !position && !state?.pending;
  const wider=mode==="paused" && fields.some(([k])=>limits[k]>state?.[k]);
  const canDisconnect=["watch","paused","locked"].includes(mode) && quiet;
  const canReset=["paused","locked","review"].includes(mode) && !state?.command && !position && (!state?.pending||mode==="review");
  const reason=!account ? "This FLOW connection is unavailable. Check the original login." :
    account.blocked || (account.currency!=="USD" ? "Use a dedicated USD account for this strategy." :
    !["live","demo"].includes(env) ? "Account type unavailable." :
    !readOK || !engineOK ? "Waiting for a fresh broker reading and strategy check-in." :
    !quiet ? "Wait for the managed trade or pending request to resolve before enabling entries." :
    wider ? "Paused limits may only be tightened. Reset while flat to review wider limits." :
    !Number.isFinite(state?.equity) || state.equity<=0 ? "Waiting for positive account equity." :
    !valid ? "Use the ranges shown. Per-trade risk cannot exceed daily loss, and daily loss cannot exceed peak drawdown." : "");
  const allowed={
    connect:!selected && !!account && !error && !state,
    arm:configurable && !reason,
    pause:mode==="armed" && !state?.command,
    flatten:canClose && state?.command!=="flatten",
    disconnect:canDisconnect && !error,
    reset:canReset && !error
  };
  const ask=action=>setModal({action,selected,mode,env,expires:Date.now()+120000});
  const showModal=modal && modal.selected===selected && modal.mode===mode && modal.env===env &&
    modal.expires>now && allowed[modal.action] && !busy;
  useEffect(()=>{if(modal&&!showModal)setModal(null)},[modal,showModal]);

  async function act(action,confirm){
    if(writing.current || busy || !connectionId || !accountId || !allowed[action])return;
    if(["arm","reset","flatten"].includes(action) && (!showModal || modal.action!==action || !confirm || Date.now()>=modal.expires))return;
    if(action==="arm" && (!fresh(state?.tick,Date.now(),mode) || !fresh(data?.heartbeat,Date.now(),mode)))return;
    writing.current=true;pending.current?.abort();pending.current=null;
    setBusy(action);setModal(null);setIssue("");
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),15000);
    try {
      const res=await fetch(api,{
        method:"POST",mode:"same-origin",redirect:"error",headers:{"Content-Type":"application/json"},signal:controller.signal,
        body:JSON.stringify({action,connectionId,accountId,...(action==="arm"?limits:{}),confirm})
      });
      const result=await res.json();
      if(!res.ok || result?.ok!==true) setIssue(result?.detail||"The request was declined. Check the account status below.");
    }catch{
      setIssue("Outcome unknown. Check TradeLocker and refresh before retrying.");
    }finally{
      clearTimeout(timer);writing.current=false;
      await refresh();setBusy("");
    }
  }

  return <div className={s.root}>
    <div className={s.shell}>
      <div className={s.row}>
        <Link className={s.link} href="/portal/gold"><ArrowLeft size={15}/> Gold workspace</Link>
        <button type="button" className={s.icon} aria-label="Refresh account status" disabled={!!busy} onClick={refresh}><RefreshCw size={16}/></button>
      </div>
      <header>
        <div className={s.eyebrow}><LockKeyhole size={13}/> One Mission · Private</div>
        <div className={s.row}><h1>Gold Algo</h1><span className={s.symbol}>XAU/USD</span></div>
      </header>
      {denied && <section className={s.card}><h2>Private access only</h2><p>Sign in with an authorized account to view these controls.</p></section>}
      {!denied && !data && !error && <p role="status">Checking TradeLocker accounts…</p>}
      {error && <p role="alert" className={s.alert}>{error}</p>}
      {issue && <p role="alert" className={s.alert}>{issue}</p>}
      {busy && <p role="status" className={s.notice}>Sending request and checking account status…</p>}
      {data && !selected && <>
        <section className={s.card}>
          <h2><Link2 size={19}/> Connect TradeLocker</h2>
          <p>Choose a login you already use in FLOW. Connecting starts read-only monitoring and leaves FLOW settings unchanged.</p>
          {data.accounts.length ? <>
            <label className={s.phrase}>Trading account
              <select value={account?choice:""} onChange={e=>{setChoice(e.target.value);setIssue("")}} disabled={!!busy}>
                <option value="">Choose an account</option>
                {data.accounts.map(a=><option key={keyOf(a)} value={keyOf(a)}>
                  {a.label} · Account {a.accNum}{a.blocked?" · Monitor only":""}
                </option>)}
              </select>
            </label>
            {account?.blocked && <p className={s.red}>{account.blocked}</p>}
            <button type="button" className={s.primary} disabled={!!busy||!allowed.connect} onClick={()=>act("connect")}>Connect for monitoring <ArrowRight size={17}/></button>
          </> : <p>No linked accounts yet. Add a TradeLocker login below.</p>}
          <Link className={s.link} href={flowUrl}>Manage existing accounts <ArrowUpRight size={15}/></Link>
        </section>
        <section className={s.card}><GoldLogin onLinked={refresh}/></section>
        <section className={s.card}>
          <h2><ShieldCheck size={18}/> Before enabling trades</h2>
          <p>Use a dedicated USD account. Turn off FLOW auto trading and other bots on it. An account stop can close all positions and cancel all orders, including manual trades.</p>
          <p>Start with demo to test execution and the equity stops.</p>
        </section>
      </>}
      {data && selected && <>
        <section className={s.card}>
          <div className={s.row}>
            <span className={env==="live"?s.live:s.eyebrow}>{env || "Unavailable"} · ••••{tail(accountId)}</span>
            <strong className={s.badge} data-mode={mode}>{state?.command==="flatten"?"Exit queued":state?.command==="pause"?"Pause queued":state?.dayBlocked&&mode==="armed"?"Daily stop":modeNames[mode]||"Waiting"}</strong>
          </div>
          <p>{account?"TradeLocker · Account "+account.accNum+" · "+account.currency:"Original login unavailable"}</p>
          <div className={s.equity}><span>Account equity</span><b>{money(state?.equity)}</b></div>
          <dl className={s.metrics}>
            <Metric label="Balance">{money(state?.balance)}</Metric>
            <Metric label="Day open">{money(state?.dayStart)}</Metric>
            <Metric label="Peak equity">{money(state?.peak)}</Metric>
          </dl>
          <div className={s.readings}>
            <div className={readOK?s.good:s.red}>{readOK?"Broker read":"Broker stale"} · {stamp(state?.tick)}</div>
            <div className={engineOK?"":s.red}>{engineOK?"Strategy check":"Strategy stale"} · {stamp(data.heartbeat)}</div>
          </div>
          {(!readOK||!engineOK) && <p className={s.red}>Values may be outdated. Verify the account in TradeLocker. Automated exits may be delayed.</p>}
          {state?.command && <p role="status" className={s.alert}>{state.command==="flatten"?"Exit requested. Check all positions and orders in TradeLocker until confirmed.":"Pause requested. Check for confirmation before assuming entries have stopped."}</p>}
          {state?.dayBlocked && <p className={s.notice}>Today’s entries are blocked until the next UTC day.</p>}
          {state?.note && <p className={s.notice}>{state.note}</p>}
          {canClose && <>
            <div className={s.actions}>
              {mode==="armed" && <button className={s.secondary} disabled={!!busy||!allowed.pause} onClick={()=>act("pause")}><Pause size={15}/> Pause entries</button>}
              <button className={s.danger} disabled={!!busy||!allowed.flatten} onClick={()=>ask("flatten")}><CircleAlert size={16}/> Emergency exit</button>
            </div>
            <p>Pausing blocks new entries and keeps protection active. Disconnect only when the account is flat. Emergency exit applies to every position and order on this account.</p>
          </>}
          {mode==="stopping" && <p className={s.red}>Exit in progress. Verify all closures and cancellations in TradeLocker.</p>}
          {canReset && <button className={s.secondary} disabled={!!busy||!allowed.reset} onClick={()=>ask("reset")}>{mode==="paused"?"Reset to monitoring":"Review and reset lock"}</button>}
          {(!account || account.blocked) && <Link className={s.link} href={flowUrl}>Manage existing accounts <ArrowUpRight size={15}/></Link>}
        </section>

        {(!account || account.blocked || !readOK) && <section className={s.card}><GoldLogin onLinked={refresh}/></section>}
        <section className={s.card}>
          <div className={s.row}><h2>Managed position</h2><span className={s.meta}>{state?.trades??"—"} / 4 entries today</span></div>
          {position ? <>
            <p><strong>{position.side} · XAU/USD</strong> · {position.qty} lots</p>
            <dl className={s.metrics}>
              <Metric label="Entry">{usd(position.entry)}</Metric>
              <Metric label="Stop">{usd(position.sl)}</Metric>
              <Metric label="Target">{usd(position.tp)}</Metric>
            </dl>
          </> : <p>{state?.pending?"Broker confirmation pending. Check TradeLocker before taking further action.":readOK?"No managed position reported.":"Position status unverified."}</p>}
        </section>
        <section className={s.card}>
          <h2><ShieldCheck size={18}/> Equity protection</h2>
          <dl className={s.metrics}>
            <Metric label="Daily floor">{money(state?.dailyFloor)}</Metric>
            <Metric label="Peak floor">{money(state?.peakFloor)}</Metric>
            <Metric label="Profit floor">{money(state?.profitFloor)}</Metric>
          </dl>
          <p>Equity includes open P&amp;L. The daily limit uses the UTC day’s opening equity. The trailing limit follows peak equity. After a 1% daily gain, the profit floor targets a 0.5% gain.</p>
          <p>Current limits · {pct(state?.risk)} per trade · {pct(state?.daily)} daily · {pct(state?.trail)} trailing</p>
        </section>
        {configurable && <section className={s.card}>
          <h2>{mode==="paused"?"Resume entries":"Set trading limits"}</h2>
          <div className={s.inputs}>
            {fields.map(([k,label,min,max])=><label key={k}>{label} %
              <input type="number" inputMode="decimal" value={settings[k]} min={min} max={max} step="0.01" disabled={!!busy}
                onChange={e=>setSettings({...settings,[k]:e.target.value})}/>
              <small>{min}–{max}%</small>
            </label>)}
          </div>
          {mode==="paused" && <p>While paused, keep the same limits or tighten them. Disconnect only when the account is flat.</p>}
          {reason && <p className={s.red}>{reason}</p>}
          <p>Use a dedicated USD account with FLOW auto trading off. Account-wide exits rely on polling and can exceed your limits. {env==="live"&&"Live orders can lose real money."}</p>
          <button className={s.primary} disabled={!!busy||!allowed.arm} onClick={()=>ask("arm")}>Review {env} trading <ArrowRight size={16}/></button>
        </section>}
        <section className={s.card}>
          <h2>Activity</h2>
          {state?.log?.length ? <ul className={s.log}>{state.log.map((item,i)=>
            <li key={item.at+"-"+i}><time>{stamp(item.at)}</time>{item.msg}</li>
          )}</ul> : <p>No account events yet.</p>}
        </section>
        {canDisconnect && <button className={s.secondary} disabled={!!busy||!allowed.disconnect} onClick={()=>act("disconnect")}>Disconnect from Gold Algo</button>}
      </>}
      {data && <section className={s.card}>
        <h2>Strategy and risk</h2>
        <p>Gold entries require trend alignment, a liquidity sweep and a breakout retest, subject to news checks. Maximum four entries per day. At one unit of initial risk in profit, the strategy aims to close half where feasible and move the stop to entry. Time exit after three hours.</p>
        <p>An earlier historical gold replay lost $298.24 on $10,000. Its execution rules differed from this strategy. Profitability is unproven. Price gaps, slippage and outages can cause losses beyond every stop.</p>
      </section>}
    </div>
    {showModal && <Confirmation action={modal.action} env={env} accountId={accountId} limits={limits} cancel={()=>setModal(null)} send={confirm=>act(modal.action,confirm)}/>}
  </div>;
}
