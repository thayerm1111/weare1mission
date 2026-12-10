import { accountFigures } from "@/lib/floor/accountState";
import type { GoldAdmin } from "@/lib/gold/store";
import { goldBody, goldJson, goldUnavailable, requireGoldMember } from "../_shared";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

type Choice = { id: string; currency: string | null; label: string };

// Both the login and the account must belong to the current member and be live.
// As on the Floor, multiple logins for one TradeLocker account form one choice.
async function choices(admin: GoldAdmin, userId: string) {
  const [accounts, logins] = await Promise.all([
    admin.from("flow_broker_accounts").select("connection_id,account_id,currency,acc_num")
      .eq("user_id", userId).eq("environment", "live"),
    admin.from("flow_broker_connections").select("id")
      .eq("user_id", userId).eq("environment", "live").eq("broker", "tradelocker").eq("status", "connected"),
  ]);
  if (accounts.error || logins.error) throw new Error("accounts_unavailable");
  const connected = new Set((logins.data ?? []).map(row => row.id));
  const unique = new Map<string, Choice>();
  for (const row of accounts.data ?? []) {
    const id = String(row.account_id ?? "");
    if (!connected.has(row.connection_id) || !row.acc_num || !/^\d{1,128}$/.test(id)) continue;
    const currency = typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency) ? row.currency : null;
    unique.set(id, { id, currency, label: "TradeLocker ••" + id.slice(-4) + (currency ? " · " + currency : "") });
  }
  return Array.from(unique.values());
}

export async function GET() {
  try {
    const auth = await requireGoldMember();
    if ("error" in auth) return auth.error;
    const { admin, user } = auth;
    const [accounts, link] = await Promise.all([
      choices(admin, user.id),
      admin.from("gold_live_links").select("account_id").eq("user_id", user.id).maybeSingle(),
    ]);
    if (link.error) return goldUnavailable();
    const selected = accounts.find(a => a.id === link.data?.account_id);
    // A removed or expired connection must never fall through to the next account.
    const figures = selected
      ? await accountFigures(user.id, { id: selected.id, environment: "live" }, { maxWaitMs: 6000 }).catch(() => null)
      : null;
    return goldJson({ accounts, selected: selected?.id ?? null, reconnect: !!link.data && !selected,
      figures: figures ? { balance: figures.balance, equity: figures.equity, at: figures.at, state: figures.state,
        note: figures.note, reading: !!figures.reading } : null });
  } catch { return goldUnavailable(); }
}

// This route only saves/removes a display preference. Broker credentials, account
// permissions, execution settings and the Gold paper journal remain independent.
export async function POST(req: Request) {
  try {
    const auth = await requireGoldMember(req);
    if ("error" in auth) return auth.error;
    const { admin, user } = auth;
    const body = await goldBody(req);
    if (body?.action === "detach" && Object.keys(body).length === 1) {
      const result = await admin.from("gold_live_links").delete().eq("user_id", user.id);
      return result.error ? goldUnavailable() : goldJson({ ok: true });
    }
    if (body?.action !== "attach" || Object.keys(body).length !== 2 || typeof body.accountId !== "string")
      return goldJson({ error: "bad_request" }, 400);
    const account = (await choices(admin, user.id)).find(a => a.id === body.accountId);
    if (!account) return goldJson({ error: "account_unavailable", detail: "Choose one of your connected live TradeLocker accounts." }, 404);
    const saved = await admin.from("gold_live_links").upsert({
      user_id: user.id, account_id: account.id, linked_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    return saved.error ? goldUnavailable() : goldJson({ ok: true });
  } catch { return goldUnavailable(); }
}
