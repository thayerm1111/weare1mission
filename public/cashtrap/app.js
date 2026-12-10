import {liveTrap} from './live-trap.js';
import {createChart} from './chart.js';
import {createWatchLive} from './watch-live.js';
import {createStrengthMeter} from './strength-view.js';
import {trapIcon} from './trap.js';
import {formatPrice,formatMove,rowWatches,watchNarrative,paintWatchPlans,moveWatchPrices} from './watch-view.js';
import {createBrokerBook} from './broker.js';
import {capturedBrokerList} from './broker-snapshot.js';
import {flags,currencyName} from './flags.js';
import {icon,wireIcons} from './icons.js';

const $ = id => document.getElementById(id);
const clean = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const instruments = ['trend','waves','activity','area','layers','sliders'];
const pairPattern = /^[A-Z]{3}\/[A-Z]{3}$/;
let serverOffsetMs = 0;
const seconds = () => Math.floor((Date.now()+serverOffsetMs)/1000);
const fmt = formatPrice;
const fmtClock = time => new Date(time*1000).toLocaleTimeString('en-GB',{timeZone:'UTC',hour:'2-digit',minute:'2-digit'});
const fmtDate = time => new Date(time*1000).toLocaleDateString('en-GB',{timeZone:'UTC',day:'2-digit',month:'short',year:'numeric'});
function duration(time){
  const remaining=Math.ceil(Math.max(0,time));
  return Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0');
}
function stored(key){try{return sessionStorage.getItem(key)}catch{return null}}
function remember(key,value){try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key)}catch{}}
const pendingKey='cashtrap-included-scan-v1';
const unlockKey='cashtrap-pending-unlock-v1';
const changeKey='cashtrap-pass-changed';
let pass=null, checking=false, unlocking=false, accessRevision=0, nextAccessCheck=0;
let pendingUnlock=stored(unlockKey);
function passActive(){return !!(pass?.active && seconds()<pass.expiresAt);}
let pendingId=stored(pendingKey), scanning=false, refreshing=false, nextWatchCheck=0, generation=0;
let basket=null, records=new Map(), selected='', query='', filter='ALL', hoverBar=null;
const liveFeeds=new Map();
let tape=null,tapeKey='',tapeUpdate=null,tapeState={status:'connecting'},tickFrame=0,lastClockKey='';
let rankKey='',visibleKey='',revision=0,previousFresh='',toastTimer;
const overlay={bb:true,ema:true,zone:true};
const saved=readSaved();
const strength=createStrengthMeter({now:seconds,formatTime:fmtClock,onChange(){rankKey='';paintRanking();}});
let lookup=null, lookupTimer, lastRanked='', matchesOpen=false;
const regularPairs=capturedBrokerList.pairs.map(row=>row.pair);
function lookupPairs(){return broker.linked()?regularPairs.filter(pair=>broker.has(pair)):regularPairs;}
function chartContext(){return lookup||basket;}
function contextAccess(context){return context===lookup?passActive():context?.accessType!=='flow_pass'||(pass?.included&&passActive());}
function chartRecord(){return lookup?lookup.record:records.get(selected);}
function activeMap(){return records;}
function pairs(){return [...records.keys()];}
function fresh(record){
  if(record?.status!=='fresh'||!record.result)return false;
  const context=lookup&&record===lookup.record?lookup:basket;
  return !!context&&seconds()<record.expiresAt&&seconds()<context.watchExpiresAt&&
    contextAccess(context);
}
function currentResult(record){return fresh(record)?liveTrap(record,liveFeeds.get(record?.pair)?.state.status==='live'?liveFeeds.get(record?.pair)?.tick:null,seconds()):record?.result;}
function directionOf(record){return fresh(record)?currentResult(record).direction:'WAIT';}
function scoreRank(pair){const r=records.get(pair);return !fresh(r)?-1:(directionOf(r)==='WAIT'?0:100)+r.result.score;}
function sortedPairs(){return pairs().sort((a,b)=>scoreRank(b)-scoreRank(a));}
function missingReason(record){
  if(lookup&&(!record||record===lookup.record))return !passActive()?'Your scanner access has ended.':lookup.error||'Loading five-minute candles…';
  if(!basket)return passActive()?'Search a pair or scan to see up to ten of the strongest setups.':'Unlock 30 minutes of unlimited scans for 10 credits.';
  if(seconds()>=basket.watchExpiresAt)return passActive()?'Watch ended. Scan again to refresh your pairs.':'Watch ended. Unlock a pass to scan again.';
  if(seconds()>=basket.scan.expiresAt)return 'Next five-minute call is being checked.';
  return record?.message||'No fresh closed candle for this pair.';
}
function readSaved(){try{const v=JSON.parse(localStorage.getItem('cashtrap-stars')||'[]');return new Set(Array.isArray(v)?v.filter(x=>/^[A-Z]{3}\/[A-Z]{3}$/.test(x)):[]);}catch{return new Set();}}

const broker=createBrokerBook(()=>{
  if(lookup&&broker.linked()&&!broker.has(lookup.pair))returnToRanked();
  if(matchesOpen)paintMatches();
  paintBroker();rankKey='';paintRanking();
});
function payout(pair){return broker.linked()?broker.rate(pair):(lookup?.pair===pair?lookup.record?.payout:null)??records.get(pair)?.payout??broker.rate(pair);}
const brokerDate=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function paintBroker(){
  const stamp=brokerDate.format(broker.linked()?broker.observedAt():basket?.scan.broker?.observedAt||broker.observedAt());
  const current=broker.linked(),pct=payout(selected);
  $('selectedPayout').textContent=pct===undefined?'—':pct+'% payout';
  $('payoutTime').textContent=(current?'Broker tab':'Last listed')+' · '+stamp;
  $('brokerStatus').textContent=(current?'Linked · ':'Snapshot · ')+stamp;
  $('brokerStatus').title='Market Direct’s regular five-minute Options list';
  const status=$('linkStatus');
  if(status)status.textContent=(current?'Broker tab linked':'Showing last broker snapshot')+' · '+broker.symbols().length+' pairs · '+stamp;
  if($('linkReason'))$('linkReason').textContent=current?'':broker.reason();
}
wireIcons();
const chart=createChart($('chartHost'),{
  onHover:bar=>{hoverBar=bar;paintOHLC();},
  onViewport({count,canZoomIn,canZoomOut}){
    $('zoomIn').disabled=!canZoomIn;
    $('zoomOut').disabled=!canZoomOut;
    const label='Chart zoom · '+count+(count===1?' visible candle':' visible candles');
    $('chartZoom').title=label;
    $('chartZoom').setAttribute('aria-label',label);
  }
});
function toast(message){$('notice').textContent=message;$('notice').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('notice').classList.remove('show'),4300);}
function stopSelectedTape(){
  for(const feed of liveFeeds.values())feed.tape.stop();
  liveFeeds.clear();tape=null;tapeKey='';
  tapeUpdate=null;tapeState={status:'connecting'};lastClockKey='';
  cancelAnimationFrame(tickFrame);tickFrame=0;
  chart.setLive(null);
}

