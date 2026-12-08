// Selected-pair intrabar data. Completed candles and provisional ticks have separate callbacks.
const STEP = 300;
const MAX_AGE = 20;
const RS = '\x1e';
const nyClock = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', weekday:'short',hour:'2-digit',hourCycle:'h23'});
const seconds = () => Date.now()/1000;
const bucket = time => Math.floor(time/STEP)*STEP;
const positive = n => Number.isFinite(n) && n > 0;
let nextTwelveSnapshot = 0; // Bound REST use across rapid selection changes in the same tab.

function sessionOpen(time) {
  const parts = Object.fromEntries(nyClock.formatToParts(new Date(time*1000)).map(part => [part.type,part.value]));
  return parts.weekday !== 'Sat' && !(parts.weekday==='Fri' && +parts.hour>=17) && !(parts.weekday==='Sun' && +parts.hour<17);
}
function isoSeconds(value) {
  return typeof value==='string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value)/1000 : NaN;
}
function validCandle(bar) {
  return bar && Number.isSafeInteger(bar.time) && bar.time>0 && bar.time%STEP===0 &&
    [bar.open,bar.high,bar.low,bar.close].every(positive) &&
    bar.low<=Math.min(bar.open,bar.close) && bar.high>=Math.max(bar.open,bar.close);
}
function snapshot(pair, payload, twelve, now) {
  const slot=bucket(now);
  let rows=[];
  if(twelve) {
    if(payload?.meta?.symbol!==pair || payload.meta.interval!=='5min' || !Array.isArray(payload.values)) return null;
    rows=payload.values.map(r=>{
      const time=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(r?.datetime) ? isoSeconds(r.datetime.replace(' ','T')+'Z') : NaN;
      return {time,open:Number(r?.open),high:Number(r?.high),low:Number(r?.low),close:Number(r?.close)};
    }).filter(validCandle);
    const latest=Math.max(0,...rows.filter(r=>r.time<=slot).map(r=>r.time));
    return {bar:rows.find(r=>r.time===slot),closedBars:rows.filter(r=>r.time<slot && (r.time<latest || r.time+STEP+80<=now))};
  }
  if(payload?.symbol!==pair.replace('/','') || payload.interval!=='5m' || !Array.isArray(payload.bars)) return null;
  for(const r of payload.bars) {
    if(!r || typeof r.isOpen!=='boolean') continue;
    const bar={time:isoSeconds(r.openTime),open:r.open,high:r.high,low:r.low,close:r.close};
    if(validCandle(bar)) rows.push({bar,isOpen:r.isOpen});
  }
  return {bar:rows.find(r=>r.isOpen && r.bar.time===slot)?.bar,closedBars:rows.filter(r=>!r.isOpen && r.bar.time<slot).map(r=>r.bar)};
}

