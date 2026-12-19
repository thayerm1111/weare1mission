import { OWNER_ID } from '@/lib/sports/gate'
import { requireGoldMember,goldJson } from '@/app/api/gold/_shared'

export const json=goldJson
export async function owner(req) {
  if(process.env.VERCEL_ENV!=='production')return {error:json({detail:'Use the production Gold page.'},403)}
  if(req.method!=='GET' && (!req.headers.get('origin') || !req.headers.get('content-type')?.startsWith('application/json')))
    return {error:json({detail:'Use the Gold account controls.'},403)}
  const auth=await requireGoldMember(req)
  if(auth.error)return auth
  if(!auth.isAdmin || auth.user.id!==OWNER_ID)return {error:json({detail:'This workspace is private.'},403)}
  return auth
}
