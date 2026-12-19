import { notFound } from 'next/navigation'
import { requireGoldMember } from '@/app/api/gold/_shared'
import { OWNER_ID } from '@/lib/sports/gate'
export const dynamic = 'force-dynamic'
export const metadata = {title:{absolute:'Gold Algo | One Mission'},robots:{index:false,follow:false}}
export default async function PrivateGold({children}) {
  const auth=await requireGoldMember()
  if(auth.error || !auth.isAdmin || auth.user.id!==OWNER_ID)notFound()
  return children
}
