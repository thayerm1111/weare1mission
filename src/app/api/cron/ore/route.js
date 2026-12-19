import {createAdminClient} from '@/lib/supabase/admin'
import {poll} from '@/lib/ore/service'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=90
export async function GET(req){
  const secret=process.env.CRON_SECRET
  if(!secret||req.headers.get('authorization')!=='Bearer '+secret)
    return Response.json({error:'unauthorized'},{status:401})
  if(process.env.VERCEL_ENV!=='production')return Response.json({disabled:true})
  const db=createAdminClient()
  const end=Date.now()+53500
  try{
    if(!db)throw Error()
    while(true){
      if(!await poll(db)||Date.now()+5500>end)break
      await new Promise(done=>setTimeout(done,5500))
    }
    return Response.json({ok:true})
  }catch{return Response.json({error:'check_failed'},{status:503})}
}
