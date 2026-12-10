import { goldBody, goldJson, goldUnavailable, requireGoldMember } from "../_shared";
import { isPriorityEmail } from "@/lib/marketData";
import { forwardEvidence } from "@/lib/gold/forwardEvidence";
import { verifyGoldChat } from "@/lib/gold/telegram-chat";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function owner(req: Request) {
  const auth = await requireGoldMember(req);
  if ("error" in auth) return auth;
  if (!auth.isAdmin || !isPriorityEmail(auth.user.email) || !auth.user.email_confirmed_at)
    return {error:goldJson({error:"owner_only"},403)} as const;
  return auth;
}

type AccountRow = {profile:string; state:unknown; revision:number; updated_at:string};
function summarize(profiles:string[], rows:AccountRow[]) {
  return profiles.map(profile=>{
    const a = rows.find(row=>row.profile===profile);
    const evidence = forwardEvidence(a?.state);
    const age = a ? Date.now() - Date.parse(a.updated_at) : Infinity;
    return {profile, open:evidence?.open??null, closed:evidence?.count??null,
      fresh:!!evidence && !!a && a.revision>0 && age>=0 && age<90_000, evidence};
  });
}

export async function GET(req: Request) {
  try {
    const auth = await owner(req);
    if ("error" in auth) return auth.error;
    const [config, events, accounts, trials] = await Promise.all([
      auth.admin.from("gold_signal_destination").select("enabled,channel_title").eq("id",1).single(),
      auth.admin.from("gold_signal_events").select("profile,opened_at,delivery").order("opened_at",{ascending:false}).limit(1),
      auth.admin.from("gold_signal_accounts").select("profile,updated_at,revision,state"),
      // A missing table or delayed research read must leave Telegram controls available.
      (async()=>{
        try {
          const trial = await auth.admin.from("gold_validation_accounts").select("profile,updated_at,revision,state")
            .abortSignal(AbortSignal.timeout(2500));
          return trial.error ? null : summarize(["fiveDayBreak","alignedSweep"],trial.data);
        } catch { return null; }
      })(),
    ]);
    if (config.error || events.error || accounts.error) return goldUnavailable();
    return goldJson({ ...config.data, mainAvailable:!!process.env.TELEGRAM_CHANNEL_ID,
      last:events.data[0]??null, feeds:summarize(["original","aggressive"],accounts.data), trials });
  } catch {return goldUnavailable();}
}

export async function POST(req: Request) {
  try {
    const auth = await owner(req);
    if ("error" in auth) return auth.error;
    const body = await goldBody(req);
    if (!body || typeof body.action !== "string" || !["verify","enable","pause"].includes(body.action)) return goldJson({error:"invalid_action"},400);
    const now = new Date().toISOString();
    if (body.action === "pause") {
      const paused = await auth.admin.from("gold_signal_destination").update({enabled:false,updated_at:now}).eq("id",1).select("id").single();
      return paused.error ? goldUnavailable() : goldJson({enabled:false});
    }
    const chat = body.main === true ? process.env.TELEGRAM_CHANNEL_ID?.trim() : String(body.chat??"").trim();
    const verified = await verifyGoldChat(process.env.TELEGRAM_BOT_TOKEN?.trim(),chat).catch(()=>null);
    if (!verified) return goldJson({detail:"Could not verify this chat. Check the ID and the One Mission bot’s permission to post."},400);
    if (body.action === "verify") return goldJson({title:verified.channel_title,id:verified.channel_id});
    if (body.confirmId !== verified.channel_id) return goldJson({detail:"Verify the destination again."},409);
    const write = await auth.admin.from("gold_signal_destination")
      .update({...verified,enabled:true,updated_at:now}).eq("id",1).select("id").single();
    return write.error ? goldUnavailable() : goldJson({enabled:true});
  } catch { return goldUnavailable(); }
}
