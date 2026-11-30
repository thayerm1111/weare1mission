import { type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { memberAccessDenied } from "@/lib/memberAccess";
import { activeAccounts, type ActiveAccount } from "@/lib/flow/connection";
import { entryQuoteFor, placeStreamIdeaOrder } from "@/lib/flow/executor";
import { getLiveStreamSession } from "@/lib/stream-session";
import { streamIdeaFromRow, STREAM_UUID, type StreamTradeIdea } from "@/lib/stream-ideas";
import { respond, smallJson } from "@/app/api/stream/http";
import {
  StreamExecutionError, STREAM_PREVIEW_TTL_MS, planStreamOrder, readStreamPreview,
  safeStreamAccount, signStreamPreview, streamAccountKey, streamExecutionReservationKey, streamIdeaFingerprint,
  validateStreamIdeaForExecution,
} from "@/lib/stream-execution";
import { submitStreamIdeaOnce } from "@/lib/stream-execution-submit";
import type { StreamExecutionResult, StreamTradePreview } from "@/lib/stream-execution-types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type Db = NonNullable<ReturnType<typeof createAdminClient>>;
type Context = { params: { id: string } };

function failure(error: unknown) {
  const message = error instanceof StreamExecutionError ? error.message : "Trade execution is temporarily unavailable. No automatic retry will be made.";
  return respond({ ok: false, status: "refused", error: message, message }, error instanceof StreamExecutionError ? error.status : 503);
}

async function authenticate() {
  const client = createClient();
  if (!client) throw new StreamExecutionError("Sign in to execute this idea.", 401);
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new StreamExecutionError("Sign in to execute this idea.", 401);
  const denied = await memberAccessDenied(client, user.id);
  if (denied) throw new StreamExecutionError(denied.status === 403 ? "An active One Mission membership is required to execute a trade." : "Your membership could not be verified. Try again shortly.", denied.status);
  const db = createAdminClient();
  if (!db || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new StreamExecutionError("Trade execution is temporarily unavailable.", 503);
  return { db, userId: user.id };
}

async function currentIdea(db: Db, ideaId: string): Promise<StreamTradeIdea> {
  if (!STREAM_UUID.test(ideaId)) throw new StreamExecutionError("This trade idea could not be found.", 404);
  const [{ data, error }, session] = await Promise.all([
    db.from("stream_trade_ideas").select("*").eq("id", ideaId).maybeSingle(),
    getLiveStreamSession({ fresh: true }),
  ]);
  if (error) throw new StreamExecutionError("The live idea could not be verified.", 503);
  const idea = streamIdeaFromRow(data);
  if (!idea) throw new StreamExecutionError("This trade idea could not be found.", 404);
  const latest = await db.from("stream_trade_ideas").select("id").eq("session_id", idea.sessionId)
    .order("published_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
  if (latest.error) throw new StreamExecutionError("The latest live idea could not be verified.", 503);
  validateStreamIdeaForExecution(idea, session.live ? session.sessionId : null, latest.data?.id ?? null);
  return idea;
}

async function defaultRisk(db: Db, userId: string): Promise<number> {
  const pref = await db.from("flow_trade_prefs").select("risk_pct").eq("user_id", userId).maybeSingle();
  if (pref.error) throw new StreamExecutionError("Your FLOW risk settings could not be read.", 503);
  const value = Number(pref.data?.risk_pct);
  return Number.isFinite(value) && value >= 0.1 && value <= 5 ? value : 1;
}

function selectAccount(accounts: ActiveAccount[], key: unknown): ActiveAccount {
  if (typeof key !== "string" || key.length > 160) throw new StreamExecutionError("Choose your connected FLOW account.", 400);
  const account = accounts.find(a => streamAccountKey(a) === key);
  if (!account) throw new StreamExecutionError("That account is no longer enabled for entries. Check your FLOW connection and account permissions.");
  return account;
}

async function reservationKeyFor(db: Db, userId: string, account: ActiveAccount): Promise<string> {
  const connection = await db.from("flow_broker_connections").select("broker,server,environment")
    .eq("id", account.connId).eq("user_id", userId).maybeSingle();
  const row = connection.data;
  if (connection.error || !row || typeof row.broker !== "string" || !row.broker.trim()
    || typeof row.server !== "string" || !row.server.trim() || row.environment !== account.env) {
    throw new StreamExecutionError("This account's ownership and broker connection could not be verified.", 503);
  }
  return streamExecutionReservationKey(account, row);
}

function storedResult(value: unknown): StreamExecutionResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Partial<StreamExecutionResult>;
  return typeof row.ok === "boolean" && typeof row.message === "string"
    && (row.status === "placed" || row.status === "pending" || row.status === "refused") ? row as StreamExecutionResult : null;
}

async function beforeOrder<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (cause) {
    const error = new Error("Order validation stopped before submission.") as Error & { noOrderSent: boolean; userMessage: string };
    error.noOrderSent = true;
    error.userMessage = cause instanceof StreamExecutionError ? cause.message : "The live idea or account could not be verified. No order was sent.";
    throw error;
  }
}

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { db, userId } = await authenticate();
    await currentIdea(db, params.id);
    const [accounts, risk] = await Promise.all([activeAccounts(userId), defaultRisk(db, userId)]);
    return respond({ ok: true, accounts: accounts.map(account => safeStreamAccount(account, risk)) });
  } catch (error) { return failure(error); }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin) throw new StreamExecutionError("Review trades on the One Mission website.", 403);
    const { db, userId } = await authenticate();
    const body = await smallJson(request, 4096);
    if (!body || (body.action !== "preview" && body.action !== "execute")) throw new StreamExecutionError("Choose review or confirm for this trade.", 400);
    const allowed = body.action === "preview" ? ["action", "accountKey", "targetIndex", "riskPct"] : ["action", "previewToken", "confirm"];
    if (Object.keys(body).some(key => !allowed.includes(key))) throw new StreamExecutionError("Trade levels must come from the host's shared idea.", 400);
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY!;

    if (body.action === "preview") {
      const idea = await currentIdea(db, params.id);
      const [accounts, preferredRisk] = await Promise.all([activeAccounts(userId), defaultRisk(db, userId)]);
      const account = selectAccount(accounts, body.accountKey);
      const reservationKey = await reservationKeyFor(db, userId, account);
      const quote = await entryQuoteFor(account, idea.symbol, idea.side);
      const targetIndex = body.targetIndex == null ? 0 : Number(body.targetIndex);
      const ticketRiskPct = body.riskPct == null ? preferredRisk : Number(body.riskPct);
      const plan = planStreamOrder(idea, account, quote, targetIndex, ticketRiskPct);
      // Broker authentication/quote retrieval may take seconds. Never hand out
      // a review for an idea replaced or withdrawn during that work.
      const after = await currentIdea(db, params.id);
      if (streamIdeaFingerprint(after) !== streamIdeaFingerprint(idea)) throw new StreamExecutionError("The idea changed. Review the latest version.");
      const expiresAt = Math.min(Date.now() + STREAM_PREVIEW_TTL_MS, Date.parse(idea.expiresAt));
      const token = signStreamPreview({ v: 1, userId, ideaId: idea.id, sessionId: idea.sessionId,
        accountKey: streamAccountKey(account), reservationKey, fingerprint: streamIdeaFingerprint(idea),
        targetIndex, ticketRiskPct, effectiveRiskPct: plan.riskPct, lots: plan.lots,
        estimatedLoss: plan.estimatedLoss, limitPrice: plan.limitPrice, expiresAt }, secret);
      const preview: StreamTradePreview = {
        token, expiresAt: new Date(expiresAt).toISOString(), account: safeStreamAccount(account, ticketRiskPct),
        symbol: plan.symbol, side: plan.side, orderType: plan.orderType, entry: plan.entry,
        livePrice: plan.livePrice, stop: plan.stop, target: plan.target, targetIndex,
        lots: plan.lots, riskPct: plan.riskPct, estimatedLoss: plan.estimatedLoss,
        equity: account.equity!, actualRiskPct: +(plan.estimatedLoss / account.equity! * 100).toFixed(3),
        limitPrice: plan.limitPrice, feeCredits: 0,
        note: plan.orderType === "limit"
          ? "This sends a pending limit at the shared entry, with the selected take profit and stop loss. It can remain open until filled or canceled in your TradeLocker account."
          : "This sends a protected limit at the displayed entry cap. Fill price can differ from the host's reference entry. The selected stop and take profit stay fixed. Manage any pending order in your TradeLocker account.",
      };
      return respond({ ok: true, preview });
    }

    if (body.confirm !== true) throw new StreamExecutionError("Confirm your reviewed account, risk, stop loss, and take profit before sending.", 400);
    const intent = readStreamPreview(body.previewToken, secret, userId, params.id);
    // Resolve a prior acknowledgement without ever repeating a submission.
    const prior = await db.from("stream_trade_executions").select("result,status").eq("idea_id", params.id)
      .eq("user_id", userId).eq("account_key", intent.reservationKey).maybeSingle();
    if (prior.error) throw new StreamExecutionError("The trade's submission status could not be verified. Check your TradeLocker account before retrying.", 503);
    if (prior.data) return respond(storedResult(prior.data.result) ?? { ok: false, status: "pending", message: "This order is already being checked. Open your TradeLocker account to verify it; it will not be sent twice." });

    const idea = await currentIdea(db, params.id);
    if (intent.sessionId !== idea.sessionId || intent.fingerprint !== streamIdeaFingerprint(idea)) throw new StreamExecutionError("This idea changed after your review. Review it again.");
    const account = selectAccount(await activeAccounts(userId), intent.accountKey);
    if (await reservationKeyFor(db, userId, account) !== intent.reservationKey) throw new StreamExecutionError("This account connection changed after your review. Review it again.");
    const quote = await entryQuoteFor(account, idea.symbol, idea.side);
    const plan = planStreamOrder(idea, account, quote, intent.targetIndex, intent.ticketRiskPct);
    if (Math.abs(plan.riskPct - intent.effectiveRiskPct) > 1e-8 || Math.abs(plan.limitPrice - intent.limitPrice) > 1e-8) throw new StreamExecutionError("Your account settings changed. Review this trade again.");
    const qty = Math.min(plan.lots, intent.lots);

    const result = await submitStreamIdeaOnce({
      reserve: async () => {
        const inserted = await db.from("stream_trade_executions").insert({ idea_id: idea.id, user_id: userId,
          account_key: intent.reservationKey, status: "pending" }).select("id").single();
        if (inserted.error?.code === "23505") return null;
        if (inserted.error || !inserted.data?.id) throw new StreamExecutionError("The order could not be reserved. No order was sent.", 503);
        return { id: inserted.data.id as string };
      },
      existing: async () => {
        const row = await db.from("stream_trade_executions").select("result").eq("idea_id", idea.id)
          .eq("user_id", userId).eq("account_key", intent.reservationKey).maybeSingle();
        return !row.error ? storedResult(row.data?.result) : null;
      },
      send: async receiptId => {
        // Fail closed immediately before the broker request, including session
        // changes while another quote was being read or a preview expired.
        const { fresh, owned, finalPlan } = await beforeOrder(async () => {
          const owned = selectAccount(await activeAccounts(userId), intent.accountKey);
          if (await reservationKeyFor(db, userId, owned) !== intent.reservationKey) throw new StreamExecutionError("This account connection changed before sending. No order was sent.");
          const finalPlan = planStreamOrder(idea, owned, await entryQuoteFor(owned, idea.symbol, idea.side), intent.targetIndex, intent.ticketRiskPct);
          const fresh = await currentIdea(db, params.id);
          if (Date.now() >= intent.expiresAt || streamIdeaFingerprint(fresh) !== intent.fingerprint) throw new StreamExecutionError("The idea or order review expired before sending. No order was sent.");
          if (Math.abs(finalPlan.riskPct - intent.effectiveRiskPct) > 1e-8) throw new StreamExecutionError("The account risk changed before sending. No order was sent.");
          return { fresh, owned, finalPlan };
        });
        return placeStreamIdeaOrder({ userId, ideaId: fresh.id, account: owned,
          symbol: finalPlan.symbol, side: finalPlan.side, orderType: finalPlan.orderType,
          entry: finalPlan.entry, stop: finalPlan.stop, target: finalPlan.target,
          qty: Math.min(qty, finalPlan.lots), riskPct: finalPlan.riskPct, limitPrice: intent.limitPrice,
          tag: `omlive_${receiptId.replace(/-/g, "").slice(0, 24)}`, notAfterMs: intent.expiresAt,
        });
      },
      finish: async (id, state, value) => {
        const update = await db.from("stream_trade_executions").update({ status: state, result: value, updated_at: new Date().toISOString() })
          .eq("id", id).eq("user_id", userId);
        if (update.error) throw update.error;
      },
    }, intent.accountKey);
    return respond(result);
  } catch (error) { return failure(error); }
}
