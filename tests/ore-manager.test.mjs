import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cycle, initial, limitsValid, newsBlock, observe, size} from '../src/lib/ore/manager.mjs'

const slot=Date.parse('2026-12-17T13:00:00Z')
const instrument={id:'22',tick:.01,min:.01,max:25,step:.01,contract:100,open:true,leverage:100}
function signalBars(){
  const bars=Array.from({length:55},(_,i)=>({t:slot+(i-56)*300000,o:3000,h:3001,l:2999,c:3000}))
  bars[43].c=3000.5
  bars[48].l=2998
  Object.assign(bars[52],{o:3000,h:3002,l:2999.5,c:3001.8})
  Object.assign(bars[53],{o:3001.8,h:3002,l:3001.2,c:3001.4})
  Object.assign(bars[54],{o:3001,h:3001.8,l:3000.6,c:3001.6})
  return bars
}
function fake(t){
  let now=slot
  t.mock.method(Date,'now',()=>now)
  const state=Object.assign(initial(),{mode:'armed',authorized:true})
  const exposure={balance:10000,equity:10000,freeMargin:10000,positions:[],orders:[]}
  const quote={bid:3001.5,ask:3001.7}
  const news={available:true,checkedAt:now,coverageStart:now-86400000,coverageEnd:now+86400000,
    events:[{currency:'USD',impact:'high',at:now+7200000}]}
  const feed={bars:signalBars(),at:now,news,reference:{at:now,price:3001.6}}
  const writes=[],saves=[]
  const record=(method,...params)=>{writes.push({method,params})}
  const api={
    snapshot:async()=>structuredClone({...exposure,at:now}),
    instrument:async()=>instrument, quote:async()=>({...quote,at:now}),
    enter:async order=>{record('enter',order);return {orderId:'80',positionId:null}},
    lookup:async()=>null,
    cancel:async id=>record('cancel',id),close:async(...p)=>record('close',...p),
    protect:async(...p)=>record('protect',...p),
  }
  const ctx={state,api,allowed:async()=>true,market:async()=>feed,
    save:async flags=>{saves.push({flags,state:structuredClone(ctx.state)});if(flags?.clear)ctx.command=null}}
  const advance=ms=>{now+=ms}
  async function tick(ms=0){advance(ms);await cycle(ctx)}
  function filled(pending=ctx.state.pending){
    const p={id:'81',instrumentId:'22',side:'buy',entry:3001.7,sl:pending.sl,tp:pending.tp,qty:pending.qty,tag:pending.tag}
    exposure.positions=[p]
    exposure.orders=['82','83'].map(id=>({id,positionId:p.id,protective:true,tag:p.tag}))
    return p
  }
  function holding(){
    const plan={side:'buy',opened:now,sl:2998.7,tp:3007.7,qty:.06,budget:25,tag:'omg-123',instrumentId:'22'}
    const p=filled(plan)
    state.position={...plan,id:p.id,entry:p.entry,distance:3}
    return p
  }
  function clear(){exposure.positions=[];exposure.orders=[]}
  return {ctx,state,api,exposure,feed,quote,news,writes,saves,record,tick,advance,filled,holding,clear}
}