function usableTick(){
  const context=chartContext();
  if(!context||!contextAccess(context)||seconds()>=context.watchExpiresAt||tapeState.status!=='live'||tapeUpdate?.pair!==selected)return null;
  const now=seconds();
  return now>=tapeUpdate.bar.time&&now<tapeUpdate.bar.time+300&&now-tapeUpdate.timestamp<=20?tapeUpdate:null;
}
function scheduleQuotePaint(){
  if(tickFrame||document.hidden)return;
  tickFrame=requestAnimationFrame(()=>{tickFrame=0;paintInstrument();paintRanking();paintLiveQuote();});
}
function setText(id,value){
  const el=$(id);if(el.textContent!==value)el.textContent=value;
}
function paintLiveQuote(){
  const context=chartContext(),r=chartRecord(),last=r?.bars.at(-1),tick=usableTick(),b=tick?.bar||last;
  const now=seconds(),open=now-now%300;
  const closed=tapeState.status==='closed',left=300-(now-open);
  const time=Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
  const status=tick?'live':tapeState.status==='live'?'stale':tapeState.status;
  setText('quote',fmt(b?.close,selected));
  const statusLabel=!r?'':seconds()>=context.watchExpiresAt?'Last scan close':tick?(tick.transport==='stream'?'Live ticks':'Live quotes'):closed?'Market closed':status==='unavailable'?'Quote unavailable':status==='stale'?'Quote delayed':'Connecting to quotes';
  setText('quoteState',statusLabel);
  $('quoteState').dataset.state=tick?'live':'stale';
  $('quoteState').title=tick?'Latest quote at '+new Date(tick.timestamp*1000).toISOString().slice(11,19)+' UTC':tapeState.message||'Waiting for market data';
  setText('candleClock',closed||!r||seconds()>=context.watchExpiresAt?'':(tick?'Candle closes in ':'5m clock · ')+time);
  const prevClose=r?.bars.at(-2)?.close;
  const delta=tick?b.close-b.open:b&&prevClose!=null?b.close-prevClose:null;
  setText('quoteChange',delta==null?'':formatMove(delta,selected)+(tick?' · this candle':' · last close'));
  $('quoteChange').className='sub '+(delta<0?'neg':'pos');
  const clockKey=tick?[selected,tick.timestamp,b.open,b.high,b.low,b.close,time].join('|'):'';
  if(clockKey!==lastClockKey){
    lastClockKey=clockKey;
    chart.setLive(tick?{pair:selected,mode:'live',bar:b,countdown:time,liveTime:tick.timestamp}:null);
  }
  if(tick)setText('chartDate',fmtDate(b.time)+' · '+fmtClock(b.time)+' candle forming');
  else if(last)setText('chartDate',fmtDate(last.time)+' · '+fmtClock(last.time)+' closed candle');
  const watches=currentResult(r)?.watch;
  if(fresh(r)&&watches?.length&&b)moveWatchPrices(watches,selected,b.close,!!tick);
  paintOHLC();
}

// Watch the pinned basket as well as a direct lookup. Price touches update the
// ranking immediately without waiting for the next server candle-close scan.
function syncSelectedTape(){
  const wanted=new Map();
  if(!document.hidden){
    if(basket&&contextAccess(basket)&&seconds()<basket.watchExpiresAt)
      for(const pair of records.keys())wanted.set(pair,basket.id);
    if(lookup&&contextAccess(lookup)&&seconds()<lookup.watchExpiresAt&&lookup.record)
      wanted.set(lookup.pair,lookup.id);
  }
  for(const [pair,feed] of liveFeeds){
    if(wanted.get(pair)!==feed.context){feed.tape.stop();liveFeeds.delete(pair);}
  }
  for(const [pair,context] of wanted){
    if(liveFeeds.has(pair))continue;
    const feed={context,tick:null,state:{status:'connecting'},tape:null};
    liveFeeds.set(pair,feed);
    const changed=()=>{
      if(liveFeeds.get(pair)!==feed)return;
      if(pair===selected){tapeUpdate=feed.tick;tapeState=feed.state;}
      scheduleQuotePaint();
    };
    feed.tape=createWatchLive({pair,provider:'biquote',
      onStatus(data){feed.state=data;if(data.status!=='live')feed.tick=null;changed();},
      onBar(data){feed.tick=data;feed.state={status:'live'};changed();}
    });
    feed.tape.start();
  }
  const feed=liveFeeds.get(selected);
  tape=feed?.tape||null;tapeKey=feed?feed.context+'|'+selected:'';
  tapeUpdate=feed?.tick||null;tapeState=feed?.state||{status:'connecting'};
}

