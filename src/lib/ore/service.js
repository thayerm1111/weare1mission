import {readGoldNews,readGoldQuote} from '@/lib/gold/data'
import {readGoldMarket} from '@/lib/gold/store'
import {active,beat,lease,resolve,Problem} from './store'
import {broker} from './broker'
import {cycle,say} from './manager.mjs'

async function market(db){
  const [g,news]=await Promise.all([readGoldMarket(db),readGoldNews()])
  const bars=g?.frames?.m5||[]
  if(g?.error || !g?.snapshot?.session?.marketOpen || !g.snapshot.health?.fresh || !bars.length)
    return {news,at:0}
  const reference=await readGoldQuote(bars.at(-1)?.c)
  return {news,bars,reference,at:Date.parse(g.worker_heartbeat_at)}
}
export async function poll(db){
  await beat(db)
  const row=await active(db)
  if(!row || (row.state.mode==='locked'&&!row.command))return false
  const locked=await lease(db,row)
  if(!locked)return !!row.state.authorized
  const s=locked.state
  try{
    if(!s.authorized&&locked.command){
      await locked.save({clear:true,release:true})
      return false
    }
    const account=await resolve(db,locked.row)
    const api=await broker(account)
    await cycle({
      state:s,api,save:locked.save,command:locked.command,blocked:account.blocked,
      market:()=>market(db),allowed:async()=>!(await resolve(db,locked.row)).blocked
    })
  }catch(err){
    // Commands are kept independently, including when authentication fails.
    const code=String(err?.message||'')
    const note=err instanceof Problem?err.message:
      code==='broker_connection_unavailable'||code==='broker_account_mismatch'?'Reconnect the same TradeLocker login.':
      code==='unsupported_gold_contract'||code==='ambiguous_gold_instrument'?'Broker contract could not be verified.':
      'Broker or data check incomplete. Verify the account in TradeLocker.'
    say(s,note+' New entries blocked on this check.')
  }
  await locked.save({release:true})
  return s.authorized===true
}
