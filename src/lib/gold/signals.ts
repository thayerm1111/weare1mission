import { advancePaper, createPaperState, setPaperRunning, validatePaperState } from "./paper";
import type { GoldPaperQuote, GoldPaperState } from "./paper";
import type { GoldAnalyzeInput, GoldPlan, GoldSnapshot } from "./types";
import type { GoldAdmin } from "./store";
import { verifyGoldChat } from "./telegram-chat";
import { analyzeAggressiveGold } from "./engine";

export type Profile = "original" | "aggressive";
type Target = { token: string; chat: string };
type Receipt = { delivery: "sent" | "failed" | "unknown" | "expired"; telegram_message_id?: number; error_code?: string };

export function signalTarget(config: {enabled: boolean; channel_id: string | null; bot_id: number | null} | null,
  token = process.env.GOLD_TELEGRAM_BOT_TOKEN?.trim()): Target | null {
  if (!token || !config?.enabled || !config.channel_id || !/^-?[1-9]\d{0,19}$/.test(config.channel_id)
    || !config.bot_id || token.split(":")[0] !== String(config.bot_id)) return null;
  return {token, chat: config.channel_id};
}

/** Independent default paper portfolios. Never use a member's balance or positions as an alert. */
export function stepSignal(raw: unknown, update: Parameters<typeof advancePaper>[1]) {
  const prior = raw === null ? setPaperRunning(createPaperState(update.now),true,update.now) : validatePaperState(raw);
  if (!prior) throw new Error("signal_state_invalid");
  const next = advancePaper(prior, update);
  const plan = next.position && !prior.position
    ? update.snapshot.candidates.find(c => c.status === "ready" && c.plan?.id === next.position!.planId)?.plan : null;
  if (next.position && !prior.position && !plan) throw new Error("signal_plan_missing");
  return { state: next, plan: plan ?? null };
}

const price = (value: number) => value.toFixed(2);
const utc = (value: number) => new Date(value).toISOString().slice(11,16);
export function signalMessage(profile: Profile, plan: GoldPlan, fill: number) {
  const name = profile === "original" ? "ORIGINAL" : "AGGRESSIVE";
  const setup = profile === "aggressive" ? "Prior hour sweep and reclaim" :
    ({ london_breakout: "London breakout", liquidity_sweep: "Liquidity sweep reversal", trend_continuation: "Trend continuation" })[plan.strategy];
  return [
    "ONE MISSION GOLD  •  " + name + "  •  PAPER",
    "XAUUSD  " + plan.side.toUpperCase() + "  |  M5  •  " + setup,
    "",
    "Signal close  " + price(plan.entry) + "  |  Modeled entry  " + price(fill),
    "Stop loss  " + price(plan.sl),
    "TP1  " + price(plan.tp1) + "  ·  TP2  " + price(plan.tp2) + "  ·  TP3  " + price(plan.tp3),
    "",
    "Confirmed " + utc(plan.signalAt) + " UTC  ·  Entry expires " + utc(plan.expiresAt) + " UTC",
    "Simulation only. Full model exit at TP2 or stop. No broker order.",
  ].join("\n");
}

/** At most one submission per claimed candle. A timeout is ambiguous and must not be retried blindly. */
export async function postSignal(target: Target, profile: Profile, plan: GoldPlan, state: GoldPaperState,
  quote: GoldPaperQuote | null, send: typeof fetch = fetch, now = Date.now()): Promise<Receipt> {
  if (!quote || !state.position || state.position.planId !== plan.id || plan.signalAt > now ||
    plan.expiresAt <= now || quote.at < plan.signalAt || quote.at > now || now-quote.at > 15_000)
    return {delivery:"expired"};
  try {
    const response = await send("https://api.telegram.org/bot" + target.token + "/sendMessage", {
      method:"POST", redirect:"error", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({chat_id:target.chat,text:signalMessage(profile,plan,state.position.entry)}),
      signal: AbortSignal.timeout(Math.min(4500, Math.max(1,plan.expiresAt-now))),
    });
    const body = await response.json();
    if (response.ok && body?.ok === true && Number.isSafeInteger(body.result?.message_id) && body.result.message_id > 0)
      return {delivery:"sent", telegram_message_id:body.result.message_id};
    if (body?.ok === false && response.status < 500)
      return {delivery:"failed", error_code:"telegram_" + response.status};
    return {delivery:"unknown",error_code:"unconfirmed_response"};
  } catch {
    return {delivery:"unknown",error_code:"unconfirmed_request"};
  }
}

// Verify routing on startup, after a destination change and periodically. Never post a test signal.
let permission: {chat:string; version:string; until:number; ok:boolean} | null = null;
async function canPost(target:Target,version:string) {
  if (permission?.chat===target.chat && permission.version===version && Date.now()<permission.until)
    return permission.ok;
  const remote = await verifyGoldChat(target.token,target.chat).catch(()=>null);
  const ok = remote?.channel_id===target.chat && String(remote.bot_id)===target.token.split(":")[0];
  permission={chat:target.chat,version,ok,until:Date.now()+(ok?900_000:60_000)};
  return ok;
}

export async function runGoldSignals(admin: GoldAdmin, input: GoldAnalyzeInput, original: GoldSnapshot,
  quote: GoldPaperQuote | null) {
  const stored = await admin.from("gold_signal_accounts").select("profile,revision,state")
    .abortSignal(AbortSignal.timeout(3000));
  if (stored.error || !stored.data) throw new Error("signal_storage_unavailable");
  const config = await admin.from("gold_signal_destination").select("enabled,channel_id,bot_id,updated_at")
    .eq("id",1).abortSignal(AbortSignal.timeout(2500)).single();
  const selected = signalTarget(config.data);
  const target = selected && await canPost(selected,config.data!.updated_at) ? selected : null;
  const result: Record<string,string> = {telegram: target ? "verified" : selected ? "verification_failed" : config.error || config.data?.enabled ? "configuration_error" : "disabled"};
  for (const profile of ["original","aggressive"] as const) {
    try {
      const row = stored.data.find(r => r.profile === profile);
      if (!row || !Number.isSafeInteger(row.revision) || (row.state === null && row.revision !== 0))
        throw new Error("signal_row_invalid");
      const snapshot = profile === "original" ? original : analyzeAggressiveGold(input);
      const {state,plan} = stepSignal(row.state, {snapshot, quote, bars:input.frames.m5, now:Date.now()});
      const saved = await admin.rpc("gold_commit_signal", {p_profile:profile, p_revision:row.revision,
        p_state:state, p_plan:plan, p_send:!!target}).abortSignal(AbortSignal.timeout(3000));
      if (saved.error) throw new Error("signal_save_failed");
      result[profile] = saved.data;
      if (!plan || !target || saved.data !== "claimed") continue;
      // Recheck for an owner pause or destination change before any external request.
      const check = await admin.from("gold_signal_destination").select("updated_at")
        .eq("id",1).eq("enabled",true).abortSignal(AbortSignal.timeout(2000)).maybeSingle();
      const receipt = check.data?.updated_at === config.data?.updated_at
        ? await postSignal(target,profile,plan,state,quote) : {delivery:"disabled"};
      const recorded = await admin.from("gold_signal_events").update({...receipt,updated_at:new Date().toISOString()})
        .eq("plan_id",plan.id).eq("delivery","claimed").select("delivery").abortSignal(AbortSignal.timeout(3000)).single();
      result[profile] = recorded.error ? "receipt_unconfirmed" : receipt.delivery;
    } catch { result[profile] = "signal_error"; }
  }
  return result;
}