function paintOHLC(){
  const b=hoverBar||usableTick()?.bar||chartRecord()?.bars?.at(-1);
  const html=b?['open','high','low','close'].map(k=>'<span><em>'+k[0].toUpperCase()+'</em> '+fmt(b[k],selected)+'</span>').join(''):'';
  $('ohlc').innerHTML=html;
}
function fillCell(title,txt,vote,iconName){
  return '<div class="confirmcell"><div class="celltop"><strong><i>'+icon(iconName)+'</i>'+clean(title)+'</strong><span class="vote '+vote.toLowerCase()+'">'+(vote==='WAIT'?'Neutral':vote)+'</span></div><div class="detail">'+clean(txt)+'</div></div>';
}
function paintInstrument(){
  const context=chartContext(),record=chartRecord(),bars=record?.bars||[],latest=bars.at(-1),r=currentResult(record);
  if(!bars.length){
    $('zoomIn').disabled=true;
    $('zoomOut').disabled=true;
    $('chartZoom').title='';
    $('chartZoom').setAttribute('aria-label','Chart zoom');
  }
  const eligible=!!fresh(record),dir=directionOf(record),cls=dir.toLowerCase(),basis=(dir==='WAIT'?'':dir+' · ')+selected;
  const key=[selected,revision,eligible,dir,r?.timing,passActive(),context&&seconds()>=context.watchExpiresAt].join(':');
  if(key===visibleKey)return;visibleKey=key;
  $('instrument').textContent=selected||'Five-minute chart';$('fullname').textContent=selected?selected.split('/').map(currencyName).join(' / '):'Market Direct forex';$('chartFlag').innerHTML=selected?flags(selected):'';
  $('signalPair').textContent=selected;$('direction').textContent=eligible?dir:lookup?(!passActive()?'Expired':lookup.loading?'Loading':lookup.error?'Unavailable':'Pending'):basket&&seconds()>=basket.watchExpiresAt?'Expired':record?'Pending':'Ready';$('directionIcon').innerHTML=trapIcon(dir);
  const reversal=eligible&&r?.setup==='momentum';
  const trapLabel=dir==='UP'?'Buy trap':dir==='DOWN'?'Sell trap':'Entry trap';
  $('trapTitle').textContent=trapLabel+(dir==='WAIT'?(r?.timing==='away'?' · Move left zone':r?.timing==='quote'?' · Awaiting live quote':' · Watching zone'):' · LIVE zone touch');
  document.querySelector('.strip').className='strip '+cls;
  const watches=eligible&&dir==='WAIT'?r?.watch||[]:[];
  const primary=watches[0],focus=usableTick();
  $('zoneTitle').textContent=primary?'Watch price':'Reaction zone';
  $('reaction').textContent=primary?fmt(primary.level,selected):eligible&&r?.zone?r.zone.map(x=>fmt(x,selected)).join(' – '):'—';
  $('entryLabel').textContent=primary?(primary.direction==='UP'?'Potential UP':'Potential DOWN')+' · '+primary.source:eligible&&r?.entry?'Entry ref. '+fmt(r.entry,selected):eligible?(r.timing==='away'?'Move already left · wait for a zone touch':r.timing==='quote'?'Waiting for a fresh live quote':'No usable price level'):context?'Awaiting fresh candles':'Search or scan for a setup';
  paintWatchPlans(watches,selected,focus?.bar.close??latest?.close,!!focus);
  $('marketFlow').textContent=r&&bars.length>=25?r.flow:'—';
  $('flowContext').textContent=r&&bars.length>=25?r.confirmations[0].detail:'Five-minute structure';
  const score=eligible&&r?r.score:null;
  $('score').innerHTML=score==null?'—':'<b>'+score+'</b><em> / 6</em>';
  $('scorebars').innerHTML=Array.from({length:6},(_,i)=>'<i'+(score!=null&&i<score?' class="hit"':'')+'></i>').join('');
  $('alignCaption').textContent=score==null?'Awaiting fresh candles':r.live?score+' checks · live, unconfirmed':r.lean==='WAIT'?'Even directional votes':score+' favor '+r.lean.toLowerCase();
  const empty=$('chartEmpty');empty.hidden=!!bars.length;empty.textContent=missingReason(record);
  $('chartDate').textContent=latest?fmtDate(latest.time)+' · '+fmtClock(latest.time)+' candle'+(!eligible?' · Historical':''):'Waiting for price history';
  hoverBar=null; const analysis=r||{series:{},zone:null};
  lastClockKey='';
  chart.setData({pair:selected,bars,analysis:eligible?analysis:{...analysis,zone:null,watch:[],direction:'WAIT',lean:'WAIT'}});
  paintLiveQuote();
  const blank=['Market flow','Bollinger Bands','RSI','Stochastic','EMA 200','DMI Stoch'].map(name=>({name,vote:'WAIT',detail:'Awaiting candle history'}));
  $('confirmList').innerHTML=(r?.confirmations||blank).map((v,i)=>fillCell(v.name,v.detail,eligible?v.vote:'WAIT',instruments[i])).join('');
  $('direction').title=basis;
}
function filteredPairs(){return sortedPairs().filter(p=>(!query||p.replace('/','').includes(query))&&(filter==='ALL'||filter==='SAVED'&&saved.has(p)||filter===directionOf(activeMap().get(p))));}
function paintRanking(){
  const visible=filteredPairs();
  const key=[revision,filter,query,selected,visible.map(p=>[p,payout(p),scoreRank(p),directionOf(activeMap().get(p)),activeMap().get(p)?.result?.flow,activeMap().get(p)?.revision,activeMap().get(p)?.status,saved.has(p)?1:0].join(':')).join('|')].join('\n');
  if(key===rankKey)return;rankKey=key;
  const rows=$('rankRows');
  const focused=rows.contains(document.activeElement)?{pair:document.activeElement.dataset.pair,act:document.activeElement.dataset.act}:null;
  rows.innerHTML=visible.map(p=>{
    const r=activeMap().get(p),view=currentResult(r),valid=!!fresh(r)&&!!r?.result,dir=directionOf(r),badge=!r?'Pending':!valid?(basket&&seconds()>=basket.watchExpiresAt?'Expired':'Inactive'):dir==='WAIT'?'Wait':dir;
    const flow=r?.bars?.length>=25?r.result?.flow:'';
    const tip=!valid?missingReason(r):dir==='WAIT'?'Waiting for a qualified reaction':dir+' for the next five-minute candle';
    const stock=badge==='Inactive'?'stale':dir.toLowerCase();
    const watches=valid&&dir==='WAIT'?view.watch||[]:[];
    const reversal=valid&&view.setup==='momentum'&&dir!=='WAIT';
    const rowNote=dir!=='WAIT'?'Live zone touch · unconfirmed':watchNarrative(watches,p);
    const marked=valid&&dir!=='WAIT';
    const badgeHtml='<span title="'+clean(tip)+'" class="rankbadge '+(marked?'trap-badge ':'')+stock+'">'+(marked?trapIcon(dir):'')+badge+'</span>';
    const setupNote=dir!=='WAIT'?'<span class="rowwatch reversal-note"><b>LIVE · Zone touch</b></span>':rowWatches(watches,p);
    return '<div role="listitem" class="rankrow '+(p===selected?'selected':'')+'"><button type="button" data-act="pair" data-pair="'+p+'" class="pairpick" aria-pressed="'+(p===selected)+'" aria-label="'+p+', '+clean(badge)+(rowNote?', '+clean(rowNote):'')+', '+(payout(p)==null?'payout unavailable, ':payout(p)+' percent broker payout, ')+(valid?view.score+' of 6':'no current score')+'"><span class="pairidentity">'+flags(p)+'<span class="pairlabel"><strong>'+p+'</strong><small>'+clean(flow||(r?'No recent data':'In queue'))+'</small></span></span><span class="ranksignal">'+badgeHtml+'</span><span class="rankpayout" title="Market Direct listed payout">'+(payout(p)==null?'—':payout(p)+'%')+'</span><span class="rankscore">'+(valid?view.score+'<em>/6</em>':'—')+'</span>'+setupNote+strength.rowNote(p)+'</button><button type="button" class="savepair '+(saved.has(p)?'starred':'')+'" data-act="save" data-pair="'+p+'" title="'+(saved.has(p)?'Unsave':'Save')+' '+p+'" aria-pressed="'+saved.has(p)+'" aria-label="'+(saved.has(p)?'Unsave':'Save')+' '+p+'">'+icon('star')+'</button></div>';
  }).join('')||'<div class="listempty">'+(query?'No matching currency pairs.':filter==='SAVED'?'Star a pair to save it here.':filter==='UP'||filter==='DOWN'?'No qualified '+filter+' setups on this candle.':'Your ranked watchlist appears after a scan.')+'</div>';
  if(focused&&focused.pair){const node=Array.from(rows.querySelectorAll('[data-act]')).find(n=>n.dataset.act===focused.act&&n.dataset.pair===focused.pair);node?.focus({preventScroll:true});}
}

