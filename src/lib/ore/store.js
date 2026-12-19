import { randomUUID } from 'node:crypto'
import { OWNER_ID } from '@/lib/sports/gate'
export const table='gold_algo_accounts'
export class Problem extends Error {}
export function need(condition,detail){if(!condition)throw new Problem(detail)}
export async function read(query){
  const {data,error}=await query
  if(error)throw new Error('database_error')
  return data
}
const fields='user_id,connection_id,environment,account_id,acc_num,currency,autotrade_enabled,genx_follower,genfx_eurusd,genfx_gbpjpy,send_it,kill_switch_at,permissions'
const ids=/^[1-9]\d{0,29}$/
export function scope(row){
  const accountId=row.account_id,environment=row.environment
  return {connectionId:row.connection_id,accountId,environment,accNum:row.acc_num,
    label:(environment==='live'?'Live':'Demo')+' ••'+accountId.slice(-4)+' · USD',currency:'USD'}
}
export async function choices(db){
  const [accounts,conns,profile]=await Promise.all([
    read(db.from('flow_broker_accounts').select(fields).eq('user_id',OWNER_ID)),
    read(db.from('flow_broker_connections').select('id,environment').eq('user_id',OWNER_ID).eq('broker','tradelocker').eq('status','connected')),
    read(db.from('profiles').select('role,status').eq('id',OWNER_ID).maybeSingle())
  ])
  const connected=accounts.filter(a=>conns.some(c=>c.id===a.connection_id && c.environment===a.environment))
  return connected.filter(a=>ids.test(a.account_id)&&ids.test(a.acc_num)&&a.currency==='USD'&&['live','demo'].includes(a.environment)).map(a=>{
    const aliases=connected.filter(b=>b.account_id===a.account_id&&b.environment===a.environment)
    const blocked=profile?.role!=='admin'||profile.status!=='active'?'Owner access is inactive.':
      aliases.some(b=>b.kill_switch_at)?'The account kill switch is set.':
      aliases.some(b=>b.autotrade_enabled!==false||b.genx_follower||b.genfx_eurusd||b.genfx_gbpjpy||b.send_it)?
        'Use a dedicated account with FLOW, GENX, GENFX and Send It switched off on all linked logins.':
      aliases.some(b=>['allow_entries','allow_close','allow_partial','allow_stop_move','allow_break_even'].some(key=>b.permissions?.[key]===false))?
        'One or more account permissions are off. Check FLOW permissions.':null
    return {...scope(a),blocked}
  })
}
export async function resolve(db,row){
  const a=(await choices(db)).find(x=>x.connectionId===row.connection_id && x.accountId===row.account_id && x.accNum===row.acc_num && x.environment===row.environment)
  need(a,'Reconnect this exact TradeLocker login in Gold. No other account was substituted.')
  return a
}
export const active=db=>read(db.from(table).select('*').eq('user_id',OWNER_ID).eq('active',true).maybeSingle())
export const heartbeat=async db=>(await read(db.from('gold_algo_worker').select('at_ms').eq('id',1).single())).at_ms
export const beat=db=>read(db.from('gold_algo_worker').update({at_ms:Date.now()}).eq('id',1))
export const exact=(db,row,patch)=>db.from(table).update(patch).eq('user_id',OWNER_ID)
  .eq('account_id',row.account_id).eq('environment',row.environment).eq('rev',row.rev)
export async function selectAccount(db,a,s){
  const prev=await read(db.from(table).select('*').eq('user_id',OWNER_ID).eq('environment',a.environment).eq('account_id',a.accountId).maybeSingle())
  const patch={active:true,connection_id:a.connectionId,acc_num:a.accNum,rev:randomUUID(),updated_at:new Date().toISOString()}
  if(prev){
    need(!prev.active&&!prev.state.position&&!prev.state.pending&&!prev.command,'An account is already connected.')
    need(await read(exact(db,prev,{...patch,state:{...prev.state,mode:prev.state.mode==='locked'?'locked':prev.state.started?'paused':'watch',tick:0,authorized:false,note:'Monitoring only. Prior risk limits retained.'}}).eq('active',false).select('rev').maybeSingle()),'Refresh account selection.')
  }else await read(db.from(table).insert({...patch,user_id:OWNER_ID,environment:a.environment,account_id:a.accountId,state:s}))
}
// Every save changes the revision, including claiming an expired worker lease.
// Owner commands use a separate column so a slow quote cannot overwrite a stop.
export async function lease(db,row){
  const next=randomUUID()
  const got=await read(exact(db,row,{busy_until:Date.now()+45000,rev:next}).eq('active',true).lte('busy_until',Date.now()).select('*').maybeSingle())
  if(!got)return null
  const state=got.state
  let current=got
  async function save({release=false,clear=false,entry=false,disconnect=false}={}){
    const patch={state,rev:randomUUID(),busy_until:release?0:Date.now()+45000,updated_at:new Date().toISOString()}
    if(clear)patch.command=null
    if(disconnect)patch.active=false
    let op=exact(db,current,patch).eq('active',true)
    if(entry||clear||disconnect)op=current.command===null?op.is('command',null):op.eq('command',current.command)
    if(entry)need(!current.command,'A stop is pending.')
    const after=await read(op.select('*').maybeSingle())
    need(after,'The account changed while processing. Refresh before continuing.')
    current=after
  }
  return {state,save,get command(){return current.command},get row(){return current}}
}
export async function command(db,row,cmd){
  let op=db.from(table).update({command:cmd}).eq('user_id',OWNER_ID).eq('connection_id',row.connection_id)
    .eq('environment',row.environment).eq('account_id',row.account_id).eq('active',true)
    .eq('state->>authorized','true')
  if(cmd==='pause')op=op.is('command',null)
  need(await read(op.select('rev').maybeSingle()),'No active trading permission or a stop is already queued.')
}
