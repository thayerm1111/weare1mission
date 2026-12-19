import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import * as rules from '../src/lib/ore/manager.mjs'

// Run the actual route/state code offline with a data store and a broker double.
// All snapshots and command writes are cloned, just as over a network.
const load=(path,imports,keys)=>{
  const src=fs.readFileSync(new URL('../src/'+path,import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/^export /gm,'')
  return Function(...Object.keys(imports),src+'\nreturn {'+keys+'}')( ...Object.values(imports))
}
const owner='owner',login='connection',id='123456'
const addr={connectionId:login,accountId:id}
const dbRows=()=>({
  gold_algo_worker:[{id:1,at_ms:Date.now()}],gold_algo_accounts:[],
  profiles:[{id:owner,status:'active',role:'admin'}],
  flow_broker_connections:[{id:login,user_id:owner,environment:'live',broker:'tradelocker',status:'connected'}],
  flow_broker_accounts:[{user_id:owner,connection_id:login,account_id:id,acc_num:'2',currency:'USD',environment:'live',autotrade_enabled:false}]
})
function fixture(){
  const rows=dbRows()
  const db={from(name){
    let patch,insert
    const filters=[]
    const query={
      select(){return this},update(p){patch=structuredClone(p);return this},insert(p){insert=p;return this},
      eq(k,v){filters.push(x=>k==='state->>authorized'?String(x.state.authorized)===v:x[k]===v);return this},
      is(k,v){return this.eq(k,v)},lte(k,v){filters.push(x=>x[k]<=v);return this},
      async maybeSingle(){return this.single()},async single(){const r=await query;return {data:r.data[0]??null,error:null}},
      then(cb){if(insert)rows[name].push({command:null,busy_until:0,...structuredClone(insert)})
        const found=rows[name].filter(x=>filters.every(f=>f(x)))
        if(patch)found.forEach(row=>Object.assign(row,patch))
        return Promise.resolve({data:structuredClone(found),error:null}).then(cb)}
    }
    return query
  }}
  const storage=load('lib/ore/store.js',{OWNER_ID:owner,randomUUID},
    'Problem,need,active,choices,command,heartbeat,lease,resolve,scope,selectAccount')
  const snapshot={positions:[],orders:[],equity:10000,balance:10000,freeMargin:10000}
  const writes=[],api={snapshot:async()=>({...snapshot,at:Date.now()}),instrument:async()=>({contract:100}),
    enter:async()=>writes.push('trade'),close:async()=>writes.push('close')}
  const route=load('app/api/ore/route.js',{owner:async()=>({admin:db}),json:(data,status=200)=>({data,status}),
    broker:async()=>api,goldBody:async x=>x,poll:async()=>{},...storage,...rules},'GET,POST')
  return {db,rows,snapshot,api,writes,...storage,get:async()=>(await route.GET({})).data,
    post:async(action,more={})=>route.POST({...addr,action,...more})}
}
const arm={risk:.25,daily:.75,trail:3,confirm:'LIVE 3456'}
test('production gate is strict on origin, environment, authenticated ID and role',async()=>{
  const fake={env:{VERCEL_ENV:'production'}},login={user:{id:owner},isAdmin:true}
  const guard=load('lib/ore/access.js',{OWNER_ID:owner,requireGoldMember:async()=>login,process:fake,goldJson:(_,status)=>status},'owner')
  const req={method:'POST',headers:new Headers({'content-type':'application/json'})}
  assert.equal((await guard.owner(req)).error,403)
  req.headers.set('origin','https://example.test')
  assert.equal(await guard.owner(req),login)
  login.user.id='someone-else';assert.equal((await guard.owner(req)).error,403)
  login.user.id=owner;login.isAdmin=false;assert.equal((await guard.owner(req)).error,403)
  login.isAdmin=true;fake.env.VERCEL_ENV='preview';assert.equal((await guard.owner(req)).error,403)
})
test('link and display are read-only even when a real money account was selected',async()=>{
  const f=fixture()
  assert.equal((await f.post('connect',{connectionId:'foreign'})).status,409)
  assert.equal((await f.post('connect')).status,200)
  const g=await f.get()
  assert.equal(g.state.mode,'watch');assert.equal(g.state.authorized,false)
  assert.equal(g.selected,'connection|123456');assert.equal(g.state.equity,10000)
  assert.equal((await f.post('flatten',{confirm:'FLATTEN'})).status,409)
  assert.equal((await f.post('arm',{...arm,confirm:'DEMO 3456'})).status,409)
  assert.equal((await f.post('arm',{...arm,risk:10})).status,409)
  assert.deepEqual(f.writes,[])
})
test('arm refuses conflicts, stale cron and pending orders even after a correct phrase',async()=>{
  const f=fixture();await f.post('connect')
  f.rows.flow_broker_accounts[0].genx_follower=true
  assert.equal((await f.post('arm',arm)).status,409)
  f.rows.flow_broker_accounts[0].genx_follower=false
  f.rows.gold_algo_worker[0].at_ms=0
  assert.equal((await f.post('arm',arm)).status,409)
  f.rows.gold_algo_worker[0].at_ms=Date.now()
  f.snapshot.orders.push({id:'10'})
  assert.equal((await f.post('arm',arm)).status,409)
  assert.equal((await f.get()).state.authorized,false)
  f.snapshot.orders=[]
  assert.equal((await f.post('arm',arm)).status,200)
  assert.equal((await f.get()).state.authorized,true)
  assert.equal((await f.post('disconnect')).status,409)
  assert.equal((await f.post('reset',{confirm:'RESET'})).status,409)
  assert.equal((await f.post('flatten',{confirm:'no'})).status,409)
  assert.deepEqual(f.writes,[])
})
test('a late worker cannot clobber a newer lease or an emergency command',async()=>{
  const f=fixture();await f.post('connect');await f.post('arm',arm)
  const a=await f.active(f.db)
  const worker=await f.lease(f.db,a)
  assert.equal(await f.lease(f.db,a),null)
  f.rows.gold_algo_accounts[0].busy_until=0
  const newer=await f.lease(f.db,await f.active(f.db))
  await assert.rejects(worker.save())
  assert.equal((await f.post('flatten',{confirm:'FLATTEN'})).status,200)
  await assert.rejects(newer.save({entry:true}))
  await newer.save({release:true})
  assert.equal((await f.get()).state.command,'flatten')
})
test('disconnect and reconnect cannot remove a peak lock',async()=>{
  const f=fixture();await f.post('connect')
  Object.assign(f.rows.gold_algo_accounts[0].state,{mode:'locked',peak:11000,started:Date.now()})
  assert.equal((await f.post('disconnect')).status,200)
  assert.equal((await f.post('connect')).status,200)
  assert.equal((await f.get()).state.mode,'locked')
  assert.equal((await f.post('arm',arm)).status,409)
  assert.equal((await f.post('reset',{confirm:'RESET'})).status,200)
  assert.equal((await f.get()).state.mode,'watch')
  assert.deepEqual(f.writes,[])
})