export function createWatchLive({provider='biquote',pair,key='',externalSeed=false,onBar=()=>{},onStatus=()=>{},onClosed=()=>{}}={}) {
  const twelve=provider==='twelve', compact=String(pair||'').replace('/','');
  const publicFeed=provider==='biquote'||provider==='public';
  const page=globalThis.document;
  let started=false, active=null, external=null;
  function schedule() {
    active?.stop();active=null;
    if(!started) return;
    if(!/^[A-Z]{3}\/[A-Z]{3}$/.test(pair) || (!twelve&&!publicFeed) || (twelve && !String(key).trim())) {
      onStatus({pair,status:'unavailable',message:'A supported pair and data feed are required.',transport:null});
      return;
    }
    if(page?.hidden) {
      onStatus({pair,status:'paused',message:'Chart feed paused while this tab is hidden.',transport:null});return;
    }
    active=connect();active.begin();
  }
  function connect() {
    const controller=new AbortController(), signal=controller.signal;
    const revisions=new Map();
    let ws=null,retryWs=0, attempts=0, opened=0, socketAccepted=false, subscribed=false, handshakeDone=false, denied=false;
    let snapshotDue=0, pollDue=0, providerBackoff=0, snapshotBusy=false, pollBusy=false, pulse=null, lastHeartbeat=0;
    let current=null, tick=null, lastStatus='', lastEmitted='', slot=0, lastStream=0;
    function report(status,message,transport=null) {
      if(signal.aborted) return;
      const id=status+'|'+message+'|'+transport;
      if(id!==lastStatus) { lastStatus=id;onStatus({pair,status,message,transport}); }
    }
    function resetWindow(at) {
      slot=at;current=null;lastEmitted='';snapshotDue=0;
      if(tick && bucket(tick.timestamp)!==slot) tick=null;
    }
    function emit() {
      if(signal.aborted || !current || !tick || current.time!==slot || bucket(tick.timestamp)!==slot || bucket(seconds())!==slot) return;
      if(seconds()-tick.timestamp>MAX_AGE || tick.timestamp>seconds()+3) return;
      const identity=[tick.timestamp,tick.transport,current.open,current.high,current.low,current.close].join('|');
      report('live',tick.transport==='stream'?'Streaming selected market.':'Refreshing selected market quotes.',tick.transport);
      if(identity!==lastEmitted) {
        lastEmitted=identity;
        onBar({pair,bar:{...current},timestamp:tick.timestamp,transport:tick.transport,status:'live'});
      }
    }
    function applyTick(raw,transport) {
      if(signal.aborted || !raw) return;
      const now=seconds();
      if(!sessionOpen(now)) return;
      const symbol=twelve?pair:compact;
      if(raw.symbol!==symbol) return;
      if(raw.stale || raw.marketState==='closed') {
        if(!tick || now-tick.timestamp>MAX_AGE) report(raw.marketState==='closed'?'closed':'stale','Waiting for a fresh market quote.');
        return;
      }
      const timestamp=twelve?Number(raw.timestamp):isoSeconds(raw.timestamp);
      const bid=Number(raw.bid), ask=Number(raw.ask);
      // Twelve Data may provide a timestamped trade/aggregate price without a spread.
      const price=positive(bid)&&positive(ask)&&ask>=bid ? (bid+ask)/2 : twelve ? Number(raw.price) : NaN;
      if(!positive(price) || !Number.isFinite(timestamp) || now-timestamp>MAX_AGE || timestamp>now+3 || bucket(timestamp)!==bucket(now)) return;
      if(slot!==bucket(now)) resetWindow(bucket(now));
      if(tick && (timestamp<tick.timestamp || (timestamp===tick.timestamp && transport==='poll' && tick.transport==='stream'))) return;
      if(tick && tick.timestamp===timestamp && tick.price===price && tick.transport===transport) return;
      tick={timestamp,price,transport};
      if(transport==='stream') { attempts=0;lastStream=now; }
      if(!current) { report('connecting','Waiting for the provider’s current five-minute candle.',transport);return; }
      current.high=Math.max(current.high,price);current.low=Math.min(current.low,price);current.close=price;
      emit();
    }
    function seed(data) {
      if(signal.aborted || !data || (data.pair && data.pair!==pair)) return;
      const now=seconds();
      if(slot!==bucket(now)) resetWindow(bucket(now));
      const changed=[];
      for(const b of data.closedBars||[]) {
        if(!validCandle(b) || b.time>=slot) continue;
        const id=[b.open,b.high,b.low,b.close].join('|');
        if(revisions.get(b.time)!==id) { revisions.set(b.time,id);changed.push({...b}); }
      }
      if(revisions.size>600) for(const t of [...revisions.keys()].sort((a,b)=>a-b).slice(0,revisions.size-600)) revisions.delete(t);
      if(changed.length) onClosed({pair,bars:changed.sort((a,b)=>a.time-b.time)});
      if(signal.aborted || !validCandle(data.bar) || data.bar.time!==slot) return;
      // Keep extremes observed after a snapshot began while restoring the official open.
      const b=data.bar;
      current={time:b.time,open:b.open,high:Math.max(b.high,current?.high??b.high),low:Math.min(b.low,current?.low??b.low),close:b.close};
      if(tick && bucket(tick.timestamp)===slot && now-tick.timestamp<=MAX_AGE) {
        current.high=Math.max(current.high,tick.price);current.low=Math.min(current.low,tick.price);current.close=tick.price;
        emit();
      }
    }
    async function get(url) {
      const req=new AbortController(), cancel=()=>req.abort();
      signal.addEventListener('abort',cancel,{once:true});
      if(signal.aborted) cancel();
      const timeout=setTimeout(cancel,9000);
      try {
        const result=await fetch(url,{signal:req.signal,credentials:'omit',cache:'no-store',redirect:twelve?'error':'follow',
          headers:twelve?{Authorization:'apikey '+key}:undefined,referrerPolicy:'no-referrer'});
        if(!result.ok) {
          const retry=result.headers.get('Retry-After');
          let pause=Number(retry) || (Date.parse(retry)-Date.now())/1000;
          if(!positive(pause)) pause=result.status===429?60:4;
          providerBackoff=Math.max(providerBackoff,seconds()+pause);
          throw new Error('Market data unavailable.');
        }
        const data=await result.json();
        if(twelve && data?.status==='error') {
          if(Number(data.code)===429) providerBackoff=Math.max(providerBackoff,seconds()+60);
          throw new Error('Market data unavailable.');
        }
        return data;
      } finally {clearTimeout(timeout);signal.removeEventListener('abort',cancel);}
    }
    async function refresh() {
      if(snapshotBusy || signal.aborted || (twelve&&externalSeed) || seconds()<providerBackoff) return;
      if(twelve && seconds()<nextTwelveSnapshot) return;
      snapshotBusy=true;
      if(twelve) nextTwelveSnapshot=seconds()+60.1;
      const targetSlot=slot;
      try {
        const url=twelve?'https://api.twelvedata.com/time_series?'+new URLSearchParams({symbol:pair,interval:'5min',outputsize:'8',timezone:'UTC'}):
          'https://biquote.io/api/'+compact+'/ohlc?interval=5m&limit=6';
        const data=await get(url);
        if(signal.aborted || targetSlot!==bucket(seconds())) return;
        seed(snapshot(pair,data,twelve,seconds()));
        const reconciled = revisions.has(slot-STEP) || seconds()-slot>30;
        snapshotDue=seconds()+(current && reconciled ? (twelve?60.1:20) : 2);
      } catch {
        if(!signal.aborted && !current) report('unavailable','Current market candle is unavailable. Reconnecting…');
        snapshotDue=seconds()+4;
      } finally {snapshotBusy=false;}
    }
    async function poll() {
      if(twelve || pollBusy || signal.aborted || seconds()<providerBackoff) return;
      pollBusy=true;pollDue=seconds()+3;
      try {
        const data=await get('https://biquote.io/api/latest?symbols='+compact);
        if(!signal.aborted) applyTick(data?.[compact],'poll');
      } catch {
        if(!signal.aborted && (!tick || seconds()-tick.timestamp>MAX_AGE)) report('unavailable','The live quote feed is reconnecting.');
      } finally {pollBusy=false;pollDue=seconds()+3;}
    }
    function safeClose(socket) { if(socket) try {socket.close();} catch {} }
    function disconnect() { const old=ws;ws=null;socketAccepted=false;subscribed=false;handshakeDone=false;safeClose(old); }
    function send(socket,payload) { if(socket.readyState===1) socket.send(JSON.stringify(payload)+(twelve?'':RS)); }
    function openSocket() {
      if(signal.aborted || denied) return;
      const now=seconds();opened=now;lastHeartbeat=now;lastStream=now;
      attempts++;retryWs=now+Math.min(60,3*2**Math.min(4,attempts-1));
      let socket;
      try {
        socket=new WebSocket(twelve?'wss://ws.twelvedata.com/v1/quotes/price?apikey='+encodeURIComponent(key):'wss://biquote.io/hubs/tick');
      } catch {return;}
      ws=socket;socketAccepted=false;subscribed=false;handshakeDone=false;
      const alive=()=>!signal.aborted && ws===socket;
      const lose=()=>{if(!alive())return;ws=null;socketAccepted=false;subscribed=false; safeClose(socket);};
      socket.onopen=()=>{
        if(!alive())return;
        socketAccepted=true;
        if(twelve) send(socket,{action:'subscribe',params:{symbols:pair}});
        else send(socket,{protocol:'json',version:1});
      };
      socket.onclose=lose;socket.onerror=lose;
      socket.onmessage=event=>{
        if(!alive() || typeof event.data!=='string') return;
        for(const record of (twelve?[event.data]:event.data.split(RS))) {
          if(!record) continue;
          let d;try{d=JSON.parse(record);}catch{continue;}
          if(twelve) {
            if(d.event==='price') { subscribed=true;applyTick(d,'stream'); }
            if(d.event==='subscribe-status') {
              if(d.status==='error' || d.fails?.some(f=>f.symbol===pair)) {
                denied=true;disconnect();report('unavailable','Live streaming is unavailable for this symbol on this Twelve Data plan.');return;
              }
              subscribed=Boolean(d.success?.some(s=>s.symbol===pair));
            }
            if(d.event==='error') {denied=true;disconnect();report('unavailable','The Twelve Data streaming subscription was rejected.');return;}
          } else if(!handshakeDone) {
            if(d.error) {lose();return;}
            handshakeDone=true;send(socket,{type:1,target:'Subscribe',arguments:[[compact]],invocationId:'1'});
          } else if(d.type===1 && String(d.target).toLowerCase()==='receivetick') {
            subscribed=true;applyTick(d.arguments?.[0],'stream');
          } else if(d.type===3 && d.invocationId==='1') {
            if(d.error) {lose();return;} subscribed=true;
          } else if(d.type===7) {lose();return;}
        }
      };
    }
    function step() {
      if(signal.aborted) return;
      const now=seconds();
      if(!sessionOpen(now)) {
        disconnect();current=null;tick=null;report('closed','The forex session is closed.');return;
      }
      if(slot!==bucket(now)) {
        resetWindow(bucket(now));
        if(!denied) report('connecting','Waiting for the current five-minute candle.');
      }
      if(twelve && denied) return;
      if(!ws && now>=retryWs) openSocket();
      if(ws && !subscribed && now-opened>10) disconnect();
      if(ws && socketAccepted && now-lastHeartbeat>=10) { lastHeartbeat=now;send(ws,twelve?{action:'heartbeat'}:{type:6}); }
      if(now>=snapshotDue) void refresh();
      const last=tick?.timestamp??0;
      const missing=now-last>MAX_AGE;
      if(!twelve && now>=pollDue && (!ws || !subscribed || missing || tick?.transport==='poll')) void poll();
      if(missing && now-opened>3) report('stale','Waiting for a fresh market quote.');
      if(ws && subscribed && now-lastStream>=40) disconnect();
    }
    return {
      seed,
      begin() {
        report('connecting','Connecting to selected market.');
        if(external) seed(external);
        step();if(!signal.aborted) pulse=setInterval(step,750);
      },
      stop() { clearInterval(pulse);controller.abort();disconnect(); }
    };
  }
  return {
    start(){if(started)return;started=true;page?.addEventListener('visibilitychange',schedule);schedule();},
    stop(){started=false;page?.removeEventListener('visibilitychange',schedule);active?.stop();active=null;external=null;},
    seed(data){if(data?.pair && data.pair!==pair)return;external=data;active?.seed(data);}
  };
}
