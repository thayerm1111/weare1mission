import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { OWNER_ID } from "@/lib/sports/gate";
import { read, save } from "@/lib/eurusd/book";
export const dynamic = "force-dynamic";
const json=(o:unknown,status=200)=>Response.json(o,{status,headers:{"Cache-Control":"private, no-store"}});

async function authorize(){
  const session = createClient();
  if (!session) return null;
  const {data:{user}} = await session.auth.getUser();
  return user && user.id===OWNER_ID ? createAdminClient() : null;
}
export async function GET() {
  const db=await authorize();
  if(!db) return json({error:"unavailable"},404);
  try {
    const state=await read(db);
    // Equity is only a display scale. Never send account IDs, access tokens or trading permissions.
    const {data,error}=await db.from("flow_broker_accounts").select("acc_num,equity,updated_at")
      .eq("user_id",OWNER_ID).eq("environment","demo").eq("currency","USD").gt("equity",0)
      .order("updated_at",{ascending:false}).limit(30);
    const accounts=(data??[]).map(a=>({end:String(a.acc_num??"").slice(-4),usd:Number(a.equity),at:a.updated_at}));
    return json({...state,accounts,accountError:!!error});
  } catch {return json({error:"paper_data_unavailable"},503);}
}
export async function POST(req:Request) {
  if(req.headers.get("origin")!==new URL(req.url).origin || req.headers.get("content-type")!=="application/json" ||
      process.env.VERCEL_ENV!=="production") return json({error:"invalid_request"},403);
  const db=await authorize();
  if(!db) return json({error:"unavailable"},404);
  try {
    const body=await req.json();
    if(typeof body.enabled!=="boolean") return json({error:"invalid_command"},400);
    const {book,revision}=await read(db);
    if(revision!==body.revision || book.frozen) return json({error:"refresh_required"},409);
    book.enabled=body.enabled;
    book.pending=null;
    book.pausedAt=Math.floor(Date.now()/1000);
    book.reason=book.position?"Tracking one simulated position.":book.enabled?"Waiting for a fresh candle.":"Entries paused.";
    if(!await save(db,book,revision)) return json({error:"refresh_required"},409);
    return json({ok:true});
  } catch {return json({error:"paper_data_unavailable"},503);}
}
