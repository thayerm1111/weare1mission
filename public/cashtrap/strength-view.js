// Informational display only. The strategy, ranking and entry checks do not consume these values.
export function createStrengthMeter({now,formatTime,onChange}){
  const element=id=>document.getElementById(id);
  const card=element('strengthCard');
  let passEnd=0,selected='',snapshot=null,request=null,nextAttempt=0,failed=false,lastDraw='';

  function score(currency){
    if(!snapshot||now()>=snapshot.expiresAt||now()>=passEnd)return null;
    return snapshot.values.get(currency)?.score??null;
  }
  function rowNote(pair){
    if(!snapshot||now()>=snapshot.expiresAt||now()>=passEnd)return '';
    const [base,quote]=pair.split('/');
    const a=score(base),b=score(quote);
    return '<span class="row-strength" title="Relative currency strength on the last five-minute close">Strength · '+base+' '+(a??'—')+' / '+quote+' '+(b??'—')+'</span>';
  }
  function fill(prefix,currency,value){
    element(prefix+'Code').textContent=currency;
    element(prefix+'Strength').textContent=value??'—';
    const coverage=element(prefix+'Coverage'),row=snapshot?.values.get(currency);
    coverage.hidden=!row;
    coverage.textContent=row?row.pairs+'/'+row.availablePairs+(row.availablePairs===1?' cross':' crosses'):'';
    const meter=element(prefix+'Meter');
    meter.hidden=value==null;
    if(value!=null){meter.value=value;meter.setAttribute('aria-label',currency+' currency strength, 0 to 100');}
  }
  function paint(){
    card.hidden=!selected||!passEnd||now()>=passEnd;
    if(card.hidden){lastDraw='';return;}
    const [base,quote]=selected.split('/');
    const a=score(base),b=score(quote),data=snapshot&&now()<snapshot.expiresAt?snapshot:null;
    const key=[selected,a,b,data?.window,failed,!!request].join('|');
    if(key===lastDraw)return;
    lastDraw=key;fill('base',base,a);fill('quote',quote,b);
    element('strengthSummary').textContent=!data?(failed?'Strength unavailable':'Updating strength…'):
      a==null||b==null?'Insufficient coverage':a===b?'Equal strength':(a>b?base:quote)+' stronger';
    element('strengthTime').textContent=data?formatTime(data.window)+' UTC close · '+data.freshCount+'/'+data.scannedCount+' pairs':'Last closed 5m candle';
  }
  async function load(){
    const controller=new AbortController();request=controller;
    const timeout=setTimeout(()=>controller.abort(),22000);
    try{
      const response=await fetch('/api/cashtrap/strength',{credentials:'same-origin',cache:'no-store',signal:controller.signal});
      if(!response.ok)throw new Error();
      const data=await response.json();
      if(request!==controller||now()>=passEnd)return;
      if(data.interval!=='5m'||!Number.isSafeInteger(data.window)||data.window%300!==0||data.window>now()||
        !Number.isFinite(data.expiresAt)||data.expiresAt>data.window+300||data.expiresAt<=now()||
        !Array.isArray(data.currencies)||!Number.isSafeInteger(data.freshCount)||!Number.isSafeInteger(data.scannedCount)||
        data.freshCount<1||data.freshCount>data.scannedCount)throw new Error();
      const values=new Map();
      for(const row of data.currencies){
        if(!/^[A-Z]{3}$/.test(row.currency)||values.has(row.currency)||!Number.isInteger(row.pairs)||
          !Number.isInteger(row.availablePairs)||row.pairs<0||row.availablePairs<1||row.pairs>row.availablePairs||
          (row.score!==null&&(!Number.isFinite(row.score)||row.score<0||row.score>100)))throw new Error();
        values.set(row.currency,{score:row.score==null?null:Math.round(row.score),pairs:row.pairs,availablePairs:row.availablePairs});
      }
      snapshot={window:data.window,expiresAt:Math.min(data.expiresAt,passEnd),freshCount:data.freshCount,scannedCount:data.scannedCount,values};
      failed=false;nextAttempt=snapshot.expiresAt;
    }catch{
      if(request!==controller)return;
      failed=true;snapshot=null;nextAttempt=now()+15;
    }finally{
      clearTimeout(timeout);
      if(request===controller){request=null;paint();onChange();}
    }
  }
  function sync(pair,expiresAt){
    selected=pair;
    if(passEnd!==expiresAt){
      request?.abort();request=null;snapshot=null;nextAttempt=0;failed=false;passEnd=expiresAt;lastDraw='';onChange();
    }
    if(snapshot&&now()>=snapshot.expiresAt){snapshot=null;failed=false;onChange();}
    if(selected&&passEnd>now()&&!document.hidden&&!request&&!snapshot&&now()>=nextAttempt)void load();
    paint();
  }
  return {sync,rowNote};
}
