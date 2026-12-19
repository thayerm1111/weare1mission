import {randomUUID} from 'node:crypto'
import {evaluate} from './strategy.cjs'

const day=t=>new Date(t).toISOString().slice(0,10)
const positive=x=>Number.isFinite(x)&&x>0
const fresh=(at,ms)=>Number.isFinite(at)&&Date.now()>=at&&Date.now()-at<ms
const flat=b=>!b.positions.length&&!b.orders.length
export function initial(){
  return {mode:'watch',authorized:false,peak:null,dayStart:null,day:null,tick:0,equity:null,balance:null,
    dailyFloor:null,peakFloor:null,profitFloor:null,risk:.25,daily:.75,trail:3,trades:0,position:null,
    pending:null,log:[],note:'Monitoring only. Entries are off.'}
}
export function say(s,msg){
  s.note=msg
  if(s.log[0]?.msg!==msg)s.log=[{at:Date.now(),msg},...s.log.slice(0,49)]
}
export function limitsValid({risk,daily,trail}){
  return [risk,daily,trail].every(Number.isFinite)&&risk>=.05&&risk<=.5&&daily>=.25&&daily<=2&&trail>=1&&trail<=5&&risk<=daily&&daily<=trail
}
export function observe(s,b){
  if(!Number.isFinite(b.equity)||!Number.isFinite(b.balance)||!fresh(b.at,10000))throw Error('stale')
  s.tick=b.at;s.equity=b.equity;s.balance=b.balance
  if(!positive(s.peak))s.peak=b.equity
  s.peak=Math.max(s.peak,b.equity)
  if(s.day!==day(b.at)){
    s.day=day(b.at);s.trades=0;s.dayStart=b.equity;s.profitFloor=null;s.dayBlocked=false
  }
  s.dailyFloor=s.dayStart*(1-s.daily/100)
  s.peakFloor=s.peak*(1-s.trail/100)
  if(s.equity>=s.dayStart*1.01)s.profitFloor=s.dayStart*1.005
  if(s.equity<=s.peakFloor+1e-8)return 'Peak equity stop'
  if(s.equity<=s.dailyFloor+1e-8)return 'Daily equity stop'
  if(s.profitFloor && s.equity<=s.profitFloor+1e-8)return 'Profit protection'
  return null
}
export function newsBlock(n,now){
  if(!n?.available || !Number.isFinite(n.checkedAt) || n.checkedAt>now || now-n.checkedAt>600000 ||
     !(n.coverageStart<=now-1800000 && n.coverageEnd>=now+1800000) || !Array.isArray(n.events) || !n.events.length ||
     n.events.some(e=>!Number.isSafeInteger(e?.at)||e.at<1e12||!['high','medium','low','unknown'].includes(e.impact)||!/^[A-Z]{3}$/.test(e.currency)))
    return 'Waiting for a current economic calendar.'
  if(n.events.some(e=>e.currency==='USD'&&['high','unknown'].includes(e.impact)&&Math.abs(e.at-now)<=1800000))
    return 'USD news window. Entries resume after the 30-minute buffer.'
  return null
}
const steps=(n,step)=>Number((Math.floor(n/step+1e-9)*step).toFixed(8))
const nearest=(n,t)=>Number((Math.round(n/t)*t).toFixed(8))
export function size(s,m,b,setup){
  if(!limitsValid(s)||![s.equity,m.step,m.min,m.max,m.contract,m.tick,b.freeMargin,setup.entry].every(positive)||m.contract!==100)return null
  const sl=nearest(setup.sl,m.tick),tp=nearest(setup.tp,m.tick)
  const dist=Math.abs(setup.entry-sl)
  const budget=Math.min(s.equity*s.risk/100,s.equity-Math.max(s.dailyFloor,s.peakFloor,s.profitFloor||0))
  // Broker bid/ask already includes spread. Add an allowance for slippage and fees.
  const loss=(dist+.27)*m.contract
  const qty=steps(Math.min(m.max,budget/loss,Math.min(s.equity*5,b.freeMargin*4)/(setup.entry*m.contract)),m.step)
  if(!positive(qty)||qty<m.min||qty>m.max||!positive(dist)||qty*loss>budget+.000001)return null
  return {qty,sl,tp,budget}
}
function review(s,msg){s.mode='review';say(s,msg)}
function stop(s,reason,terminal=true){
  s.stop={reason,terminal,day:s.day,resume:s.mode==='armed'?'armed':'paused',clean:0}
  s.mode='stopping';say(s,reason+'. Blocking entries and verifying the account is flat.')
}
async function liquidate(ctx,b){
  const {state:s,save,api}=ctx
  if(!s.authorized||s.mode!=='stopping')throw Error('not_authorized')
  const z=s.stop
  if(flat(b)){
    if(z.clean===0){z.clean=b.at;s.note='First flat reading. Waiting for independent confirmation.';return}
    if(b.at-z.clean<4000)return
    s.position=null
    if(s.pending){review(s,'Account reads flat after a pending request. Verify order history in TradeLocker before resetting.');return}
    if(z.terminal){s.mode='locked';s.authorized=false}
    else{s.dayBlocked=z.day===s.day;s.mode=z.resume}
    say(s,z.reason+'. Flat confirmed. '+(z.terminal?'Locked until manual reset.':'No entries until the next UTC day.'))
    s.stop=null;return
  }
  z.clean=0
  if(z.last && Date.now()-z.last<15000)return
  z.last=Date.now()
  await save()
  // Keep protective children until the position itself has closed. A queued
  // close is never treated as proof of a flat account.
  for(const o of b.orders.filter(o=>!o.protective&&!o.positionId)){
    try{await api.cancel(o.id)}catch{s.note='Order cancellation unconfirmed. Check TradeLocker immediately.'}
  }
  for(const p of b.positions){
    if(b.orders.some(o=>!o.protective&&o.positionId===p.id))continue
    try{await api.close(p.id)}catch{s.note='Close unconfirmed. Check TradeLocker immediately.'}
  }
}
function protectedPosition(p,t){
  const sign=t.side==='buy'?1:-1
  return (!p.tag||p.tag===t.tag) && p.instrumentId===t.instrumentId && p.side===t.side && p.qty<=t.qty+1e-8 &&
    positive(p.sl)&&positive(p.tp)&&sign*(p.sl-t.sl)>=-1e-7&&sign*(p.tp-p.entry)>0&&
    Math.abs(p.tp-t.tp)<1e-7 && (Math.max(0,sign*(p.entry-p.sl))+.07)*100*p.qty<=t.budget+.01
}
async function manage(ctx,b){
  const {state:s,api,save}=ctx,t=s.position
  const p=b.positions.find(x=>x.id===t.id)
  if(!p){
    if(!flat(b))return review(s,'Unexpected broker exposure. Entries blocked. Check TradeLocker.')
    if(!t.flatAt){t.flatAt=b.at;s.note='Checking exit with TradeLocker.';return}
    if(b.at-t.flatAt<4000)return
    s.position=null;s.cooldown=Date.now()+300000
    say(s,'Exit confirmed. Account equity $'+s.equity.toFixed(2)+'. Five-minute cooldown.');return
  }
  t.flatAt=null
  if(!protectedPosition(p,t)||Date.now()-t.opened>=10800000){
    stop(s,!protectedPosition(p,t)?'Broker protection or size mismatch':'Three-hour time limit',!protectedPosition(p,t))
    if(s.stop.reason==='Three-hour time limit'){
      // A scheduled exit closes only the identified strategy position.
      s.mode=s.stop.resume;s.stop=null
      if(!b.orders.some(o=>!o.protective&&o.positionId===p.id)&&(!t.closeAt||Date.now()-t.closeAt>15000)){
        t.closeAt=Date.now();say(s,'Three-hour exit requested.');await save();await api.close(p.id)
      }
      return
    }
    return liquidate(ctx,b)
  }
  if(b.positions.length>1 || b.orders.some(o=>!o.protective)){
    review(s,'Other exposure detected. New entries blocked. Check the dedicated account.');return
  }
  const dir=t.side==='buy'?1:-1
  if(t.partialSent){
    if(p.qty<t.qty-1e-8){t.partialDone=true;t.partialSent=null;say(s,'Partial exit confirmed.')}
    else if(Date.now()-t.partialSent>30000)return review(s,'Partial fill uncertain. No repeat order. Check TradeLocker.')
    else return
  }
  t.qty=p.qty;t.sl=p.sl
  if(t.partialDone)return
  const m=await api.instrument()
  if(m.id!==p.instrumentId||!m.open){s.note='Broker market unavailable. Resting protection remains at TradeLocker.';return}
  const price=await api.quote(m)
  const be=nearest(p.entry,m.tick)
  if(dir*(p.sl-be)<-1e-7){
    if(dir*((dir>0?price.bid:price.ask)-p.entry)<t.distance)return
    if(t.beSent && Date.now()-t.beSent<20000)return
    t.beSent=Date.now();say(s,'One risk unit reached. Moving the stop to entry.');await save()
    await api.protect(p.id,be,p.tp)
    return
  }
  if(!t.beSent)return
  const qty=steps(p.qty/2,m.step)
  if(qty<m.min || p.qty-qty<m.min-1e-8){
    t.partialDone=true;say(s,'Stop at entry. Position too small to split.');return
  }
  if(dir*((dir>0?price.bid:price.ask)-p.entry)<t.distance)return
  t.partialSent=Date.now();say(s,'Stop verified at entry. Partial exit requested.');await save()
  await api.close(p.id,qty)
}
async function reconcile(ctx,b){
  const {state:s,api}=ctx,t=s.pending
  let pid=t.positionId
  if(!pid && t.orderId)pid=await api.lookup(t.orderId).catch(()=>null)
  const p=b.positions.find(x=>pid?x.id===pid:x.tag===t.tag)
  if(!p){
    if(b.positions.length){stop(s,'Unable to verify the submitted position');return liquidate(ctx,b)}
    if(Date.now()-t.opened>30000)review(s,'Order outcome unknown. Check TradeLocker before resetting. No retry.')
    else s.note='Waiting for TradeLocker to confirm the order. No retry.'
    return
  }
  s.position={...t,id:p.id,entry:p.entry,distance:Math.abs(p.entry-t.sl)}
  s.pending=null
  say(s,'TradeLocker fill found. Checking stop and target.')
  if(!protectedPosition(p,t)){stop(s,'Entry protection or risk unverified');return liquidate(ctx,b)}
  s.position.qty=p.qty
  say(s,'Protected '+t.side+' · '+p.qty+' lots at '+p.entry+'.')
}
export async function cycle(ctx){
  const {state:s,save,api}=ctx
  if(!s.authorized){
    if(['watch','paused'].includes(s.mode)){const b=await api.snapshot();observe(s,b);s.note=ctx.blocked||(s.mode==='watch'?'Monitoring only. No orders authorized.':'Paused. No orders authorized.')}
    return
  }
  if(ctx.command==='flatten'){
    stop(s,'Emergency shutdown')
    await save({clear:true})
  }else if(ctx.command==='pause'){
    if(s.mode==='armed')s.mode='paused'
    if(s.stop)s.stop.resume='paused'
    say(s,'Entries paused. Existing risk remains managed.');await save({clear:true})
  }
  if(s.mode==='paused'&&!s.pending&&!s.position){s.authorized=false;return}
  const b=await api.snapshot(),hit=observe(s,b)
  if(s.mode==='review'&&s.stop&&s.pending&&!flat(b)){s.mode='stopping';s.stop.clean=0}
  if(s.mode==='stopping'){
    if(hit==='Peak equity stop')s.stop.terminal=true
    return liquidate(ctx,b)
  }
  if(hit&&(!s.dayBlocked||!flat(b)||hit==='Peak equity stop')){
    stop(s,hit,hit==='Peak equity stop'||s.mode==='review')
    return liquidate(ctx,b)
  }
  if(ctx.blocked&&s.mode==='armed'){s.mode='paused';say(s,ctx.blocked)}
  if(s.pending)return reconcile(ctx,b)
  if(s.position)return manage(ctx,b)
  if(s.mode!=='armed'||s.dayBlocked)return
  if(!flat(b))return review(s,'Unexpected position or order. Verify the dedicated account before resetting.')
  if(!positive(b.freeMargin)){s.note='Waiting for verified free margin.';return}
  if(s.trades>=4){s.note='Four entries used. Waiting for the next UTC day.';return}
  const now=Date.now(),utc=new Date(now)
  if(utc.getUTCDay()%6===0||utc.getUTCHours()<6||utc.getUTCHours()>=17){
    s.note='Outside the weekday 06:00–17:00 UTC entry session.';return
  }
  if(s.cooldown>now||s.checkedSlot===Math.floor(now/300000))return
  const feed=await ctx.market()
  const block=newsBlock(feed.news,Date.now())
  if(block){s.note=block;return}
  if(!positive(feed.reference?.price)||!fresh(feed.at,90000)||!fresh(feed.reference?.at,15000)){s.note='Waiting for a fresh independent gold quote.';return}
  const m=await api.instrument()
  if(!m.open){s.note='Gold is closed at the broker.';return}
  const q=await api.quote(m)
  if(!fresh(q.at,3000)||!positive(q.bid)||!positive(q.ask)||Math.abs((q.bid+q.ask)/2-feed.reference.price)>1.5 || !(q.ask>q.bid) || q.ask-q.bid>.6){
    s.note='Spread too wide or reference price disagrees.';return
  }
  const setup=evaluate({bars:feed.bars,now:Date.now(),ask:q.ask,bid:q.bid})
  if(!setup.ok){s.note=setup.reason;s.checkedSlot=Math.floor(Date.now()/300000);return}
  if(s.lastKey===setup.key)return
  const plan=size(s,m,b,setup)
  if(!plan){s.note='Minimum lot, free margin or risk limit prevents entry.';return}
  const deadline=Math.min(q.at+3000,setup.expiresAt,b.at+10000,feed.reference.at+15000)
  if(!await ctx.allowed()||Date.now()+400>=deadline)return
  // Reserve before crossing the network. A timeout, crash or stale session leaves
  // the reservation in place. Only reconciliation or explicit review clears it.
  const tag='omg-'+randomUUID().replaceAll('-','').slice(0,24)
  const t=s.pending={...plan,tag,instrumentId:m.id,side:setup.side,opened:Date.now(),key:setup.key}
  s.lastKey=setup.key;s.trades++
  say(s,'Reserved '+t.side+' '+plan.qty+' lots. Checking broker confirmation.')
  await save({entry:true})
  try{
    Object.assign(t,await api.enter({instrument:m,side:t.side,qty:plan.qty,sl:plan.sl,tp:plan.tp,tag,deadline}))
    await save()
  }catch{say(s,'Order request uncertain. Reconciling without a retry.')}
  const next=await api.snapshot(),stopHit=observe(s,next)
  if(stopHit){stop(s,stopHit,stopHit==='Peak equity stop');return liquidate(ctx,next)}
  return reconcile(ctx,next)
}
