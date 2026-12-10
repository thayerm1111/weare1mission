/**
 * Review-only server module. No route, scheduler, credential, default ledger or automatic activation.
 * A Gold display link and a Telegram paper plan confer zero execution permission.
 */
import { createHash } from "node:crypto";
import type { GoldAdmin } from "./store";
import type { CreateOrderInput, TLEnv, TLResult } from "../flow/tradelocker";

export type GoldAccount = Readonly<{
  memberId: string; connectionId: string; accountId: string; accNum: string; env: TLEnv;
}>;
export type ExecutionSignal = Readonly<{
  id: string; version: string; symbol: "XAUUSD"; side: "buy" | "sell"; signalAt: number;
  expiresAt: number; entry: number; sl: number; tp: number; mode: "execution";
}>;
type Contract = {
  instrumentId: string; routeId: string; infoId: string; tick: number; units: number;
  lotStep: number; minLot: number; maxLot: number; leverage: number;
};
type Snapshot = Contract & { equity: number; freeMargin: number; bid: number; ask: number; asOf: number };
type Consent = {
  account: GoldAccount; version: string; revision: number; armedAt: number; armedUntil: number;
  enabled: boolean; allowRealMoney: boolean; approvedVersion: boolean; memberActive: boolean;
  newsClear: boolean; marketOpen: boolean; dataFresh: boolean; isolated: boolean; checkedAt: number;
  riskPct: number; maxLossUsd: number; remainingTodayUsd: number; commissionPerLot: number;
  slippagePerSide: number; maxSpread: number; minDistance: number;
  // Independent, timestamped tradeable feed. TradeLocker /quotes supplies no quote timestamp.
  marketAt: number; marketMid: number; expectedUnits: number; expectedInstrumentId: string;
};
type Claim = {
  key: string; strategyId: string; account: GoldAccount; signal: ExecutionSignal; revision: number;
  qty: number; maxLossUsd: number; notAfterMs: number; instrumentId: string; routeId: string;
  worstEntry: number; snapshot: Snapshot; commissionPerLot: number; slippagePerSide: number;
};
type Fill = { positionId: string; entry: number; qty: number; sl: number | null; tp: number | null };
type Pending = { orderId?: string; positionId?: string };
export type GoldResult =
  | { status: "blocked"; reason: string }
  | { status: "unknown"; key: string; receipt: Pending }
  | { status: "protected" | "safety_review"; key: string; receipt: Pending; fill: Fill };

/**
 * A future durable store must independently recheck the exact approval revision, market/news,
 * membership, account ownership, kill switch, exclusive use and available daily budget at claim.
 * Claim atomically reserves risk and persists an unresolved intent BEFORE dispatch. Reject an
 * existing key or ANY open/unresolved exposure on the broker account, including on process restart.
 * No time-based release. Reconcile against broker history before reopening capacity, even on errors.
 * safety_review requires the independent, ownership-checked emergency manager to respond at once.
 */
export interface GoldLedger {
  permission(account: GoldAccount, signal: ExecutionSignal): Promise<Consent | null>;
  claim(intent: Readonly<Claim>): Promise<boolean>;
  record(result: Exclude<GoldResult, {status:"blocked"}>): Promise<void>;
}
export interface GoldBroker {
  inspect(account: GoldAccount): Promise<Snapshot | null>;
  place(intent: Readonly<Claim>): Promise<Pending>;
  confirm(intent: Readonly<Claim>, receipt: Pending): Promise<Fill | null>;
}
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const numericId = (id: unknown): id is string => typeof id === "string" && /^[1-9]\d{0,31}$/.test(id);
const same = (a: GoldAccount, b: GoldAccount) =>
  a.memberId === b.memberId && a.connectionId === b.connectionId && a.accountId === b.accountId &&
  a.accNum === b.accNum && a.env === b.env;
const block = (reason: string): GoldResult => ({ status:"blocked", reason });

