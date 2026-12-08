import {capturedBrokerList} from './broker-snapshot.js';

const STORAGE_KEY='cashtrap-market-direct-options-5m-v1';
const currencies=new Set([...Intl.supportedValuesOf('currency'),'CNH']);
const quoteLifetime=25_000;
const safePair=p=>typeof p==='string'&&/^[A-Z]{3}\/[A-Z]{3}$/.test(p)&&p.slice(0,3)!==p.slice(4)&&p.split('/').every(c=>currencies.has(c)&&!['XAG','XAU','XPT','XPD','XXX','XTS'].includes(c));
export function validateBrokerList(input,now=Date.now()){
  if(!input||!Number.isSafeInteger(input.observedAt)||input.observedAt<=0||input.observedAt>now+2000||!Array.isArray(input.pairs)||input.pairs.length>500)return null;
  const rates=new Map();
  for(const row of input.pairs){
    if(!row||!safePair(row.pair)||!Number.isFinite(row.payout)||row.payout<=0||row.payout>100||rates.has(row.pair))return null;
    rates.set(row.pair,row.payout);
  }
  return {observedAt:input.observedAt,rates};
}
export function createBrokerBook(onChange){
  let book=validateBrokerList(capturedBrokerList),checked=0,connected=false,reason='',lastWrite=0;
  try{const stored=validateBrokerList(JSON.parse(localStorage.getItem(STORAGE_KEY)));if(stored&&stored.observedAt>book.observedAt)book=stored;}catch{}
  const symbols=()=>[...book.rates.keys()];
  const linked=()=>connected&&Date.now()-checked<quoteLifetime;
  function receive(e){
    if(e.source!==window||e.origin!==location.origin)return;
    const m=e.data;
    if(m?.type!=='cashtrap:market-direct'||m.version!==1)return;
    if(m.status==='unavailable'){
      const changed=connected||reason!==m.reason;connected=false;reason=typeof m.reason==='string'?m.reason.slice(0,180):'';
      if(changed)onChange(false);
      return;
    }
    if(m.status!=='ready')return;
    const next=validateBrokerList(m),now=Date.now();
    if(!next||next.observedAt<book.observedAt||now-next.observedAt>=quoteLifetime)return;
    const universeChanged=next.rates.size!==book.rates.size||[...next.rates.keys()].some(p=>!book.rates.has(p));
    const rateChanged=universeChanged||[...next.rates].some(([p,v])=>v!==book.rates.get(p));
    book=next;connected=true;checked=next.observedAt;reason='';
    if(rateChanged||now-lastWrite>=60_000){
      try{localStorage.setItem(STORAGE_KEY,JSON.stringify({observedAt:next.observedAt,pairs:m.pairs.map(({pair,payout})=>({pair,payout}))}));lastWrite=now;}catch{}
    }
    onChange(universeChanged);
  }
  window.addEventListener('message',receive);
  function request(){window.postMessage({type:'cashtrap:market-direct:request',version:1},location.origin);}
  return {symbols,linked,request,has:p=>book.rates.has(p),rate:p=>book.rates.get(p),observedAt:()=>book.observedAt,reason:()=>reason};
}
