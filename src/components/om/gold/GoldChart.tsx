"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Minus, Plus, Crosshair } from "lucide-react";

type Candle = { t: number; o: number; h: number; l: number; c: number };
export type ChartLevel = { id: string; label: string; price: number; kind: "entry" | "stop" | "target" | "liquidity" };
export type ChartZone = { id: string; label: string; low: number; high: number; kind: "fvg" | "order_block" };
const amount = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const time = (value: number) => new Date(value).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });

/** The chart only renders supplied, completed market candles. Empty data stays empty. */
export function GoldChart({ bars, levels, zones, timeframe, stale = false }: {
  bars: Candle[]; levels: ChartLevel[]; zones: ChartZone[]; timeframe: string; stale?: boolean;
}) {
  const titleId = useId();
  const [count, setCount] = useState(48);
  const [focus, setFocus] = useState<number | null>(null);
  const [showZones, setShowZones] = useState(true);
  const host = useRef<HTMLDivElement>(null);
  const [width,setWidth] = useState(900);
  useEffect(()=>{if(!host.current)return;let first=true;const observer=new ResizeObserver(entries=>{const measured=Math.max(280,Math.round(entries[0].contentRect.width));setWidth(measured);if(first){setCount(measured<480?24:48);first=false;}});observer.observe(host.current);return()=>observer.disconnect();},[]);
  const visible = useMemo(() => bars.filter(b => [b.t,b.o,b.h,b.l,b.c].every(Number.isFinite)).slice(-count), [bars, count]);
  const w = width, h = width<580?300:360, left = width<580?8:18, right = width<580?83:96, top = 27, bottom = 35;
  const innerW = w - left - right, innerH = h - top - bottom;
  const allPrices = visible.flatMap(b => [b.l,b.h]);
  const baseMin = allPrices.length ? Math.min(...allPrices) : 0;
  const baseMax = allPrices.length ? Math.max(...allPrices) : 1;
  const span = Math.max(1, baseMax-baseMin);
  const reference=visible.at(-1)?.c??(baseMin+baseMax)/2;
  const nearestLiquidity=levels.filter(l=>l.kind==="liquidity"&&Number.isFinite(l.price)&&l.price>=baseMin-span*.25&&l.price<=baseMax+span*.25).sort((a,b)=>Math.abs(a.price-reference)-Math.abs(b.price-reference)).slice(0,4);
  const drawnLevels = [...levels.filter(l=>l.kind!=="liquidity"&&Number.isFinite(l.price)),...nearestLiquidity];
  const extremes = [...allPrices,...drawnLevels.filter(l => l.kind !== "liquidity").map(l => l.price)];
  const min = extremes.length ? Math.min(...extremes) : 0;
  const max = extremes.length ? Math.max(...extremes) : 1;
  const padding = Math.max(.5, (max-min)*.1), floor = min-padding, ceiling = max+padding;
  const y = (price: number) => top + (ceiling-price)/(ceiling-floor)*innerH;
  const step = innerW/Math.max(1,visible.length);
  const x = (i: number) => left + step*(i+.5);
  const chosenIndex = focus === null ? visible.length-1 : Math.min(visible.length-1,Math.max(0,focus));
  const chosen = visible[chosenIndex];
  const last = visible.at(-1);
  const labelYs = [...drawnLevels].sort((a,b)=> b.price-a.price).map((level,i,items) => ({...level, labelY: Math.max(top+10+i*17,Math.min(h-bottom-(items.length-i-1)*17,y(level.price)))}));
  for(let i=1;i<labelYs.length;i++) labelYs[i].labelY = Math.max(labelYs[i].labelY,labelYs[i-1].labelY+17);

  return <div ref={host} className="gold-chart-wrap" data-stale={stale}>
    <div className="gold-chart-tools">
      <div className="gold-ohlc" aria-live="off">{chosen ? <><span>{time(chosen.t)} UTC</span><span>O <b>{amount(chosen.o)}</b></span><span>H <b>{amount(chosen.h)}</b></span><span>L <b>{amount(chosen.l)}</b></span><span>C <b>{amount(chosen.c)}</b></span></> : <span>Waiting for verified candles</span>}</div>
      <div className="gold-chart-controls"><button type="button" aria-pressed={showZones} title="Show fair value gaps and order blocks" onClick={()=>setShowZones(!showZones)}><Crosshair size={14}/><span>Zones</span></button><button type="button" aria-label="Show more candles" onClick={()=>setCount(Math.min(120,count+24))} disabled={count>=120}><Minus size={15}/></button><button type="button" aria-label="Zoom into recent candles" onClick={()=>setCount(Math.max(12,count-12))} disabled={count<=12}><Plus size={15}/></button></div>
    </div>
    <svg className="gold-candle-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={titleId}
      onPointerMove={event=> { const rect=event.currentTarget.getBoundingClientRect(); setFocus(Math.floor(((event.clientX-rect.left)/rect.width*w-left)/step)); }} onPointerLeave={()=>setFocus(null)}
      tabIndex={visible.length ? 0 : -1} onKeyDown={event=>{ if(event.key==="ArrowLeft"||event.key==="ArrowRight") {event.preventDefault();setFocus(Math.min(visible.length-1,Math.max(0,chosenIndex+(event.key==="ArrowLeft"?-1:1))));} if(event.key==="Escape")setFocus(null); }}>
      <title id={titleId}>{`XAUUSD ${timeframe} completed candles${stale?", delayed market data":""}. Use left and right arrows to inspect candles.`}</title>
      {[0,1,2,3,4].map(i=>{const p=floor+(ceiling-floor)*i/4;return <g key={i}><line x1={left} x2={w-right} y1={y(p)} y2={y(p)} className="gold-grid-line"/><text x={w-right+12} y={y(p)+4} className="gold-axis-text">{amount(p)}</text></g>;})}
      {showZones && zones.filter(z=>z.high>=floor&&z.low<=ceiling&&z.high>z.low).slice(-5).map(z=>{const y1=y(Math.min(ceiling,z.high)),y2=y(Math.max(floor,z.low));return <g key={z.id} className={`gold-zone gold-zone-${z.kind}`}><rect x={left} y={y1} width={innerW} height={Math.max(2,y2-y1)}/><text x={left+9} y={Math.min(h-bottom-4,y1+13)}>{z.label}</text></g>;})}
      {drawnLevels.map(l=><line key={l.id} x1={left} x2={w-right+5} y1={y(l.price)} y2={y(l.price)} className={`gold-chart-level gold-level-${l.kind}`}/>)}
      {visible.map((bar,i)=><g key={bar.t} className={bar.c>=bar.o?"gold-candle-up":"gold-candle-down"} opacity={focus !== null && i !== chosenIndex ? .98 : 1}><line x1={x(i)} x2={x(i)} y1={y(bar.h)} y2={y(bar.l)}/><rect x={x(i)-Math.max(2,step*.58)/2} y={y(Math.max(bar.o,bar.c))} width={Math.max(2,step*.58)} height={Math.max(1.3,Math.abs(y(bar.o)-y(bar.c)))}/></g>)}
      {last && <g><line className="gold-price-line" x1={left} x2={w-right} y1={y(last.c)} y2={y(last.c)}/><circle cx={x(visible.length-1)} cy={y(last.c)} r={3.5} className="gold-price-dot"/></g>}
      {labelYs.map(l=><g key={l.id} className={`gold-level-tag gold-level-${l.kind}`}><line x1={w-right+5} y1={y(l.price)} x2={w-right+9} y2={l.labelY}/><rect x={w-right+7} y={l.labelY-8} width={right-13} height={16} rx={3}/><text x={w-right+11} y={l.labelY+3}>{l.label} {amount(l.price)}</text></g>)}
      {visible.length>0 && [0,Math.floor(visible.length/3),Math.floor(visible.length*2/3),visible.length-1].map(i=><text key={i} x={x(i)} y={h-10} textAnchor="middle" className="gold-axis-text">{time(visible[i].t)}</text>)}
      {focus!==null && chosen && <g className="gold-crosshair"><line x1={x(chosenIndex)} x2={x(chosenIndex)} y1={top} y2={h-bottom}/><circle cx={x(chosenIndex)} cy={y(chosen.c)} r={4}/></g>}
      {!visible.length && <g><text x={w/2} y={h/2-5} textAnchor="middle" className="gold-chart-empty">Waiting for gold candles</text><text x={w/2} y={h/2+20} textAnchor="middle" className="gold-axis-text">Verified market data will appear here.</text></g>}
    </svg>
    <div className="gold-chart-caption"><span><i className="gold-legend-candle"/>Completed {timeframe} candles · UTC</span><span><i className="gold-legend-fvg"/>Fair value gap</span><span><i className="gold-legend-ob"/>Order block</span>{stale&&<b>Historical view · entries held</b>}</div>
  </div>;
}
