import type {GoldBar} from "./types";
const M=900000;
export const models=["alignedSweep","sweep","alignedBreak","asianRange","retest","pullback","overnightLong","overnightTrend","fadeRetest","failedRetest","fadePullback","fadeRange","asiaCarry","asiaDip","asiaStrength","trendDay","fiveDayBreak","fiveDayReclaim","fiveDayPullback","fiveDayFade","londonTrend","londonReversal","usTrend","usReversal","usDip","lateDip","lateTrend","asiaTrendDip"] as const;
export type Model=typeof models[number];
export type Probe={id:string;version:string;symbol:"XAUUSD";signalAt:number;expiresAt:number;side:"buy"|"sell";entry:number;sl:number;tp:number;distance:number};
const cents=(n:number)=>Math.round(n*100)/100;
export function trialPlans(bars:GoldBar[],i=bars.length-1):Partial<Record<Model,Probe>>{
  const out:Partial<Record<Model,Probe>>={};
  if(i<80)return out;
  const b=bars[i],at=b.t+M,slot=at%86400000/M;
  // Entries in the first 18 hours UTC. Avoid scheduled maintenance and late Friday.
  if(!Number.isInteger(slot)||slot>=72)return out;
  let tr=0,fast=0,slow=0,hi=-Infinity,lo=Infinity,prevHi=-Infinity,prevLo=Infinity,asiaHi=-Infinity,asiaLo=Infinity;
  const recent=bars[i-1];
  for(let j=i-80;j<=i;j++){
    const p=bars[j],last=bars[j-1];
    if(![p.o,p.h,p.l,p.c,p.t].every(Number.isFinite)||p.l<=0||p.h<Math.max(p.o,p.c)||p.l>Math.min(p.o,p.c)||p.t%M!==0||
      j>i-80&&p.t<=last.t)return {};
    if(j>=i-15&&p.t!==b.t-(i-j)*M)return {};
    if(j>i-80)slow+=p.c/80;
    if(j>=i-15)fast+=p.c/16;
    if(j>=i-13)tr+=(Math.max(p.h,last.c)-Math.min(p.l,last.c))/14;
    if(j>=i-16&&j<i){hi=Math.max(hi,p.h);lo=Math.min(lo,p.l);}
    if(j>=i-17&&j<i-1){prevHi=Math.max(prevHi,p.h);prevLo=Math.min(prevLo,p.l);}
    if(p.t>=at-at%86400000 && p.t<at-at%86400000+7*3600000){asiaHi=Math.max(asiaHi,p.h);asiaLo=Math.min(asiaLo,p.l);}
  }
  if(!(tr>0)||b.h<=b.l)return out;
  const trend=fast>slow&&b.c>slow?1:fast<slow&&b.c<slow?-1:0;
  const add=(model:Model,d:number,floor=5)=>{
    if(!d)return;
    const entry=cents(b.c),risk=Math.ceil(100*Math.max(floor,tr*1.5,(d>0?entry-b.l:b.h-entry)+0.2*tr))/100;
    if(risk>15)return;
    const version="m15-v1-"+model;
    out[model]={symbol:"XAUUSD",id:version+"-"+at,version,signalAt:at,expiresAt:at+300000,side:d>0?"buy":"sell",
      entry,sl:cents(entry-d*risk),tp:cents(entry+2*d*risk),distance:risk};
  };
  const close=(b.c-b.l)/(b.h-b.l),above=b.h>hi+0.1*tr,below=b.l<lo-0.1*tr;
  const sweep=below&&!above&&b.c>lo&&close>=0.6?1:above&&!below&&b.c<hi&&close<=0.4?-1:0;
  add("sweep",sweep);
  if(trend===sweep)add("alignedSweep",sweep);
  if(trend===1&&b.c>hi+0.1*tr&&close>=0.75||trend===-1&&b.c<lo-0.1*tr&&close<=0.25)add("alignedBreak",trend);
  if(slot>28&&slot<=48&&bars[i-slot+1].t===at-slot*M){
    if(recent.c<=asiaHi&&b.c>asiaHi+0.1*tr)add("asianRange",1);
    if(recent.c>=asiaLo&&b.c<asiaLo-0.1*tr)add("asianRange",-1);
  }
  if(trend===1&&recent.c>prevHi&&b.l<=prevHi&&b.c>prevHi&&close>=0.6||
    trend===-1&&recent.c<prevLo&&b.h>=prevLo&&b.c<prevLo&&close<=0.4)add("retest",trend);
  if(trend===1&&b.l<fast&&b.c>fast&&b.c>recent.h&&close>=0.75||
    trend===-1&&b.h>fast&&b.c<fast&&b.c<recent.l&&close<=0.25)add("pullback",trend);
  if(slot===12){add("overnightLong",1);add("overnightTrend",trend);}
  if(out.retest)add("fadeRetest",-trend);
  if(out.pullback)add("fadePullback",-trend);
  if(out.asianRange)add("fadeRange",out.asianRange.side==="buy"?-1:1);
  if(recent.c>prevHi&&b.c<prevHi&&close<0.4)add("failedRetest",-1);
  if(recent.c<prevLo&&b.c>prevLo&&close>0.6)add("failedRetest",1);
  if(slot===12&&trend&&Math.abs(fast-slow)>tr)add("trendDay",trend,10);
  return out;
}
// Lower turnover, no overnight rollover. Only the initial part of the US evening.
const eastern=new Intl.DateTimeFormat("en-US",{hourCycle:"h23",hour:"2-digit",timeZone:"America/New_York"});
export function asiaPlans(bars:GoldBar[],i=bars.length-1) {
  const out:Partial<Record<Model,Probe>>={};
  if(i<80)return out;
  const b=bars[i],at=b.t+M;
  if(at%3600000!==0||Number(eastern.format(at))!==20)return out;
  const a=bars.slice(i-6,i+1);
  if(a.some((p,j)=>p.t!==b.t-(6-j)*M||!(p.l>0)||p.h<Math.max(p.o,p.c)||p.l>Math.min(p.o,p.c)))return out;
  const entry=cents(b.c),risk=Math.ceil(Math.max(10,entry-Math.min(...a.map(x=>x.l))+0.5)*100)/100;
  if(risk>15)return out;
  for(const model of ["asiaCarry",entry<a[0].o?"asiaDip":"asiaStrength"] as const){
    const version="m15-v1-"+model;
    out[model]={id:version+"-"+at,version,signalAt:at,expiresAt:at+300000,symbol:"XAUUSD",entry,side:"buy",sl:cents(entry-risk),tp:cents(entry+2*risk),distance:risk};
  }
  // Only buy a local dip if spot is still above its level about a week ago.
  if(out.asiaDip&&i>=460&&b.t-bars[i-460].t<=10*86400000&&entry>bars[i-460].c){
    const version="m15-v1-asiaTrendDip";
    out.asiaTrendDip={...out.asiaDip,version,id:version+"-"+at};
  }
  return out;
}


