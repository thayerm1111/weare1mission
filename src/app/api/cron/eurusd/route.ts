import { createAdminClient } from "@/lib/supabase/admin";
import { scan } from "@/lib/eurusd/book";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req:Request) {
  const secret=process.env.CRON_SECRET;
  if(!secret || req.headers.get("authorization")!=="Bearer "+secret)
    return Response.json({error:"unauthorized"},{status:401});
  if(process.env.VERCEL_ENV!=="production") return Response.json({status:"preview"});
  const db=createAdminClient();
  if(db) try { return Response.json(await scan(db)); } catch { /* no order or external side effects */ }
  return Response.json({error:"scan_unavailable"},{status:503});
}