function prepare(account: GoldAccount, s: ExecutionSignal, p: Consent, b: Snapshot, now: number): Claim | null {
  if (!same(account,p.account) || p.version !== s.version || p.enabled !== true ||
      p.approvedVersion !== true || p.memberActive !== true || p.isolated !== true ||
      p.marketOpen !== true || p.newsClear !== true || p.dataFresh !== true ||
      (account.env === "live" && p.allowRealMoney !== true)) return null;
  if (![now,s.signalAt,s.expiresAt,p.armedAt,p.armedUntil,p.checkedAt,b.asOf,p.marketAt].every(t=>positive(t)&&Number.isSafeInteger(t)) ||
      p.marketAt > now || p.marketAt < s.signalAt || p.armedAt > s.signalAt || p.checkedAt > now || b.asOf > now || p.checkedAt < s.signalAt || b.asOf < s.signalAt ||
      s.signalAt > now || s.expiresAt-s.signalAt > 300_000 || !Number.isSafeInteger(p.revision) || p.revision < 1) return null;
  const notAfterMs = Math.min(s.expiresAt-1,p.armedUntil-1,b.asOf+2_000,p.checkedAt+5_000,p.marketAt+5_000);
  if (now >= notAfterMs) return null;
  const {bid,ask,equity,freeMargin,units,lotStep,minLot,maxLot,tick,leverage}=b, {minDistance}=p;
  if (![s.entry,s.sl,s.tp,bid,ask,equity,freeMargin,units,lotStep,minLot,maxLot,tick,leverage,p.maxLossUsd,
      p.marketMid,p.remainingTodayUsd,p.riskPct,p.maxSpread,p.slippagePerSide].every(positive) ||
      !Number.isFinite(minDistance) || minDistance < 0 || !Number.isFinite(p.commissionPerLot) || p.commissionPerLot < 0 ||
      ![b.instrumentId,b.routeId,b.infoId].every(numericId) || minLot>maxLot || bid>=ask ||
      p.expectedInstrumentId!==b.instrumentId || p.expectedUnits!==units || Math.abs(p.marketMid-(bid+ask)/2)>0.5 ||
      ask-bid > Math.min(0.5,p.maxSpread) || p.riskPct > 0.25 ||
      [s.sl,s.tp].some(x=>Math.abs(x/tick-Math.round(x/tick))>1e-7)) return null;
  const dir=s.side==="buy"?1:-1, quote=dir===1?ask:bid, exit=dir===1?bid:ask;
  const refRisk=dir*(s.entry-s.sl), worstEntry=quote+dir*p.slippagePerSide;
  const risk=dir*(worstEntry-s.sl), reward=dir*(s.tp-worstEntry);
  if (refRisk<1 || refRisk>15 || dir*(s.tp-s.entry)<=0 || Math.abs(quote-s.entry)>Math.min(1,refRisk*.15) ||
      risk<=0 || risk>15 || dir*(exit-s.sl)<Math.max(tick,minDistance) || dir*(s.tp-exit)<Math.max(tick,minDistance)) return null;
  const loss=(risk+p.slippagePerSide)*units+p.commissionPerLot;
  const gain=(reward-p.slippagePerSide)*units-p.commissionPerLot;
  if (!positive(loss) || !positive(gain) || gain/loss < 1.5) return null;
  const budget=Math.min(equity*p.riskPct/100,p.maxLossUsd,p.remainingTodayUsd);
  const lots=Math.min(maxLot,budget/loss,freeMargin*.5*leverage/(units*(ask+p.slippagePerSide)));
  const qty=Number((Math.floor(lots/lotStep)*lotStep).toFixed(8));
  if (!positive(qty) || qty<minLot || qty>maxLot || qty*loss>budget || qty>lots+1e-10 ||
      Math.abs(qty/lotStep-Math.round(qty/lotStep))>1e-7) return null;
  // Candle key deliberately ignores strategy, plan revisions, member ID and connection aliases.
  const key=["gold",account.env,account.accountId,Math.floor(s.signalAt/300_000)].join(":");
  const strategyId="GOLD:"+createHash("sha256").update(key).digest("hex").slice(0,26);
  return {key,strategyId,account,signal:s,revision:p.revision,qty,maxLossUsd:budget,notAfterMs,worstEntry,
    instrumentId:b.instrumentId,routeId:b.routeId,snapshot:b,commissionPerLot:p.commissionPerLot,slippagePerSide:p.slippagePerSide};
}