function paintStatus(){
  paintBroker();
  const now=seconds(), active=basket&&contextAccess(basket)&&now<basket.watchExpiresAt, current=active&&now<basket.scan.expiresAt;
  const r=chartRecord(),live=records.size?pairs().filter(p=>fresh(records.get(p))).length:0;
  const unlocked=passActive(), included=unlocked&&pass.included;
  strength.sync(selected,unlocked?pass.expiresAt:0);
  $('unlockBtn').hidden=!pass||unlocked;
  $('unlockBtn').disabled=unlocking||scanning;
  $('unlockBtn').querySelector('span').textContent=unlocking?'Unlocking…':pendingUnlock?'Retry unlock · 10 credits':'Unlock · 10 credits';
  $('checkPass').hidden=!!pass||checking;
  $('scanBtn').hidden=!unlocked;
  $('scanBtn').disabled=scanning;
  $('scanBtn').querySelector('span').textContent=scanning?'Scanning…':pendingId?'Retry last scan':'Scan pairs';
  $('modeBadge').className='modebadge '+(unlocked?'live':'pending');
  setText('modeName',included?'Included with FLOW Pass':unlocked?'Pass · '+duration(pass.expiresAt-now)+' left':!pass?(checking?'Checking access…':'Access unavailable'):pass.expiresAt?'Access ended':'30-minute pass');
  setText('universeCount',(basket?records.size:0)+' watched');
  if(!basket){
    setText('rankdate','A scan selects up to ten pairs for three five-minute candles.');
    setText('signalWindow',included?'Unlimited Cashtrap usage included':unlocked?'Unlimited scans during your pass':'30-minute scanner access');
  }else{
    const candles=Math.ceil(Math.max(0,basket.watchExpiresAt-now)/300);
    setText('rankdate',active?(basket.accessType==='legacy'?'Previous watch · ':'')+candles+' watch candle'+(candles===1?'':'s')+' left · '+live+'/'+records.size+' current':'Watch ended · '+(unlocked?'scan again to select new pairs':'unlock a pass to scan again'));
    const rem=r?Math.max(0,r.expiresAt-now):0;
    setText('signalWindow',fresh(r)?fmtClock(basket.scan.window)+'–'+fmtClock(basket.scan.expiresAt)+' UTC · '+duration(rem)+' left':!active?'Watch expired':!current?'Refreshing this watch…':'No current signal');
  }
  if(lookup){
    const call=lookup.scan;
    setText('signalWindow',!unlocked?'Access ended':fresh(r)?fmtClock(call.window)+'–'+fmtClock(call.expiresAt)+' UTC · '+duration(Math.min(call.expiresAt,pass.expiresAt)-now)+' left':lookup.error||'Checking this pair…');
  }
  $('marketFinder').hidden=!unlocked;
  $('backToRanking').hidden=!lookup||!records.size;
  if(!unlocked)closeMatches();
  setText('footSource',basket?'Five-minute FX · '+fmtDate(basket.scan.asOf)+' · '+fmtClock(basket.scan.asOf)+' UTC':'Market Direct · Indicative forex prices');
  paintPicker();
}
function paint(){syncSelectedTape();paintInstrument();paintRanking();paintStatus();}
function selectPair(pair){
  if(!records.has(pair))return;
  clearLookup();selected=pair;lastRanked=pair;visibleKey='';hoverBar=null;paint();
}
function closeMatches(){
  clearTimeout(lookupTimer);matchesOpen=false;
  $('marketMatches').hidden=true;
  $('marketSearch').setAttribute('aria-expanded','false');
}
function matchingPairs(){
  const term=$('marketSearch').value.trim().replace(/[/\s]/g,'').toUpperCase();
  return lookupPairs().filter(pair=>pair.replace('/','').includes(term));
}
function exactPair(value=$('marketSearch').value){
  const term=value.trim().toUpperCase();
  return lookupPairs().find(pair=>pair===term||pair.replace('/','')===term);
}
function paintMatches(){
  if(!passActive()){closeMatches();return;}
  matchesOpen=true;
  const box=$('marketMatches');
  box.innerHTML=matchingPairs().map(pair=>'<button type="button" data-symbol="'+pair+'">'+flags(pair)+'<strong>'+pair+'</strong></button>').join('')||'<p>No matching Market Direct forex pair.</p>';
  box.hidden=false;$('marketSearch').setAttribute('aria-expanded','true');
}
function clearLookup(){
  lookup?.controller?.abort();lookup=null;
  closeMatches();$('marketSearch').value='';
}
function returnToRanked(){
  clearLookup();selected=records.has(lastRanked)?lastRanked:(sortedPairs()[0]||'');
  hoverBar=null;visibleKey='';paint();
}
function openLookup(pair){
  if(!passActive()||!lookupPairs().includes(pair))return;
  closeMatches();$('marketSearch').value=pair;
  $('marketSearch').blur();
  if(lookup?.pair===pair&&(lookup.loading||fresh(lookup.record)))return;
  lookup?.controller?.abort();
  if(!lookup&&records.has(selected))lastRanked=selected;
  lookup={id:'pair/'+pair,pair,record:null,scan:null,watchExpiresAt:0,nextCheck:0,error:'',loading:false};
  selected=pair;visibleKey='';hoverBar=null;refreshLookup(lookup);
}
async function refreshLookup(view){
  if(view!==lookup||view.loading||!passActive())return;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),20000);
  view.controller=controller;view.loading=true;view.error='';visibleKey='';paint();
  try{
    const r=await fetch('/api/cashtrap/pair?symbol='+encodeURIComponent(view.pair.replace('/','')),{credentials:'same-origin',cache:'no-store',signal:controller.signal});
    if(view!==lookup||!passActive())return;
    if(!r.ok){
      if(r.status===401||r.status===403){view.watchExpiresAt=0;void checkPass();}
      throw new Error();
    }
    const data=await r.json();if(view!==lookup||!passActive())return;
    const scan=data.scan,raw=scan?.records?.[0];
    if(data.symbol!==view.pair||raw?.pair!==view.pair||raw.status!=='fresh'||!raw.result||
      !Array.isArray(raw.bars)||!raw.bars.length||!Number.isFinite(scan.expiresAt)||
      !Number.isFinite(scan.watchExpiresAt)||scan.watchExpiresAt<=seconds())throw new Error();
    view.scan=scan;view.record=unpackRecord(raw);
    view.watchExpiresAt=Math.min(scan.watchExpiresAt,pass.expiresAt);
    view.nextCheck=view.watchExpiresAt;
  }catch{
    if(view!==lookup)return;
    view.error='Fresh candles unavailable. Retrying…';view.watchExpiresAt=0;view.nextCheck=seconds()+12;
  }finally{
    clearTimeout(timeout);view.loading=false;view.controller=null;
    if(view===lookup){visibleKey='';paint();}
  }
}
const finder=$('marketSearch'),matches=$('marketMatches');
finder.oninput=()=>{
  clearTimeout(lookupTimer);paintMatches();
  const pair=exactPair();if(pair)lookupTimer=setTimeout(()=>openLookup(pair),200);
};
finder.onfocus=paintMatches;
finder.onkeydown=e=>{
  if(e.key==='Escape'){closeMatches();return;}
  if(e.key==='Enter'){
    e.preventDefault();
    const list=matchingPairs(),pair=exactPair()||(list.length===1?list[0]:null);
    if(pair)openLookup(pair);else paintMatches();
  }
  if(e.key==='ArrowDown'){e.preventDefault();paintMatches();matches.querySelector('button')?.focus();}
};
matches.onclick=e=>{const b=e.target.closest('[data-symbol]');if(b)openLookup(b.dataset.symbol);};
matches.onkeydown=e=>{
  const btn=e.target.closest('button');if(!btn)return;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();
    const target=e.key==='ArrowDown'?btn.nextElementSibling:(btn.previousElementSibling||finder);
    target?.focus();
  }
  if(e.key==='Escape'){finder.focus();closeMatches();}
};
document.addEventListener('pointerdown',e=>{if(!$('marketFinder').contains(e.target))closeMatches();});
$('marketFinder').addEventListener('focusout',e=>{if(e.relatedTarget&&!$('marketFinder').contains(e.relatedTarget))closeMatches();});
$('backToRanking').onclick=returnToRanked;
function paintPicker(){
  const picker=$('mobilePair');
  if(!picker)return;
  const key=(lookup?'lookup|':'')+pairs().join('|');
  if(picker.dataset.key!==key){
    const options=pairs().map(p=>new Option(p,p));
    if(lookup){const first=new Option('Choose a watched pair','');first.disabled=true;options.unshift(first);}
    picker.replaceChildren(...options);picker.dataset.key=key;
  }
  picker.value=lookup?'':selected;picker.closest('label').hidden=!records.size;
}
function feedback(message='',action='',href=''){
  $('feedbackText').textContent=message;$('scanFeedback').hidden=!message;
  const link=$('billingAction');link.hidden=!action;link.textContent=action;
  if(href) link.href=href;else link.removeAttribute('href');
}
function showBalance(balance){
  const amount=typeof balance==='number'?balance:Number.isFinite(balance?.dailyLeft)&&Number.isFinite(balance?.purchased)?balance.dailyLeft+balance.purchased:null;
  if(amount!=null)setText('creditBalance',amount.toLocaleString()+(amount===1?' credit':' credits'));
}
let balanceRevision=0;
async function readBalance(){
  const revision=++balanceRevision;
  try{
    const r=await fetch('/api/credits',{credentials:'same-origin',cache:'no-store'});
    if(!r.ok)return;
    const data=await r.json();if(revision===balanceRevision)showBalance(data.balance);
  }catch{}
}
function notifyBalance(balance){
  ++balanceRevision;
  showBalance(balance);if(balance==null)readBalance();
  window.dispatchEvent(new Event('credits-updated'));
  try{if(parent!==window){parent.dispatchEvent(new Event('credits-updated'));parent.postMessage({type:'cashtrap:credits-updated'},location.origin);}}catch{}
}
function setPendingUnlock(id){pendingUnlock=id;remember(unlockKey,id);}
function accountError(status){
  pass=null;
  const signedOut=status===401;
  feedback(signedOut?'Sign in to use Cashtrap.':'An active One Mission membership is required.',
    signedOut?'Sign in':'Open portal',signedOut?'/login?redirect=%2Fportal%2Fcashtrap':'/portal');
}
function setPass(data){
  if(typeof data?.active!=='boolean'||!Number.isFinite(data.serverNow)||
      (data.active&&(!Number.isFinite(data.expiresAt)||data.expiresAt<=data.serverNow)))throw new Error('Invalid pass status');
  serverOffsetMs=data.serverNow*1000-Date.now();
  pass={active:data.active,expiresAt:data.expiresAt,included:data.active&&data.included===true};
  if(basket?.accessType==='flow_pass'&&!pass.included)basket.watchExpiresAt=Math.min(basket.watchExpiresAt,seconds());
  nextAccessCheck=seconds()+60;
  showBalance(data.balance);
}
async function checkPass(){
  if(unlocking)return;
  const revision=++accessRevision;
  checking=true;paintStatus();
  try{
    const r=await fetch('/api/cashtrap/pass',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(revision!==accessRevision)return;
    if(r.status===401||r.status===403){accountError(r.status);return;}
    if(!r.ok)throw new Error();
    const data=await r.json();if(revision!==accessRevision)return;
    const previouslyIncluded=pass?.included;
    setPass(data);
    if(passActive()&&pendingUnlock){setPendingUnlock(null);notifyBalance(data.balance);feedback();}
    else if(pass.included)feedback();
    else if(previouslyIncluded&&!passActive())feedback('Your FLOW Pass access has ended. Unlock 30 minutes for 10 credits to keep scanning.');
    else if(pendingUnlock)feedback('A previous unlock is awaiting confirmation. Retry it to check the same request.');
    else if($('feedbackText').textContent==='Could not check your pass. Check access to try again.')feedback();
  }catch{if(revision===accessRevision&&!pass)feedback('Could not check your pass. Check access to try again.');}
  finally{if(revision===accessRevision){checking=false;nextAccessCheck=seconds()+60;paint();}}
}
async function unlockPass(){
  if(unlocking||!pass||passActive()||scanning)return;
  ++accessRevision;checking=false;unlocking=true;
  if(!pendingUnlock)setPendingUnlock(crypto.randomUUID());
  feedback();paintStatus();
  let reconcile=false;
  try{
    const r=await fetch('/api/cashtrap/pass',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:pendingUnlock}),signal:AbortSignal.timeout(35000)});
    let data={};try{data=await r.json();}catch{}
    if(r.ok){
      setPass(data);setPendingUnlock(null);notifyBalance(data.balance);
      try{localStorage.setItem(changeKey,crypto.randomUUID());}catch{}
      toast(pass.included?'Cashtrap included with FLOW Pass':'Pass active · unlimited scans');return;
    }
    if(r.status===401||r.status===403){setPendingUnlock(null);accountError(r.status);return;}
    if(r.status===402){setPendingUnlock(null);showBalance(data.balance);feedback('You need 10 credits to unlock 30 minutes of scanning.','Get credits','/portal/credits');return;}
    if(r.status===410){setPendingUnlock(null);feedback('That pass has ended. Unlock again to start a new 30-minute pass.');reconcile=true;return;}
    if(data.error==='market_closed'){setPendingUnlock(null);feedback('The forex market is closed. No credits were used.');return;}
    if(r.status===400){setPendingUnlock(null);feedback('Could not start this pass. Try unlocking again.');return;}
    throw new Error();
  }catch{
    feedback('Checking whether your pass opened. If needed, retry the same unlock.');
    reconcile=true;
  }finally{
    unlocking=false;paint();
    if(reconcile)void checkPass();
  }
}
function rememberPending(id){pendingId=id;remember(pendingKey,id);}
function unpackRecord(raw){
  const bars=(raw.bars||[]).map(b=>Array.isArray(b)?{time:b[0],open:b[1],high:b[2],low:b[3],close:b[4]}:b);
  return {...raw,bars,revision:revision+1};
}
function installPayload(payload,expectedId,changingBasket){
  const scan=payload?.scan,id=payload?.requestId||expectedId,end=payload?.watchExpiresAt;
  if(!id||!scan||!Number.isFinite(scan.window)||!Number.isFinite(scan.expiresAt)||!Number.isFinite(scan.asOf)||!Number.isFinite(end)||!Array.isArray(scan.records)||scan.records.length>10)throw new Error('Incomplete scan response');
  const next=new Map();
  for(const raw of scan.records){
    if(!pairPattern.test(raw.pair)||next.has(raw.pair))throw new Error('Invalid member basket');
    if(!changingBasket&&basket?.id===id&&!records.has(raw.pair))throw new Error('Unexpected watch pair');
    next.set(raw.pair,unpackRecord(raw));
  }
  if(!changingBasket&&basket?.id===id&&scan.window<basket.scan.window)return;
  if(!changingBasket&&basket&&id!==basket.id)return;
  basket={id,scan,watchExpiresAt:end,accessType:payload.accessType};records=next;revision++;
  if(changingBasket||!next.has(lastRanked))lastRanked=sortedPairs()[0]||'';
  if(!lookup&&(changingBasket||!next.has(selected)))selected=lastRanked;
  if(changingBasket){filter='ALL';query='';$('pairSearch').value='';syncFilters();}
  visibleKey='';rankKey='';nextWatchCheck=seconds()+8;
  showBalance(payload.balance);paint();
}
async function postScan(){
  if(scanning||!passActive())return;
  if(lookup)returnToRanked();
  scanning=true;const epoch=++generation;
  if(!pendingId)rememberPending(crypto.randomUUID());
  const id=pendingId;feedback();paintStatus();
  try{
    const body={requestId:id};
    if(broker.linked())body.broker={observedAt:broker.observedAt(),pairs:broker.symbols().map(pair=>({pair,payout:broker.rate(pair)}))};
    const response=await fetch('/api/cashtrap/scan',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(70000)});
    let data={};try{data=await response.json();}catch{}
    if(epoch!==generation)return;
    if(response.ok){
      installPayload(data,id,true);rememberPending(null);
      toast('Watching '+records.size+(records.size===1?' pair':' pairs'));return;
    }
    if(data.error==='pass_required'){
      const included=pass?.included;
      rememberPending(null);pass={active:false,expiresAt:seconds(),included:false};
      if(basket?.accessType==='pass'||basket?.accessType==='flow_pass')basket.watchExpiresAt=Math.min(basket.watchExpiresAt,seconds());
      feedback(included?'Your FLOW Pass access has ended. Unlock 30 minutes for 10 credits to keep scanning.':'Your scanner pass has ended. Unlock another 30 minutes to scan again.');
      paint();void checkPass();return;
    }
    if(response.status===401||response.status===403){rememberPending(null);accountError(response.status);return;}
    if(response.status===409&&data.error==='scan_in_progress'){
      if(typeof data.requestId==='string')rememberPending(data.requestId);
      feedback('This scan is still processing. Retry the same scan to retrieve it.');return;
    }
    if(response.status===410){
      rememberPending(null);feedback('That watch has ended. Scan again to open a new watch.');return;
    }
    if(response.status===400||response.status===422){rememberPending(null);feedback('The scan request could not be accepted. Start a new scan.');return;}
    if(data.charged===false||data.refunded===true||data.error==='market_unavailable'){
      rememberPending(null);feedback('Fresh market candles are unavailable. Try scanning again shortly.');return;
    }
    feedback('The scan could not be confirmed. Retry the same scan to check its status.');
  }catch{if(epoch===generation)feedback('The connection was interrupted. Retry the same scan to recover its result.');}
  finally{if(epoch===generation){scanning=false;paintStatus();}}
}
async function refreshWatch(restore=false){
  if(refreshing||scanning||document.hidden)return;
  if(!restore&&(!basket||seconds()>=basket.watchExpiresAt||seconds()<nextWatchCheck))return;
  const epoch=generation,id=restore?null:basket.id;
  refreshing=true;nextWatchCheck=seconds()+8;
  try{
    const response=await fetch('/api/cashtrap/watch'+(id?'?requestId='+encodeURIComponent(id):''),{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if(epoch!==generation||scanning)return;
    if(!response.ok){if(id&&(response.status===410||response.status===404)){basket.watchExpiresAt=Math.min(basket.watchExpiresAt,seconds());visibleKey='';paint();}return;}
    const data=await response.json();if(epoch!==generation||scanning||!data?.scan)return;
    installPayload(data,id,restore||!basket);
    if(pendingId&&pendingId===data.requestId){rememberPending(null);paintStatus();}
  }catch{}finally{refreshing=false;}
}
function syncFilters(){for(const b of document.querySelectorAll('[data-filter]')){const on=filter===b.dataset.filter;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on);}}
function toggleSave(p){
  if(saved.has(p))saved.delete(p);else saved.add(p);
  try{localStorage.setItem('cashtrap-stars',JSON.stringify([...saved]));}catch{}
  paintRanking();
}
const modal=$('modal');
const closeButton='<button class="closemodal icon-btn" aria-label="Close dialog">'+icon('close')+'</button>';
function dialogHead(title,iconName){return '<div class="modalhead"><div><span class="sectionicon">'+icon(iconName)+'</span><h2 id="dialogTitle">'+title+'</h2></div>'+closeButton+'</div>';}
function showModal(kind){
  if(kind==='payouts'){
    $('modalContent').innerHTML=dialogHead('Market Direct payouts','radio')+`<div class="modalbody">
      <div id="linkStatus" class="feedstatus"></div><p class="payoutnote" id="linkReason"></p>
      <p>Cashtrap scans Market Direct’s regular five-minute currency options. Each percentage comes from the broker. A dated snapshot stays visible between updates.</p>
      <div class="payoutguide"><h3>Link your broker tab in Chrome</h3><ol>
        <li>Download and unzip <strong>Cashtrap Payout Link</strong>.</li>
        <li>Open <strong>chrome://extensions</strong>, turn on <strong>Developer mode</strong>, select <strong>Load unpacked</strong> and choose the folder containing <strong>manifest.json</strong>.</li>
        <li>Refresh Cashtrap and Market Direct. In a Market Direct tab, select a regular currency option with <strong>5min</strong> expiry. Open the asset picker, select <strong>Options → Currencies</strong> and clear its search.</li>
        <li>Keep the picker open. Cashtrap reads the displayed pair names and percentages as they change.</li>
      </ol></div>
      <p class="modal-source">The link passes rates between these two tabs locally. The chart feed supplies five-minute candles. Payouts update separately from your ranked watch.</p></div>
      <div class="modalfoot"><a href="./cashtrap-payout-link.zip" class="secondary" download>Download payout link</a><button class="primary" id="checkLink">Check link</button></div>`;
    paintBroker();broker.request();$('checkLink').onclick=()=>{broker.request();toast('Checking for the Market Direct payout link…');};
  }else if(kind==='guide'){
    const rules=[
      ['Market flow','Compare two 12-candle windows. Higher highs and higher lows favor UP, and lower highs and lower lows favor DOWN. Inside a range, look for UP at the lower edge and DOWN at the upper edge.'],
      ['Bollinger Bands · 20, 2σ','A wick touching an outer band and a close back inside supports a reaction. The lower band votes UP and the upper band votes DOWN.'],
      ['RSI · 4','At 20 or below, RSI votes UP. At 80 or above, it votes DOWN. The first candle leaving an extreme can also count while RSI remains below 35 or above 65. The second line is the four-period average.'],
      ['Stochastic · 5, 1, 1','The fast %K follows the same 20/80 extreme and exit rules as RSI. At this smoothing setting, %K and %D overlap.'],
      ['EMA · 200','A close above the 200-period exponential moving average supports UP. A close below it supports DOWN. A small buffer keeps a close on the line neutral.'],
      ['DMI Stochastic · 10, 3, 3','B marks the first upward turn from 10 or lower. S marks the first downward turn from 90 or higher. Each letter marks one DMI observation on a closed candle. A full Trap requires the other setup checks.']
    ];
    const ruleList=rules.map(([name,detail],i)=>'<div><span class="guideglyph">'+icon(instruments[i])+'</span><section><h3>'+name+'</h3><p>'+detail+'</p></section></div>').join('');
    $('modalContent').innerHTML=dialogHead('Signal guide','book')+`<div class="modalbody">
      <div class="guideintro"><b>Reading the next five minutes</b><p>A blue Trap marks UP and a red Trap marks DOWN. A LIVE Trap appears on the forming candle as a fresh quote touches a prepared zone with at least four checks. It can disappear before the candle closes. WAIT shows the next zone to watch; a past wick touch does not trigger a new entry.</p></div>
      <div class="guideintro"><b>Momentum reversal</b><p>For DOWN, price rejects the upper band or range high, then closes below both its open and the previous close. RSI crosses below its average from the overbought area, Stochastic falls through 80, and DMI Stochastic turns down from 90 or higher. These are the separate closed-candle confirmation rules. Live countertrend traps arm when all three oscillators are at their extremes and activate at the prepared band zone before the close. The broader trend and EMA can still point up.</p><p>For UP, the candle rejects the lower edge and closes above its open and the previous close. RSI crosses above its average from the oversold area, Stochastic rises through 20, and DMI Stochastic turns up from 10 or lower.</p></div>
      <details class="momentum-example"><summary>Review the USD/JPY example<time datetime="2026-12-07T22:45:00-06:00">Dec 7, 2026 · 10:45 p.m. CT</time></summary><div class="example-body"><div class="example-result"><span class="trap-badge down">${trapIcon('DOWN')}Sell / DOWN</span><strong>Momentum reversal</strong></div><p class="example-window">Historical window · 10:45–10:50 p.m. CT</p><dl class="example-measures"><div><dt>Upper band tested</dt><dd>160.5298</dd></div><div><dt>Last close</dt><dd>160.5245</dd></div></dl><div class="example-facts">RSI crossed below its signal as it fell from 87.9 to 81.2. Stochastic fell from 86.0 to 78.5. DMI Stochastic turned down from 100.0 to 91.4.</div></div></details>
      <div class="guideintro"><b>Trend and range reactions</b><p>At least four of the six checks must agree with market flow at an outer band or range edge. The DMI check for this setup counts a cross back through 10 or 90. The score counts agreeing checks.</p></div>
      <div class="guidelist">${ruleList}</div>
      <div class="guideintro"><b>Entry and expiry</b><p>The entry reference is the tested band or range edge. Levels and oscillator checks are prepared from the previous completed candle, then every watched pair is monitored for a live zone touch. The zone extends 0.15 × ATR(14) on either side. A live entry is actionable only while a fresh quote is inside its zone. Once price leaves, the display returns to WAIT. Each setup also expires at the end of its five-minute window. Your broker’s quote can differ from the chart feed.</p></div>
      <div class="guideintro"><b>Cashtrap access</b><p>Cashtrap is included with the $99/month FLOW Pass: unlimited scans, pair searches, charts and currency strength while your plan is active, with no Cashtrap credit charges. Members without an active FLOW Pass can unlock 30 minutes of unlimited scanning for 10 credits. That timer starts when you unlock and continues if you leave; another pass is only purchased when you choose Unlock again. Search any regular Market Direct pair by ticker to open its candles and entry levels. Each scan selects up to ten pairs, updating at each five-minute close for up to three candles or until access ends. Scan again whenever you want to select a new watch.</p></div>
      <div class="guideintro"><b>Currency strength</b><p>The 0–100 meters use price changes across Market Direct pairs on the last five-minute close. A reading of 50 is neutral. The comparison gives context alongside your six confirmations.</p></div>
      <div class="guideintro"><b>Chart navigation</b><p>Use +, the scroll wheel, or pinch to zoom down to three candles. Drag to pan through earlier candles at the same size. At tight zoom, the price scale follows the visible highs and lows. Drag up on the right-hand price scale to make movements taller, or drag down to compress them. Double-click to reset.</p></div>
      </div><div class="modalfoot"><button class="secondary closemodal">Done</button></div>`;

  }
  modal.setAttribute('aria-labelledby','dialogTitle');
  for(const b of modal.querySelectorAll('.closemodal'))b.onclick=()=>modal.close();
  modal.showModal();
}
modal.addEventListener('click',e=>{if(e.target===modal)modal.close();});
for(const b of document.querySelectorAll('[data-open]'))b.onclick=()=>showModal(b.dataset.open);
$('rankRows').onclick=e=>{
  const b=e.target.closest('[data-act]');if(!b)return;
  const p=b.dataset.pair;if(b.dataset.act==='save')toggleSave(p);
  else{selectPair(p);if(matchMedia('(max-width: 780px)').matches)$('chartPanel').scrollIntoView({behavior:'smooth',block:'start'});}
};
$('pairSearch').oninput=e=>{query=e.target.value.toUpperCase().replace(/[^A-Z]/g,'');paintRanking();};
$('pairSearch').onkeydown=e=>{
  if(e.key!=='Enter'||!passActive())return;
  const pair=exactPair(e.target.value);if(!pair)return;
  e.preventDefault();e.target.value='';query='';paintRanking();openLookup(pair);
  e.target.blur();$('chartPanel').scrollIntoView({behavior:'smooth',block:'start'});
};
for(const b of document.querySelectorAll('[data-filter]'))b.onclick=()=>{filter=b.dataset.filter;syncFilters();paintRanking();};
$('scanBtn').onclick=postScan;
$('unlockBtn').onclick=unlockPass;
$('checkPass').onclick=checkPass;
$('mobilePair').onchange=e=>selectPair(e.target.value);
$('browsePair').onclick=()=>{
  const field=$(passActive()?'marketSearch':'pairSearch');
  field.focus({preventScroll:true});field.scrollIntoView({behavior:'smooth',block:'center'});
};
$('zoomIn').onclick=()=>chart.zoom(1.25);$('zoomOut').onclick=()=>chart.zoom(.8);$('resetChart').onclick=()=>chart.reset();
for(const b of document.querySelectorAll('[data-overlay]'))b.onclick=()=>{const k=b.dataset.overlay;overlay[k]=!overlay[k];b.classList.toggle('active',overlay[k]);b.setAttribute('aria-pressed',overlay[k]);chart.setOverlays(overlay);};
function exitExpanded(){$('chartPanel').classList.remove('expanded');document.body.classList.remove('has-expanded');$('fullscreen').setAttribute('aria-label','Expand chart');$('fullscreen').title='Expand chart';}
$('fullscreen').onclick=()=>{const panel=$('chartPanel');if(panel.classList.contains('expanded'))exitExpanded();else{panel.classList.add('expanded');document.body.classList.add('has-expanded');$('fullscreen').setAttribute('aria-label','Collapse chart');$('fullscreen').title='Collapse chart';}};
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!modal.open)exitExpanded();
  if(e.key==='/'&&!modal.open&&!['INPUT','TEXTAREA'].includes(e.target.tagName)){e.preventDefault();$('browsePair').click();}
});

