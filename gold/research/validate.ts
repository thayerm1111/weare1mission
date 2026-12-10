import fs from "node:fs";
import path from "node:path";
import {goldMarketOpen} from "../../src/lib/gold/engine";
import {models,structuralPlans,asiaPlans,trialPlans,type Probe,type Model} from "../../src/lib/gold/validationModel";
const root=process.argv[2],from=Date.parse(process.argv[3]),to=Date.parse(process.argv[4]),save=process.argv[5];
if(!root||!(to>from))throw Error("Specify archive folder and inclusive start, exclusive end");
const day=86400000,M=900000;
function load(){
  return fs.readdirSync(root).filter(n=>n.endsWith(".csv")&&Date.parse(n.slice(0,10))<to&&Date.parse(n.slice(0,10))>=from-36*day).sort().flatMap(n=>
    fs.readFileSync(path.join(root,n),"utf8").trim().split("\n").map(line=>{
      const [u,count,op,h,l,c,e1,h1,l1,e2,h2,l2]=line.split(",").map(Number);
      const p=(a:number)=>a===-99999?NaN:(op+a)/100;
      return {t:u*M,n:count,o:op/100,h:p(h),l:p(l),c:p(c),delayed:[{o:p(e1),h:p(h1),l:p(l1)},{o:p(e2),h:p(h2),l:p(l2)}]};
    })).filter(b=>b.t<to&&goldMarketOpen(b.t));
}
const bars=load();
if(!bars.length||bars.some((b,i)=>i&&b.t<=bars[i-1].t))throw Error("Invalid archive");
const plans=bars.map((b,i)=>i>=80&&b.t+M>=from?{...(bars.slice(i-15,i+1).every(x=>x.n===15)?{...trialPlans(bars,i),...structuralPlans(bars,i)}:{}),...(bars.slice(i-6,i+1).every(x=>x.n===15)?asiaPlans(bars,i):{})}:{});
function sim(model:Model,lag:number,k:number){
  let equity=10000,peak=equity,dd=0,closedDD=0,loss=0,currentDay=0,today=0,uncertain=0,interrupted=0;
  let pos:{s:Probe;entry:number;d:number;units:number;risk:number;at:number}|null=null;
  const entries=[],half=.15*k,slip=.1*k,fee=.07*k;
  for(let i=1;i<bars.length;i++){
    const b=bars[i],date=Math.floor(b.t/day);
    if(date!==currentDay){currentDay=date;loss=0;today=0}
    let {o,h,l}=b;
    const signal=plans[i-1][model];
    if(!pos&&signal&&today<2&&loss<2&&b.t===signal.signalAt&&b.t>=from){
      const delayed=b.delayed[lag-1],mid=delayed.o,d=signal.side==="buy"?1:-1;
      const entry=mid+d*(half+slip),risk=d*(entry-signal.sl)+slip+fee, reward=d*(signal.tp-entry)-slip-fee;
      if(Number.isFinite(mid)&&Math.abs(mid-signal.entry)<=Math.min(1,signal.distance*.15)&&risk>0&&risk-slip-fee<=15&&reward>=1.5*risk){
        const units=Math.floor(equity*.0025/risk);
        if(units>0){pos={s:signal,entry,d,units,risk,at:b.t+lag*60000};today++;({o,h,l}=delayed);}
      }
    }
    if(!pos)continue;
    const {d,s,units,entry,risk,at}=pos;
    const bad=(d===1?l:-h)-half,good=(d===1?h:-l)-half,stop=bad<=d*s.sl,take=good>=d*s.tp;
    const missing=b.n<(process.env.GOLD_ALLOW_ONE_MISSING==="1"?14:15)||b.t!==bars[i-1].t+M;
    if(missing)interrupted++;
    let exit:number,reason:string;
    const adverse=Math.min(0,Math.max(d*s.sl,bad)-d*entry-slip-fee)*units;
    dd=Math.max(dd,(peak-equity-adverse)/peak);
    if(stop||missing){if(stop&&take)uncertain++;exit=Math.min(d*s.sl,d*o-half)-slip;reason=missing?"data_gap":"stop";}
    else if(take){exit=d*s.tp-slip;reason="target";}
    else if((model.startsWith("asia")&&model!=="asianRange"?(b.t+M-s.signalAt>=7*3600000):((b.t+M)%day>=20.5*3600000))||i===bars.length-1){exit=d*b.c-half-slip;reason="cutoff";}
    else continue;
    const pnl=(exit-d*entry-fee)*units;
    if(pnl<0)loss++;
    equity+=pnl;peak=Math.max(equity,peak);closedDD=Math.max(closedDD,(peak-equity)/peak);
    entries.push({at,exitAt:b.t+M,d,entry,units,risk,pnl,r:pnl/risk/units,reason,sl:s.sl,tp:s.tp});pos=null;
  }
  const wins=entries.filter(x=>x.pnl>0),gains=wins.reduce((s,e)=>s+e.pnl,0),net=equity-10000;
  const out={model,lag,k,n:entries.length,w:wins.length,net:+net.toFixed(2),PF:gains-net>1e-8?+(gains/(gains-net)).toFixed(3):null,avgR:+(entries.reduce((s,e)=>s+e.r,0)/entries.length).toFixed(3),
    closedDD:+(closedDD*100).toFixed(2),dd:+(dd*100).toFixed(2),uncertain,interrupted};
  if(save)fs.writeFileSync(path.join(save,model+"-"+lag+"-"+k+".json"),JSON.stringify({out,entries}));
  return out;
}
console.log("Open-market bars",bars.filter(b=>b.t>=from).length,"incomplete",bars.filter(b=>b.t>=from&&b.n!==15).length);
const selection=process.argv[6]?.split(",") as Model[]|undefined;
console.table((selection||models).flatMap(m=>[sim(m,1,1),sim(m,2,1),sim(m,1,2)]));
