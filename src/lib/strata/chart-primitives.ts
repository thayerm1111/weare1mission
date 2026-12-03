import type { Bar, Pivot } from "./engine";

/** Shared candle geometry for drawing charts; no setup selection or trade generation. */
export function validBars(input: readonly Bar[] | null | undefined): Bar[] {
  const unique = new Map<number, Bar>();
  for (const bar of Array.isArray(input) ? input : []) {
    if (!bar || ![bar.t,bar.o,bar.h,bar.l,bar.c].every(Number.isFinite) || bar.t < 1 ||
        bar.o <= 0 || bar.c <= 0 || bar.l <= 0 ||
        bar.h < Math.max(bar.o,bar.c,bar.l) || bar.l > Math.min(bar.o,bar.c,bar.h)) continue;
    unique.set(bar.t, { t:bar.t,o:bar.o,h:bar.h,l:bar.l,c:bar.c });
  }
  return [...unique.values()].sort((a,b) => a.t-b.t);
}

/** A swing is not drawable until its confirming right-hand candles close. */
export function pivotsOf(bars: readonly Bar[], half=2): Pivot[] {
  const list: Pivot[]=[];
  for(let i=half;i<bars.length-half;i++) {
    let high=true,low=true;
    for(let j=1;j<=half;j++) {
      if(bars[i].h<=bars[i-j].h || bars[i].h<=bars[i+j].h) high=false;
      if(bars[i].l>=bars[i-j].l || bars[i].l>=bars[i+j].l) low=false;
    }
    if(high) list.push({t:bars[i].t,index:i,price:bars[i].h,side:"high"});
    if(low) list.push({t:bars[i].t,index:i,price:bars[i].l,side:"low"});
  }
  return list.sort((a,b)=>a.index-b.index);
}