/** Only an attributed broker fill with confirmed native protection can leave the review state. */
export function protectedFill(i: Readonly<Claim>, f: Fill): boolean {
  const {signal:s,snapshot:b}=i, d=s.side==="buy"?1:-1;
  if (!numericId(f.positionId) || !positive(f.entry) || !positive(f.qty) || !positive(f.sl) || !positive(f.tp) ||
      f.qty!==i.qty || Math.abs(f.sl-s.sl)>b.tick/100 || Math.abs(f.tp-s.tp)>b.tick/100 ||
      d*(f.entry-i.worstEntry)>1e-8 || d*(f.tp-f.entry)<=0) return false;
  const risk=d*(f.entry-f.sl);
  return risk>0 && risk<=15 && ((risk+i.slippagePerSide)*b.units+i.commissionPerLot)*f.qty <= i.maxLossUsd;
}

export async function executeGoldOnce(selection: GoldAccount, plan: ExecutionSignal, ledger: GoldLedger,
  broker: GoldBroker, now=Date.now): Promise<GoldResult> {
  const account=Object.freeze({...selection}), signal=Object.freeze({...plan});
  if (!account.memberId || !account.connectionId || !numericId(account.accountId) || !numericId(account.accNum) ||
      !["demo","live"].includes(account.env) || signal.mode!=="execution" || !signal.version || !signal.id ||
      signal.symbol!=="XAUUSD" || !["buy","sell"].includes(signal.side)) return block("invalid_ticket");
  let intent: Claim | null;
  try {
    const consent=await ledger.permission(account,signal);
    if (!consent?.enabled || !same(account,consent.account) || (account.env==="live" && !consent.allowRealMoney))
      return block("no_permission");
    const snapshot=await broker.inspect(account);
    if (!snapshot) return block("broker_unavailable_or_occupied");
    intent=prepare(account,signal,consent,Object.freeze({...snapshot}),now());
    if (!intent) return block("entry_checks_failed");
    if (await ledger.claim(Object.freeze(intent)) !== true) return block("reservation_denied");
  } catch { return block("preflight_unavailable"); }
  let receipt: Pending={};
  let result: Exclude<GoldResult,{status:"blocked"}>={status:"unknown",key:intent.key,receipt};
  try {
    if (now()<intent.notAfterMs) {
      receipt=await broker.place(intent);
      const confirmed=(numericId(receipt.orderId)||numericId(receipt.positionId)) ? await broker.confirm(intent,receipt) : null;
      if (confirmed) result={status:protectedFill(intent,confirmed)?"protected":"safety_review",key:intent.key,receipt,fill:confirmed};
      else result={status:"unknown",key:intent.key,receipt};
    }
  } catch { result={status:"unknown",key:intent.key,receipt}; }
  // A failed write must bubble out to the operator. The original unresolved claim remains in force.
  await ledger.record(result);
  return result;
}

type Row = Record<string,unknown>;
const row = (x: unknown): Row => x && typeof x==="object" && !Array.isArray(x) ? x as Row : {};
const body = (x: unknown) => row(row(x).d ?? x);
const number = (x: unknown) => typeof x==="number" || (typeof x==="string" && /^\d+(\.\d+)?$/.test(x))
  ? Number(x) : NaN;
function read<T>(r: TLResult<T>): T {
  if (!r.ok) throw new Error("unconfirmed_broker_response");
  return r.data;
}
// Positional arrays are decoded only against that login's current config. Never guess column offsets.
function decode(config: Row, section: string, x: unknown): Row {
  if (!Array.isArray(x)) return row(x);
  const cols=row(config[section]).columns;
  if (!Array.isArray(cols) || !cols.length || x.length!==cols.length) return {};
  const keys=cols.map(c=>row(c).id);
  if (!keys.every(k=>typeof k==="string" && !!k) || new Set(keys).size!==keys.length) return {};
  return Object.fromEntries(keys.map((k,n)=>[String(k),x[n]]));
}

