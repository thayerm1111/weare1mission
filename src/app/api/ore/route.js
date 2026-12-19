import {owner,json} from '@/lib/ore/access'
import {goldBody} from '../gold/_shared'
import {active,choices,command,heartbeat,lease,need,Problem,resolve,scope,selectAccount} from '@/lib/ore/store'
import {broker} from '@/lib/ore/broker'
import {initial,limitsValid,observe,say} from '@/lib/ore/manager.mjs'
import {poll} from '@/lib/ore/service'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=60
const failure=e=>e instanceof Problem?json({detail:e.message},409):json({detail:'Could not verify account status. Check TradeLocker and refresh before retrying.'},503)
const key=a=>a.connectionId+'|'+a.accountId
export async function GET(req){
  try{
    const auth=await owner(req)
    if(auth.error)return auth.error
    const db=auth.admin
    const [accounts,row,at]=await Promise.all([choices(db),active(db),heartbeat(db)])
    const selected=row?key(scope(row)):null
    if(row&&!accounts.some(a=>key(a)===selected))
      accounts.push({...scope(row),blocked:'Reconnect the original TradeLocker login. No substitute account is used.'})
    const state=row?{...row.state,command:row.command}:null
    return json({accounts,selected,state,heartbeat:at})
  }catch(e){return failure(e)}
}
const flat=b=>!b.positions.length&&!b.orders.length
const verified=async a=>{
  try{return await broker(a)}catch{throw new Problem('TradeLocker could not verify the exact USD login and account. Reconnect it and retry.')}
}
async function update(db,l,body){
  const {action,confirm,risk,daily,trail}=body,s=l.state
  need(!l.command,'A stop is still being processed.')
  // Watch-only links never confer authority, even on reconnect.
  if(action==='disconnect'&&s.mode==='watch'&&!s.authorized&&!s.pending&&!s.position)return
  const a=await resolve(db,l.row)
  if(action==='arm'){
    need(['watch','paused'].includes(s.mode)&&!s.authorized&&!s.pending&&!s.position,'Wait for a flat, inactive account.')
    need(!a.blocked,a.blocked)
    need(limitsValid(body),'Check the risk ranges and the order of your limits.')
    need(confirm===a.environment.toUpperCase()+' '+a.accountId.slice(-4),'Retype the exact environment and account suffix.')
    const at=await heartbeat(db)
    need(at>0&&Date.now()-at>=0&&Date.now()-at<95000,'Wait for the next background worker check.')
    need(!s.started||(risk<=s.risk&&daily<=s.daily&&trail<=s.trail),'Reset the paused account explicitly before increasing risk.')
    const api=await verified(a)
    const m=await api.instrument().catch(()=>null)
    need(m?.contract===100,'Cannot verify a single 100-ounce XAUUSD contract with valid broker lot and price steps.')
    const b=await api.snapshot()
    need(flat(b)&&b.equity>0&&b.freeMargin>0,'Select a flat account with positive equity and verified available margin. Clear pending orders first.')
    const next={...s,risk,daily,trail}
    if(!s.started){next.day=null;next.peak=null}
    const breach=observe(next,b)
    need(!breach&&!next.dayBlocked,'Equity limits already reached. Check the risk settings or wait for the next UTC day.')
    need(!(await resolve(db,l.row)).blocked,'Account permissions changed. Review your FLOW controls.')
    Object.assign(s,next,{mode:'armed',started:s.started||Date.now(),authorized:true,checkedSlot:Math.floor(Date.now()/300000)})
    say(s,a.environment.toUpperCase()+' authorized for this account. Waiting for the next five-minute setup.')
    return
  }
  if(action==='reset'){
    need(['paused','locked','review'].includes(s.mode)&&confirm==='RESET','Confirm the reset after manually checking TradeLocker.')
    need(!s.pending||Date.now()-s.pending.opened>300000,'An order is unresolved. Wait five minutes and verify its final status in TradeLocker.')
  }else need(['paused','locked'].includes(s.mode)&&!s.position&&!s.pending&&!s.authorized,'Pause the account and wait for all positions to close first.')
  const api=await verified(a),b=await api.snapshot()
  need(flat(b),'Account must have no open positions or orders.')
  if(action==='reset'){
    const prior=s.log,prevKey=s.lastKey
    for(const k of Object.keys(s))delete s[k]
    Object.assign(s,initial(),{log:prior,lastKey:prevKey})
    observe(s,b);say(s,'Limits reset after flat-account check. Monitoring only.')
  }
}
export async function POST(req){
  try{
    const auth=await owner(req)
    if(auth.error)return auth.error
    const db=auth.admin,body=await goldBody(req)
    const {action,connectionId,accountId,confirm}=body||{}
    need(['connect','arm','pause','flatten','reset','disconnect'].includes(action)&&
      typeof connectionId==='string'&&typeof accountId==='string','Invalid account request.')
    const row=await active(db)
    if(action==='connect'){
      need(!row,'Disconnect the current account first.')
      const a=(await choices(db)).find(x=>x.connectionId===connectionId&&x.accountId===accountId)
      need(a,'Select a connected TradeLocker USD account.')
      const api=await verified(a),s=initial()
      observe(s,await api.snapshot())
      say(s,'Connected for monitoring. Trading is off.')
      await selectAccount(db,a,s)
      return json({ok:true})
    }
    need(row&&row.connection_id===connectionId&&row.account_id===accountId,'Account changed. Refresh your selection.')
    if(action==='pause'||action==='flatten'){
      need(row.state.authorized===true,'No trading permission is active.')
      need(action==='pause'?row.state.mode==='armed':confirm==='FLATTEN','Confirm the emergency exit for this account.')
      await command(db,row,action)
      // Immediately attempt the stop, leaving the durable command for the worker on any failure.
      await poll(db).catch(()=>{})
      return json({ok:true})
    }
    const l=await lease(db,row)
    need(l,'The broker check is running. Wait a few seconds and retry.')
    try{await update(db,l,body)}
    catch(e){
      // A failed arm or reset must leave absolutely no partially applied settings.
      for(const k of Object.keys(l.state))delete l.state[k]
      Object.assign(l.state,row.state)
      await l.save({release:true});throw e
    }
    await l.save({release:true,entry:action==='arm',disconnect:action==='disconnect',clear:action==='reset'})
    return json({ok:true})
  }catch(e){return failure(e)}
}