test('monitoring and inactive modes cannot dispatch, even on a valid setup',async t=>{
  const f=fake(t)
  Object.assign(f.state,initial())
  await f.tick();assert.equal(f.state.equity,10000)
  f.state.mode='armed';await f.tick()
  assert.deepEqual(f.writes,[])
})
test('entry is reserved before dispatch and resolved by history after a restart',async t=>{
  const f=fake(t)
  f.api.enter=async order=>{
    const row=f.saves.at(-1)
    assert.equal(row.flags.entry,true)
    assert.equal(row.state.pending.tag,order.tag)
    assert.equal(row.state.trades,1)
    assert.ok(order.deadline>slot&&order.deadline<=slot+3000)
    f.record('enter',order)
    return {orderId:'80',positionId:null}
  }
  await f.tick()
  assert.equal(f.writes.length,1)
  assert.equal(f.state.pending.orderId,'80')
  f.ctx.state=structuredClone(f.saves.at(-1).state)
  f.api.lookup=async order=>{assert.equal(order,'80');return '81'}
  const p=f.filled()
  await f.tick(5000)
  assert.equal(f.ctx.state.position.id,p.id)
  assert.equal(f.ctx.state.pending,null)
  assert.equal(f.writes.length,1)
})
test('pre-dispatch persistence failure or last-minute permission change prevents entry',async t=>{
  const f=fake(t)
  f.ctx.allowed=async()=>false
  await f.tick();assert.equal(f.state.pending,null)
  f.ctx.allowed=async()=>true
  f.ctx.save=async()=>{throw Error('unavailable')}
  await assert.rejects(f.tick(),/unavailable/)
  assert.deepEqual(f.writes,[])
})
test('timeout with no receipt retains pending intent, no retry, late tagged fill reconciles',async t=>{
  const f=fake(t)
  f.api.enter=async order=>{f.record('enter',order);throw Error('timeout')}
  await f.tick();assert.ok(f.state.pending)
  f.ctx.state=structuredClone(f.saves[0].state)
  await f.tick(5000);await f.tick(26000)
  assert.equal(f.ctx.state.mode,'review')
  assert.ok(f.ctx.state.pending)
  f.filled()
  await f.tick(5000)
  assert.equal(f.ctx.state.pending,null)
  assert.equal(f.ctx.state.position.id,'81')
  assert.equal(f.writes.length,1)
})
test('cap of four entries, open orders, stale feed, wide spread and event buffer each block',async t=>{
  const f=fake(t)
  observe(f.state,await f.api.snapshot())
  f.state.trades=4
  await f.tick();assert.match(f.state.note,/four/i)
  f.state.trades=0;f.feed.at=slot-90001
  await f.tick();f.feed.at=slot
  f.feed.reference.at=slot-16000
  await f.tick();f.feed.reference.at=slot
  f.quote.ask=3002.5;await f.tick();f.quote.ask=3001.7
  f.news.events[0].at=slot+1800000;await f.tick()
  f.news.events[0].at=slot+7200000
  f.exposure.orders.push({id:'100',protective:false})
  await f.tick()
  assert.equal(f.state.mode,'review');assert.deepEqual(f.writes,[])
})
test('unavailable, uncovered, expired and unknown-impact calendars block entries',()=>{
  const n={available:true,checkedAt:slot,coverageStart:slot-3600000,coverageEnd:slot+3600000,
    events:[{at:slot+1900000,currency:'USD',impact:'high'}]}
  assert.equal(newsBlock(n,slot),null)
  for(const patch of [{available:false},{coverageStart:slot},{checkedAt:slot-600001},
    {checkedAt:slot+1},{events:[]},{events:[{currency:'USD',impact:'unknown',at:slot}]}]){
    assert.ok(newsBlock({...n,...patch},slot))
  }
})
test('daily limit based on open equity, two flat reads and next-day reset preserve peak',async t=>{
  const f=fake(t)
  observe(f.state,await f.api.snapshot())
  f.holding();f.exposure.equity=9925
  await f.tick()
  assert.equal(f.state.mode,'stopping')
  assert.deepEqual(f.writes,[{method:'close',params:['81']}])
  f.clear();f.exposure.balance=9925
  await f.tick(5000);assert.equal(f.state.mode,'stopping')
  await f.tick(2000);assert.equal(f.state.mode,'stopping')
  await f.tick(3000);assert.equal(f.state.dayBlocked,true);assert.equal(f.state.mode,'armed')
  f.exposure.equity=9990;await f.tick(5000);assert.equal(f.writes.length,1)
  await f.tick(12*3600000)
  assert.equal(f.state.dayStart,9990);assert.equal(f.state.dayBlocked,false)
  assert.equal(f.state.peak,10000);assert.equal(f.state.trades,0)
})
test('a peak breach overrides daily and profit locks and stays locked across midnight',async t=>{
  const f=fake(t)
  observe(f.state,await f.api.snapshot())
  f.exposure.equity=10100;observe(f.state,await f.api.snapshot())
  f.exposure.equity=9797
  await f.tick();await f.tick(5000)
  assert.equal(f.state.mode,'locked');assert.equal(f.state.authorized,false)
  await f.tick(86400000)
  assert.equal(f.state.mode,'locked');assert.deepEqual(f.writes,[])
})
test('profit protection ratchets after 1% and protects half the gain for the UTC day',async t=>{
  const f=fake(t)
  observe(f.state,await f.api.snapshot())
  f.holding();f.exposure.equity=10100;await f.tick()
  assert.ok(Math.abs(f.state.profitFloor-10050)<1e-7)
  f.exposure.equity=10050;await f.tick()
  assert.equal(f.state.stop.terminal,false);assert.match(f.state.stop.reason,/profit/i)
  assert.equal(f.writes[0].method,'close')
})
test('manual flatten blocks first, keeps SL/TP, cancels pending entries, rechecks late fills',async t=>{
  const f=fake(t)
  f.holding()
  f.exposure.orders.push({id:'84',positionId:null,protective:false})
  f.ctx.command='flatten'
  await f.tick()
  assert.equal(f.saves[0].state.mode,'stopping');assert.equal(f.saves[0].flags.clear,true)
  assert.deepEqual(f.writes,[{method:'cancel',params:['84']},{method:'close',params:['81']}])
  await f.tick(2000);assert.equal(f.writes.length,2)
  f.clear();await f.tick(5000);assert.equal(f.state.mode,'stopping')
  f.exposure.positions.push({id:'85'})
  await f.tick(9000);assert.deepEqual(f.writes.at(-1),{method:'close',params:['85']})
  f.clear();await f.tick(5000);await f.tick(5000)
  assert.equal(f.state.mode,'locked');assert.equal(f.state.authorized,false)
})
test('manual shutdown while an order is pending cannot discard the unresolved request',async t=>{
  const f=fake(t)
  await f.tick()
  f.ctx.command='flatten';await f.tick(1000);await f.tick(5000)
  assert.ok(f.state.pending);assert.ok(['review','stopping'].includes(f.state.mode))
  assert.equal(f.writes.length,1)
})
test('pause prevents new entries but manages existing protections and confirms an exit',async t=>{
  const f=fake(t)
  f.holding();f.quote.bid=3005;f.quote.ask=3005.2;f.ctx.command='pause'
  await f.tick();assert.equal(f.state.mode,'paused')
  assert.deepEqual(f.writes,[{method:'protect',params:['81',3001.7,3007.7]}])
  f.clear();await f.tick(1000);await f.tick(5200)
  assert.equal(f.state.position,null);await f.tick(5000)
  assert.equal(f.state.authorized,false)
  assert.equal(f.writes.length,1)
})
test('break-even must be confirmed by the broker before a partial close is requested',async t=>{
  const f=fake(t),p=f.holding()
  f.quote.bid=3005;f.quote.ask=3005.2
  await f.tick();await f.tick(4000)
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].method,'protect')
  p.sl=p.entry;await f.tick(5000)
  assert.deepEqual(f.writes.at(-1),{method:'close',params:['81',.03]})
  assert.ok(f.saves.at(-1).state.position.partialSent)
  p.qty=.03;await f.tick(4000);await f.tick(4000)
  assert.equal(f.state.position.partialDone,true);assert.equal(f.writes.length,2)
})
test('ambiguous partial outcome is persisted and never resent on restart',async t=>{
  const f=fake(t),p=f.holding()
  f.quote.bid=3005;f.quote.ask=3005.2
  await f.tick();p.sl=p.entry
  f.api.close=async(...args)=>{f.record('close',...args);throw Error('timeout')}
  await assert.rejects(f.tick(5000),/timeout/)
  f.ctx.state=structuredClone(f.saves.at(-1).state)
  await f.tick(31000);await f.tick(5000)
  assert.equal(f.ctx.state.mode,'review')
  assert.equal(f.writes.filter(x=>x.method==='close').length,1)
})
test('a rejected stop amendment cannot trigger a partial; loss of the native SL triggers emergency closure',async t=>{
  const f=fake(t),p=f.holding()
  f.quote.bid=3005;f.quote.ask=3005.2
  f.api.protect=async()=>{throw Error('rejected')}
  await assert.rejects(f.tick(),/rejected/);await f.tick(4000)
  assert.equal(f.writes.length,0)
  p.sl=null;await f.tick(5000)
  assert.equal(f.state.mode,'stopping');assert.equal(f.state.stop.terminal,true)
  assert.deepEqual(f.writes,[{method:'close',params:['81']}])
})
test('an unprotected fill triggers liquidation on the first reconciliation pass',async t=>{
  const f=fake(t)
  f.api.enter=async()=>{f.filled().tp=null;return {positionId:'81'}}
  await f.tick()
  assert.equal(f.state.mode,'stopping');assert.equal(f.state.stop.terminal,true)
  assert.deepEqual(f.writes,[{method:'close',params:['81']}])
})
test('three-hour time exit closes only the owned position, no entry signal required',async t=>{
  const f=fake(t)
  f.holding();f.exposure.positions.push({id:'99'})
  await f.tick(10800000)
  assert.deepEqual(f.writes,[{method:'close',params:['81']}])
})
test('reject invalid limits or stale readings, cap lot risk at remaining funds',async t=>{
  const f=fake(t)
  const b=await f.api.snapshot(),s=f.state
  assert.throws(()=>observe(s,{...b,at:b.at-10001}))
  assert.throws(()=>observe(s,{...b,equity:NaN}))
  assert.equal(limitsValid(s),true)
  assert.equal(limitsValid({...s,risk:1}),false)
  observe(s,b)
  const setup={entry:3001.7,sl:2998.7,tp:3007.7}
  const plan=size(s,instrument,b,setup)
  assert.ok(plan.qty>0&&plan.qty*327<=25)
  assert.equal(size(s,instrument,{...b,freeMargin:0},setup),null)
  assert.equal(size({...s,dailyFloor:9999},instrument,b,setup),null)
})
test('independent quote must have a finite positive price, even when its timestamp is valid',async t=>{
  const f=fake(t)
  for(const price of [NaN,undefined,null,-1,Infinity]){
    f.feed.reference.price=price
    await f.tick()
    assert.deepEqual(f.writes,[])
  }
})
test('malformed calendar events fail closed',async t=>{
  const f=fake(t)
  for(const event of [null,{}, {at:NaN,currency:'USD',impact:'high'}, {at:slot,currency:'',impact:'high'},
     {at:slot,currency:'USD',impact:''}, {at:slot,currency:'USD',impact:'Medium'}]){
    assert.ok(newsBlock({...f.news,events:[event]},slot))
  }
})
test('matching position ID cannot override a conflicting strategy tag',async t=>{
  const f=fake(t)
  f.api.enter=async()=>{f.filled().tag='other';return {positionId:'81'}}
  await f.tick()
  assert.equal(f.state.mode,'stopping');assert.equal(f.state.stop.terminal,true)
  assert.deepEqual(f.writes,[{method:'close',params:['81']}])
})
test('an existing queued close is neither canceled nor repeated during a time exit or emergency',async t=>{
  const f=fake(t)
  f.holding()
  f.exposure.orders.push({id:'86',positionId:'81',protective:false})
  await f.tick(10800000);await f.tick(16000)
  assert.deepEqual(f.writes,[])
  f.ctx.command='flatten';await f.tick();await f.tick(16000)
  assert.deepEqual(f.writes,[])
  assert.equal(f.state.mode,'stopping')
})
test('confirming a prior daily stop after midnight does not lock the next UTC day',async t=>{
  const f=fake(t)
  f.advance(11*3600000-3000)
  observe(f.state,await f.api.snapshot())
  f.exposure.equity=9925
  await f.tick()
  assert.equal(f.state.mode,'stopping')
  await f.tick(5000)
  assert.equal(f.state.dayBlocked,false)
  assert.equal(f.state.dayStart,9925)
})
test('late fill after emergency flat checks is immediately closed, never treated as a normal trade',async t=>{
  const f=fake(t)
  await f.tick()
  assert.ok(f.state.pending)
  f.ctx.command='flatten'
  await f.tick(1000);await f.tick(5000)
  assert.ok(f.state.pending)
  const late=f.filled()
  await f.tick(5000)
  assert.equal(f.state.mode,'stopping')
  assert.equal(f.state.stop.terminal,true)
  assert.deepEqual(f.writes.at(-1),{method:'close',params:[late.id]})
  assert.equal(f.writes.filter(w=>w.method==='enter').length,1)
})