function tick(){
  if(document.hidden)return;
  const now=seconds();
  if(pass&&!checking&&!unlocking&&now>=nextAccessCheck)void checkPass();
  const key=pairs().map(p=>fresh(records.get(p))?1:0).join('')+'|'+(basket&&now>=basket.watchExpiresAt)+'|'+passActive();
  if(key!==previousFresh){previousFresh=key;visibleKey='';rankKey='';paint();}else{paintInstrument();paintRanking();paintLiveQuote();paintStatus();}
  if(lookup&&passActive()&&now>=lookup.nextCheck&&!lookup.loading)refreshLookup(lookup);
  if(basket&&now<basket.watchExpiresAt){
    const waitingForClose=now-basket.scan.window<90&&pairs().some(p=>!fresh(records.get(p)));
    if(now>=basket.scan.expiresAt||waitingForClose)refreshWatch();
  }
}
window.addEventListener('pagehide',stopSelectedTape);
window.addEventListener('pageshow',e=>{if(e.persisted){broker.request();checkPass();tick();syncSelectedTape();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopSelectedTape();else{broker.request();checkPass();tick();syncSelectedTape();}});
setInterval(tick,1000);
window.addEventListener('storage',e=>{if(e.key===changeKey){checkPass();readBalance();}});
checkPass();paint();broker.request();readBalance();refreshWatch(true);
