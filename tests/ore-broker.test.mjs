import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindBroker } from '../src/lib/ore/broker.js'

const scope = {connectionId:'owner-connection', environment:'demo', accountId:'73', accNum:'2'}
const tagged = 'ore:42'
const sid = '9876543210987654321'
const ok = data => ({ok:true,data})
const columns = names => ({columns:names.split(' ').map(id=>({id}))})
const config = {
  accountDetailsConfig:columns('balance projectedBalance availableFunds positionsCount'),
  positionsConfig:columns('id tradableInstrumentId side qty avgPrice stopLossId takeProfitId strategyId'),
  ordersConfig:columns('id positionId tradableInstrumentId qty side type status stopPrice price strategyId'),
  ordersHistoryConfig:columns('id positionId status filledQty'),
}
function fake() {
  const writes = [], positions=[], orders=[]
  const account = {accountId:'73',accNum:'2',currency:'USD'}
  const token = async key => key===scope.connectionId ? {ok:true,token:'fake',env:'demo'} : {ok:false}
  const instrument = {brokerSymbol:'XAUUSD',tradableInstrumentId:'22',routeId:'5',infoRouteId:'4',
    raw:{routes:[{type:'TRADE',id:5},{type:'INFO',id:4}]}}
  const details={name:'XAUUSD',quotingCurrency:'USD',type:'FOREX',symbolStatus:'FULLY_OPEN',
    tickSize:[{tickSize:0.01}],lotSize:100,lotStep:.01,minLot:.01,maxLot:50}
  const api = {
    listAccounts:async()=>ok([account]),getConfig:async()=>ok({s:'ok',d:config}),
    getAccountState:async()=>ok({d:{accountDetailsData:['10000', '9925','9300',positions.length]}}),
    listPositions:async()=>ok(positions),listOrders:async()=>ok(orders),
    listOrdersHistory:async()=>ok([['90',sid,'Filled','.04'],['91','0','Rejected','0']]),
    listInstruments:async()=>ok([instrument]),getInstrumentDetails:async()=>ok({d:details}),
    getQuote:async()=>ok({bid:3500,ask:3500.2}),
    createOrder:async(...args)=>{writes.push(args);return ok({orderId:'90'})},
    modifyPosition:async(...args)=>{writes.push(args);return ok(true)},
    closePosition:async(...args)=>{writes.push(args);return ok(true)},
    cancelOrder:async(...args)=>{writes.push(args);return ok(true)}
  }
  const fill=()=>{
    positions.push([sid,'22','buy','.04','3500.2','10','11',tagged])
    orders.push(['10',sid,'22','.04','sell','stop','Working','3497','0',tagged],
      ['11',sid,'22','.04','sell','limit','Working','0','3506',tagged])
  }
  const bind=()=>bindBroker(scope,api,token)
  return {api,writes,positions,orders,token,details,instrument,account,bind,fill}
}
const request = instrument => ({instrument,side:'buy',qty:.04,sl:3497,tp:3506,tag:tagged,deadline:Date.now()+2500})
test('exact USD account, environment and accNum only',async()=>{
  for(const patch of [{currency:'EUR'},{accNum:'3'},{accountId:'74'}]){
    const f=fake();Object.assign(f.account,patch)
    await assert.rejects(f.bind(), /broker_account_mismatch/)
  }
  const f=fake()
  await assert.rejects(bindBroker({...scope,environment:'live'},f.api,f.token),/broker_connection_unavailable/)
  f.api.listAccounts=async()=>ok([f.account,f.account])
  await assert.rejects(f.bind(), /broker_account_mismatch/)
})
test('config decodes positional data and verifies stop and target as active opposite orders',async()=>{
  const f=fake();f.fill()
  const b=await f.bind(), s=await b.snapshot()
  assert.equal(s.equity,9925);assert.equal(s.balance,10000);assert.equal(s.freeMargin,9300)
  assert.deepEqual(s.positions[0],{id:sid,instrumentId:'22',side:'buy',entry:3500.2,qty:.04,sl:3497,tp:3506,tag:tagged})
  assert.ok(s.orders.every(o=>o.protective))
  f.orders[0][3]='.01';f.orders[1][4]='buy'
  const invalid=await b.snapshot()
  assert.equal(invalid.positions[0].sl,null);assert.equal(invalid.positions[0].tp,null)
  await assert.rejects(b.cancel('10'))
  assert.equal(f.writes.length,0)
})
test('malformed exposure and duplicate position IDs are never interpreted as a flat account',async()=>{
  const f=fake(),b=await f.bind()
  f.fill(); f.positions.push(f.positions[0])
  await assert.rejects(b.snapshot());f.positions.pop();f.positions[0].pop()
  await assert.rejects(b.snapshot(),/broker_columns_invalid/)
  f.api.listPositions=async()=>({ok:false,error:'private error'})
  await assert.rejects(b.snapshot(),{message:'broker_read_failed'})
})
test('broker lotStep is not contract size; reject unsupported or ambiguous instruments and routes',async()=>{
  const f=fake(),b=await f.bind(), i=await b.instrument()
  assert.equal(i.contract,100);assert.equal(i.step,.01);assert.equal(i.precision,2)
  f.details.lotSize=10;await assert.rejects(b.instrument(),/unsupported_gold_contract/)
  f.details.lotSize=100;f.instrument.infoRouteId='5';await assert.rejects(b.instrument(),/broker_route_invalid/)
  f.api.listInstruments=async()=>ok([f.instrument,f.instrument]);await assert.rejects(b.instrument(),/ambiguous_gold/)
})
test('crossed and stale quotes rejected and no old quote reused',async()=>{
  const f=fake(),b=await f.bind(),i=await b.instrument()
  await b.snapshot(); await b.quote(i)
  f.api.getQuote=async()=>ok({bid:3500.5,ask:3500.1});await assert.rejects(b.quote(i))
  f.api.getQuote=async()=>ok({bid:3500,ask:3500.1,raw:{d:{timestamp:Date.now()-5000}}});await assert.rejects(b.quote(i))
  await assert.rejects(b.enter(request(i)));assert.equal(f.writes.length,0)
})
test('send only once, attach both protections, enforce lot/price grids and reconcile by order ID',async()=>{
  const f=fake(),b=await f.bind(),i=await b.instrument()
  await b.snapshot();await b.quote(i)
  for (const patch of [{qty:0},{qty:.023},{deadline:Date.now()-1},{tp:3500},{sl:3498.001},{tag:''},{instrument:{...i}}])
    await assert.rejects(b.enter({...request(i),...patch}))
  const input=request(i)
  assert.deepEqual(await b.enter(input),{orderId:'90',positionId:null})
  await assert.rejects(b.enter(input));assert.equal(f.writes.length,1)
  const [env,token,o]=f.writes[0]
  assert.equal(env,'demo');assert.equal(token,'fake')
  assert.deepEqual(o,{accountId:'73',accNum:'2',tradableInstrumentId:'22',routeId:'5',type:'market',
    validity:'IOC',side:'buy',qty:.04,stopLoss:3497,takeProfit:3506,strategyId:tagged,exactlyOnce:true,notAfterMs:input.deadline})
  assert.equal(await b.lookup('90'),sid);assert.equal(await b.lookup('91'),null);assert.equal(await b.lookup('99'),null)
})
test('unconfirmed dispatch cannot be retried on the same adapter',async()=>{
  const f=fake(), b=await f.bind(),i=await b.instrument();await b.snapshot();await b.quote(i)
  let calls=0
  f.api.createOrder=async()=>{calls++;throw Error('secret')}
  await assert.rejects(b.enter(request(i)),{message:'broker_entry_unconfirmed'})
  await assert.rejects(b.enter(request(i)));assert.equal(calls,1)
})
test('partial closure never rounds to zero or closes full, stop cannot loosen',async()=>{
  const f=fake(), b=await f.bind();f.fill()
  const i=await b.instrument();await b.snapshot();await b.quote(i)
  await assert.rejects(b.enter(request(i)))
  for(const n of [null,0,-1,.001,.04,.05])await assert.rejects(b.close(sid,n))
  await assert.rejects(b.protect(sid,3496,3506));await assert.rejects(b.close('999'))
  assert.equal(f.writes.length,0)
  await b.protect(sid,3500.2,3506);await b.close(sid,.01);await b.close(sid)
  assert.deepEqual(f.writes[0][4],{stopLoss:3500.2,takeProfit:3506})
  assert.equal(f.writes[1][4],.01);assert.equal(f.writes[2][4],undefined)
  assert.ok(f.writes.every(x=>x.at(-1).noResend))
})
test('cancel only an unlinked pending order, never SL, TP or queued closes',async()=>{
  const f=fake(),b=await f.bind()
  f.fill();f.orders.push(['12','0','22','.01','buy','limit','Working','0','3400',tagged],
    ['13',sid,'22','.01','sell','market','Working','0','0',tagged])
  await b.snapshot()
  for(const key of ['10','11','13','14'])await assert.rejects(b.cancel(key))
  await b.cancel('12');assert.equal(f.writes.length,1);assert.equal(f.writes[0].at(-1),'12')
})
test('accept a single tick value only, reject inconsistent or variable grids',async()=>{
  const f=fake(),b=await f.bind()
  f.details.tickSize=[{value:0.01,leftRangeLimit:0}]
  assert.equal((await b.instrument()).tick,.01)
  f.details.tickSize=[{value:.01,tickSize:.1}]
  await assert.rejects(b.instrument(),/unsupported_gold_tick/)
  f.details.tickSize=[{value:.01},{value:.1}]
  await assert.rejects(b.instrument(),/unsupported_gold_tick/)
})