export function protectedOrder(i: Readonly<Claim>): CreateOrderInput {
  return {accountId:i.account.accountId,accNum:i.account.accNum,tradableInstrumentId:i.instrumentId,
    routeId:i.routeId,qty:i.qty,type:"market",side:i.signal.side,validity:"IOC",strategyId:i.strategyId,
    exactlyOnce:true,notAfterMs:i.notAfterMs,stopLoss:i.signal.sl,takeProfit:i.signal.tp};
}

/** Match the position to the actual receipt. A tagged matching history row bridges orderId to positionId.
 * A linked SL/TP ID is never a price. Require both children to be working in the correct quantity.
 */
export function matchGoldFill(i: Readonly<Claim>, receipt: Pending, config: Row,
  positions: unknown[], orders: unknown[], history: unknown[]): Fill | null {
  const owns=(r: Row)=>r.strategyId===i.strategyId && String(r.tradableInstrumentId)===i.instrumentId &&
    r.side===i.signal.side;
  let id=receipt.positionId;
  if (!id && numericId(receipt.orderId)) {
    const found=history.map(x=>decode(config,"ordersHistoryConfig",x))
      .filter(r=>String(r.id)===receipt.orderId && owns(r) && r.status==="Filled");
    if (found.length!==1) return null;
    id=String(found[0].positionId);
  }
  if (!numericId(id) || positions.length!==1) return null;
  const p=decode(config,"positionsConfig",positions[0]);
  if (String(p.id)!==id || !owns(p)) return null;
  const qty=number(p.qty), entry=number(p.avgPrice);
  if (!positive(qty) || !positive(entry)) return null;
  function protection(key:"stopLoss"|"takeProfit"): number | null {
    const child=String(p[key+"Id"] ?? "");
    if (!child && orders.length===0) return positive(number(p[key])) ? number(p[key]) : null;
    if (!numericId(child) || orders.length!==2) return null;
    const rows=orders.map(x=>decode(config,"ordersConfig",x)).filter(o=>String(o.id)===child &&
      String(o.positionId)===id && String(o.tradableInstrumentId)===i.instrumentId && number(o.qty)===qty &&
      o.side===(i.signal.side==="buy"?"sell":"buy") && o.type===(key==="stopLoss"?"stop":"limit") &&
      o.status==="Working");
    if (rows.length!==1) return null;
    const price=number(rows[0][key==="stopLoss"?"stopPrice":"price"]);
    return positive(price)?price:null;
  }
  return {positionId:id,qty,entry,sl:protection("stopLoss"),tp:protection("takeProfit")};
}