// Lower turnover experiment. Approximate 5 trading days with 460 prior open M15 bars.
export function structuralPlans(bars:GoldBar[],i=bars.length-1){
  const out:Partial<Record<Model,Probe>>={};
  if(i<460)return out;
  const b=bars[i], at=b.t+M, hour=(at%86400000)/3600000;
  if(hour<5||hour>18||b.t-bars[i-460].t>10*86400000||b.h<=b.l)return out;
  let hi=-Infinity,lo=Infinity,avg=0,atr=0;
  for(let j=i-460;j<i;j++){
    const p=bars[j];
    if(![p.o,p.h,p.l,p.c,p.t].every(Number.isFinite)||p.l<=0||p.h<Math.max(p.o,p.c)||p.l>Math.min(p.o,p.c)||p.t%M||
      p.t>=bars[j+1].t||j>=i-16&&p.t!==b.t-(i-j)*M)return out;
    hi=Math.max(hi,p.h);lo=Math.min(lo,p.l);
    avg+=p.c/460;
    if(j>=i-16)atr+=(p.h-p.l)/16;
  }
  if(!(atr>0)||!Number.isFinite(b.c))return out;
  const trend=b.c>avg&&b.c>bars[i-460].c?1:b.c<avg&&b.c<bars[i-460].c?-1:0;
  const add=(model:Model,d:number)=>{
    if(!d)return;
    const entry=cents(b.c),distance=Math.ceil(100*Math.max(10,2*atr,(d===1?entry-b.l:b.h-entry)+.2*atr))/100;
    if(distance>15)return;
    const version="m15-v1-"+model;
    out[model]={id:version+"-"+at,version,signalAt:at,expiresAt:at+300000,symbol:"XAUUSD",entry,side:d===1?"buy":"sell",
      sl:cents(entry-d*distance),tp:cents(entry+d*distance*2),distance};
  };
  const cl=(b.c-b.l)/(b.h-b.l),delta=b.c-bars[i-16].c;
  if(b.c>hi+.1*atr||b.c<lo-.1*atr)add("fiveDayBreak",b.c>hi?1:-1);
  if(b.h>hi+.1*atr&&b.c<hi&&cl<.4)add("fiveDayReclaim",-1);
  if(b.l<lo-.1*atr&&b.c>lo&&cl>.6)add("fiveDayReclaim",1);
  if(trend!==0&&delta*trend < -2*atr&&((trend===1&&cl>.7&&b.c>bars[i-1].h)||(trend===-1&&cl<.3&&b.c<bars[i-1].l))){
    add("fiveDayPullback",trend);add("fiveDayFade",-trend);
  }
  if(hour===8||hour===14||hour===18){
    if(hour===8){add("londonTrend",trend);add("londonReversal",-trend);}
    if(hour===14){add("usTrend",trend);add("usReversal",-trend);}
    if(hour===18)add("lateTrend",trend);
    if(hour!==8&&delta < -2*atr)add(hour===14?"usDip":"lateDip",1);
  }
  return out;
}