// Private, single-use transport. All imports that can touch a credential are deferred until permission.
function flowPort(admin: GoldAdmin): GoldBroker {
  let session: {api:typeof import("../flow/tradelocker"); args:[TLEnv,string,string,string]; config:Row} | undefined;
  return {
    async inspect(a) {
      const {memberId,accountId,connectionId,accNum,env}=a;
      const [login,account,link]=await Promise.all([
        admin.from("flow_broker_connections").select("id").eq("id",connectionId).eq("user_id",memberId)
          .eq("environment",env).eq("status","connected").eq("broker","tradelocker").maybeSingle(),
        admin.from("flow_broker_accounts").select("autotrade_enabled,manage_trades,kill_switch_at,permissions,acc_num")
          .eq("connection_id",connectionId).eq("user_id",memberId).eq("environment",env).eq("account_id",accountId).maybeSingle(),
        env==="live" ? admin.from("gold_live_links").select("account_id").eq("user_id",memberId).eq("account_id",accountId).maybeSingle() : null,
      ]);
      const arow=account.data;
      if (login.error || !login.data || account.error || !arow || String(arow.acc_num)!==accNum ||
          (env==="live" && (link?.error || !link?.data)) || arow.kill_switch_at ||
          arow.autotrade_enabled!==true || arow.manage_trades!==true) return null;
      const [api,{connectionToken},{can}]=await Promise.all([import("../flow/tradelocker"),import("../flow/connection"),import("../flow/permissions")]);
      if (!can(arow,"allow_entries").allowed || !can(arow,"allow_close").allowed || !can(arow,"allow_stop_move").allowed) return null;
      const auth=await connectionToken(connectionId);
      if (!auth.ok || auth.env!==env) return null;
      const args:[TLEnv,string,string,string]=[env,auth.token,accNum,accountId];
      const [accts,list,settings]=await Promise.all([api.listAccounts(env,auth.token),
        api.listInstruments(...args),api.getConfig(env,auth.token,accNum)]);
      const matches=read(accts).filter(x=>x.accountId===accountId);
      if (matches.length!==1 || matches[0].accNum!==accNum || matches[0].currency!=="USD") return null;
      const gold=read(list).filter(x=>/^XAU\/?USD$/i.test(x.brokerSymbol));
      if (gold.length!==1 || api.brokerResponseError(read(settings))) return null;
      const {tradableInstrumentId:instrumentId,routeId,infoRouteId:infoId,raw}=gold[0];
      const routes=row(raw).routes;
      const route=(type:string,id:string)=>Array.isArray(routes) && routes.some(r=>row(r).type===type && String(row(r).id)===id);
      if (!numericId(instrumentId) || !numericId(infoId) || !numericId(routeId) || routeId===infoId ||
        !route("INFO",infoId) || !route("TRADE",routeId)) return null;
      const config=body(read(settings)), asOf=Date.now();
      const [details,state,positions,orders,quote]=await Promise.all([
        api.getInstrumentDetails(env,auth.token,accNum,instrumentId,infoId),api.getAccountState(...args),
        api.listPositions(...args),api.listOrders(...args),api.getQuote(env,auth.token,accNum,instrumentId,infoId)]);
      if (read(positions).length!==0 || read(orders).length!==0 || api.brokerResponseError(read(state))) return null;
      const d=body(read(details)), accountState=body(read(state)), q=read(quote);
      const st=decode(config,"accountDetailsConfig",accountState.accountDetailsData ?? accountState);
      if (number(st.positionsCount)!==0 || d.quotingCurrency!=="USD" || d.symbolStatus!=="FULLY_OPEN" ||
        d.name!==gold[0].brokerSymbol || d.type==="SPREADBET" || !positive(q.ask) || !positive(q.bid)) return null;
      const tick=Array.isArray(d.tickSize) && d.tickSize.length===1 ? number(row(d.tickSize[0]).tickSize) : number(d.tickSize);
      const units=number(d.lotSize);
      if ((d.contractSize!=null && number(d.contractSize)!==units) || (d.tickValue!=null &&
         (!positive(number(d.tickValue)) || Math.abs(number(d.tickValue)-tick*units)>1e-8))) return null;
      session={api,args,config};
      return {instrumentId,routeId,infoId,units,tick,asOf,leverage:number(d.leverage),lotStep:number(d.lotStep),
        minLot:number(d.minLot),maxLot:number(d.maxLot),equity:number(st.projectedBalance ?? st.equity),
        freeMargin:number(st.availableFunds ?? st.freeMargin),ask:q.ask,bid:q.bid};
    },
    async place(i) {
      if (!session || Date.now()>=i.notAfterMs) throw new Error("invalid_session");
      const {api,args:[env,token]}=session;
      const {positionId,orderId}=read(await api.createOrder(env,token,protectedOrder(i)));
      return {positionId,orderId};
    },
    async confirm(i,receipt) {
      if (!session) return null;
      const {api,args,config}=session;
      const [p,o,h]=await Promise.all([api.listPositions(...args),api.listOrders(...args),
        receipt.positionId ? null : api.listOrdersHistory(...args)]);
      return matchGoldFill(i,receipt,config,read(p),read(o),h?read(h):[]);
    },
  };
}

/** No default ledger. Do not wire to a route or worker without independently deployed recovery. */
export function executeGoldTradeLockerOnce(account: GoldAccount, signal: ExecutionSignal, ledger: GoldLedger, admin: GoldAdmin) {
  return executeGoldOnce(account,signal,ledger,flowPort(admin));
}
