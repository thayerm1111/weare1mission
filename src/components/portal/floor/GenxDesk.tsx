"use client";

import { ToolWalkthrough } from "@/components/om/ToolWalkthrough";

import { useState, useEffect, useCallback } from "react";
import { Gem, Loader2, ChevronDown } from "lucide-react";
import { CREDIT_COST } from "@/lib/creditConfig";
import { GenxFlow, ConfirmHelp } from "./GenxFlow";
import { useNextShell } from "@/components/om/shell";
import { GenxHome, type GenxRead } from "@/components/om/genx/GenxHome";
import { atlasGenxResult, GENX_UPDATED_EVENT } from "@/lib/atlas/signals";
import { SendToLiveButton } from "@/components/stream/SendToLiveButton";
import { genxStreamDraft } from "@/lib/stream-tool-drafts";

/**
 * GENX — flagship XAUUSD (Gold) decision engine, desktop portal edition.
 * Calls the SAME /api/genx endpoint the mobile app uses; every number is the
 * deterministic engine's, the AI writes only the market story. Dark-gold card so
 * GENX keeps its flagship identity inside the light portal.
 */
type Candle = { t: string; o: number; h: number; l: number; c: number };
type PathPt = { label: string; price: number | null; kind: string };
type Genx = {
  symbol: string; mode: string; market_regime: string;
  directional_bias: string; action: string; lifecycle: string;
  confidence_score: number;
  entry: number | null; entry_low: number | null; entry_high: number | null;
  stop_loss: number | null; tp1: number | null; tp2: number | null; tp3: number | null;
  stop_pips: number | null; tp1_pips: number | null; tp2_pips: number | null; tp3_pips: number | null;
  closest_support: number | null; closest_resistance: number | null; room_to_target_pips: number | null;
  market_structure: string; momentum: string; volatility: string;
  buyer_control: number; seller_control: number;
  bull_case_score: number; bear_case_score: number;
  expected_hold_minutes: [number, number];
  session: string; data_status: string; trigger_tf: string; context_tf: string;
  market_story: string[]; trade_reasoning: string[]; risk_factors: string[];
  invalidation_reason: string; trigger_condition: string; setup_type: string; engine_state: string;
  projected_path: PathPt[]; invalidation_price: number | null;
  scalp?: {
    side: "buy" | "sell"; entry: number | null; stop: number | null; target: number | null;
    target_pips: number | null; risk_pips: number | null; rr: number | null; reason: string;
  } | null;
};
type Resp = { ok?: boolean; signal_id?: string | null; price?: number; data_status?: string; asOf?: string; genx?: Genx; candles?: Candle[]; candles_tf?: string; error?: string; detail?: string; notConfigured?: string; balance?: number };

const MODES = [
  { id: "quick", label: "Quick", sub: "30–80 pips" },
  { id: "intraday", label: "Intraday", sub: "2–6 hrs" },
  { id: "swing", label: "Swing", sub: "Hours–days" },
] as const;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function actionLabel(a: string): string {
  switch (a) {
    case "BUY_NOW": return "BUY NOW";
    case "SELL_NOW": return "SELL NOW";
    case "BUY_LIMIT": return "BUY · LIMIT";
    case "SELL_LIMIT": return "SELL · LIMIT";
    case "BUY_STOP": return "BUY · STOP";
    case "SELL_STOP": return "SELL · STOP";
    case "WAIT_FOR_BUY_TRIGGER": return "WAIT · BUY SETUP";
    case "WAIT_FOR_SELL_TRIGGER": return "WAIT · SELL SETUP";
    default: return "WAIT";
  }
}
const confLabel = (c: number) => (c >= 74 ? "Strong" : c >= 62 ? "Building" : c >= 50 ? "Forming" : "Weak");
const sideOf = (a: string): "buy" | "sell" | "wait" =>
  a.startsWith("BUY") ? "buy" : a.startsWith("SELL") ? "sell" : a.includes("BUY") ? "buy" : a.includes("SELL") ? "sell" : "wait";
const fmtHold = (m: [number, number]) => {
  const f = (x: number) => (x >= 60 ? `${Math.round(x / 60)}h` : `${x}m`);
  return `${f(m[0])}–${f(m[1])}`;
};

/* ---------- projection chart ---------- */
/** Spread out label Y-positions so near-equal ones don't overlap. Order-preserving. */
function declutterY(ys: number[], minGap: number, top: number, bottom: number): number[] {
  const out = ys.slice();
  const order = ys.map((_, i) => i).sort((a, b) => ys[a] - ys[b]);
  let prev = -Infinity;
  for (const i of order) { const v = Math.max(ys[i], prev + minGap); out[i] = v; prev = v; }
  const last = order[order.length - 1];
  const over = out[last] - bottom;
  if (over > 0) for (const i of order) out[i] -= over;
  const first = order[0];
  const under = top - out[first];
  if (under > 0) for (const i of order) out[i] += under;
  return out;
}

function GenxChart({ candles, g }: { candles: Candle[]; g: Genx }) {
  const cs = (candles || []).filter((c) => num(c.o) != null && num(c.h) != null && num(c.l) != null && num(c.c) != null).slice(-40);
  const path = (g.projected_path || []).filter((p) => num(p.price) != null) as { label: string; price: number; kind: string }[];
  if (cs.length < 4 && path.length < 2) return null;

  // Layout: candles + projection live in the plot; price labels get their own
  // right-hand gutter so they can never collide with the candles or each other.
  // Taller, near-square aspect so it fills a phone screen and reads clearly.
  const W = 480, H = 372, padY = 20, padL = 10, gutterW = 78;
  const plotR = W - gutterW;
  const splitX = Math.round(padL + (plotR - padL) * 0.58);

  const levelsRaw = [
    { label: "R", price: num(g.closest_resistance), color: "#ff8fa0" },
    { label: "TP2", price: num(g.tp2), color: "#34d99a" },
    { label: "TP1", price: num(g.tp1), color: "#2ee88f" },
    { label: "Entry", price: num(g.entry), color: "#ffc24b" },
    { label: "S", price: num(g.closest_support), color: "#7fe6b5" },
    { label: "Stop", price: num(g.stop_loss), color: "#ff5d6c" },
  ].filter((l): l is { label: string; price: number; color: string } => l.price != null);

  const allPrices = [...cs.flatMap((c) => [c.h, c.l]), ...path.map((p) => p.price), ...levelsRaw.map((l) => l.price)];
  const min = Math.min(...allPrices), max = Math.max(...allPrices);
  const pad = ((max - min) || 1) * 0.06;
  const lo = min - pad, hi = max + pad, sp = (hi - lo) || 1;
  const y = (p: number) => padY + (1 - (p - lo) / sp) * (H - padY * 2);

  const n = cs.length;
  const cw = n ? (splitX - padL - 6) / n : 8;
  const bodyW = Math.max(2, Math.min(9, cw * 0.62));

  const pxs = path.length;
  const projX = (i: number) => splitX + (pxs > 1 ? (i / (pxs - 1)) * (plotR - splitX - 6) : 0);
  const projColor = g.directional_bias === "bullish" ? "#2ee88f" : g.directional_bias === "bearish" ? "#ff5d6c" : "#ffc24b";
  const poly = path.map((p, i) => `${projX(i).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");

  const labelY = declutterY(levelsRaw.map((l) => y(l.price)), 13, padY + 4, H - padY);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-4 w-full" style={{ minHeight: 280, maxHeight: 380 }} preserveAspectRatio="xMidYMid meet" role="img" aria-label="GENX price chart with projected path">
      {/* level lines (plot only) + decluttered labels in the right gutter */}
      {levelsRaw.map((l, i) => (
        <g key={`lv${i}`}>
          <line x1={padL} x2={plotR} y1={y(l.price)} y2={y(l.price)} stroke={l.color} strokeWidth={1} strokeDasharray="2 6" opacity={0.22} />
          <line x1={plotR} x2={plotR + 7} y1={y(l.price)} y2={labelY[i]} stroke={l.color} strokeWidth={1} opacity={0.32} />
          <circle cx={plotR + 9} cy={labelY[i]} r={2} fill={l.color} />
          <text x={plotR + 14} y={labelY[i] + 3.2} fill={l.color} fontSize={9.5} opacity={0.95}>{l.label} {l.price}</text>
        </g>
      ))}
      {/* candles */}
      {cs.map((c, i) => {
        const x = padL + 2 + i * cw + cw / 2;
        const up = c.c >= c.o;
        const col = up ? "#2ee88f" : "#ff5d6c";
        const yo = y(c.o), yc = y(c.c);
        return (
          <g key={i}>
            <line x1={x} x2={x} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={1} opacity={0.55} />
            <rect x={x - bodyW / 2} y={Math.min(yo, yc)} width={bodyW} height={Math.max(1, Math.abs(yc - yo))} rx={0.5} fill={col} opacity={0.9} />
          </g>
        );
      })}
      {/* now / split marker */}
      <line x1={splitX} x2={splitX} y1={padY} y2={H - padY} stroke="#ffffff" strokeWidth={1} strokeDasharray="2 6" opacity={0.1} />
      {/* projection */}
      {path.length > 1 && <polyline points={poly} fill="none" stroke={projColor} strokeWidth={2} strokeDasharray="5 4" opacity={0.9} />}
      {path.map((p, i) => {
        const px = projX(i), py = y(p.price);
        const anchor: "start" | "middle" | "end" = i === 0 ? "start" : i === path.length - 1 ? "end" : "middle";
        const tx = i === 0 ? px + 4 : i === path.length - 1 ? px - 2 : px;
        return (
          <g key={`p${i}`}>
            <circle cx={px} cy={py} r={3} fill={projColor} />
            <text x={tx} y={py - 9} fill={projColor} fontSize={9} textAnchor={anchor} opacity={0.95}>{p.label}</text>
          </g>
        );
      })}
      <text x={splitX + 4} y={H - 6} fill={projColor} fontSize={8.5} opacity={0.55}>Projected path →</text>
    </svg>
  );
}

/* ---------- LIVE entry confirmation ----------
   The unmistakable "is it time to enter yet?" banner. It polls the free
   /api/genx/confirm check (real closed candles) and tells the member plainly:
   WAIT → AT THE ZONE → ✅ ENTER, or ❌ INVALID. No more eyeballing candles.
   It takes a plain SetupLevels object, so the SAME banner powers both the
   current signal AND each saved/tracked setup. */
type ConfirmState = { state: string; detail?: string; enter?: number | null };
type SetupLevels = {
  side: "buy" | "sell"; action: string; mode: string;
  entry: number | null; entryLow: number | null; entryHigh: number | null;
  watch: number | null; invalidation: number | null; stop: number | null;
  tp1: number | null; triggerTf?: string;
};
function setupFromGenx(g: Genx): SetupLevels {
  const side: "buy" | "sell" = g.action.includes("SELL") ? "sell" : "buy";
  return {
    side, action: g.action, mode: g.mode,
    entry: g.entry, entryLow: g.entry_low, entryHigh: g.entry_high,
    watch: side === "sell" ? (g.closest_resistance ?? g.entry) : (g.closest_support ?? g.entry),
    invalidation: g.invalidation_price ?? g.stop_loss, stop: g.stop_loss, tp1: g.tp1,
    triggerTf: g.trigger_tf,
  };
}

// One line in the member's play history (/api/genx/history).
type PlayRow = { id: string; at: string; mode: string | null; action: string | null; direction: string | null; confidence: number | null; entry: number | null; entryLow: number | null; entryHigh: number | null; stop: number | null; tp1: number | null; setup: string | null };

// A saved setup the member wants to return to later.
type Tracked = SetupLevels & { id: string; savedAt: number; tp2: number | null; label: string };
const TRACK_KEY = "genx-tracked-v1";
function agoShort(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

function LiveConfirm({ setup }: { setup: SetupLevels }) {
  const next = useNextShell();
  const isWait = setup.action.includes("WAIT") || setup.action.includes("LIMIT");
  const side = setup.side;
  const [st, setSt] = useState<ConfirmState | null>(null);
  const [loading, setLoading] = useState(false);

  const check = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/genx/confirm", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          side,
          entryLow: setup.entryLow ?? setup.entry,
          entryHigh: setup.entryHigh ?? setup.entry,
          watch: setup.watch ?? setup.entry,
          invalidation: setup.invalidation ?? setup.stop,
          mode: setup.mode,
        }),
      });
      const d = await r.json();
      if (d && d.state) setSt(d as ConfirmState);
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, [setup, side]);

  useEffect(() => {
    if (!isWait) return;
    void check();
    const id = setInterval(() => {
      setSt((cur) => {
        // Stop hammering the feed once the call is decided; keep the manual ↻.
        if (cur && (cur.state === "CONFIRMED" || cur.state === "INVALIDATED")) return cur;
        void check();
        return cur;
      });
    }, 30000);
    return () => clearInterval(id);
  }, [isWait, check]);

  if (!isWait) return null;
  const state = st?.state ?? "LOADING";
  // The new shell: the same check and the same answer, in the platform's words — no emoji, nothing pulsing.
  if (next) {
    const T: Record<string, string> = {
      LOADING: "Checking the market…", BUSY: "The feed is busy — checking again", NO_DATA: "Waiting for data…",
      WAIT: "Not time to enter yet", AT_ZONE: "At the zone — waiting for the candle to close",
      CONFIRMED: side === "sell" ? "Confirmed — the sell is live" : "Confirmed — the buy is live",
      INVALIDATED: "Invalid — do not take this setup",
    };
    return (
      <div className="om-confirm-line" data-state={state}>
        <div className="om-confirm-line-top">
          <b>{T[state] ?? T.NO_DATA}</b>
          <button type="button" className="om-btn-quiet" onClick={() => void check()} disabled={loading}>{loading ? "Checking…" : "Check"}</button>
        </div>
        {st?.detail && <p className="om-label">{st.detail}</p>}
        {state === "CONFIRMED" && st?.enter != null && <p className="om-num" data-no-i18n translate="no">{side === "sell" ? "Sell" : "Buy"} now around {st.enter} · stop {setup.stop} · target {setup.tp1}</p>}
        <p className="om-faint om-flow-small">Reads closed {setup.triggerTf || "trigger"} candles and checks again every 30 seconds.</p>
      </div>
    );
  }
  const S: Record<string, { bg: string; bd: string; fg: string; icon: string; title: string }> = {
    LOADING: { bg: "rgba(255,255,255,0.04)", bd: "rgba(255,255,255,0.12)", fg: "#8b94a7", icon: "…", title: "Checking the market…" },
    BUSY: { bg: "rgba(255,255,255,0.04)", bd: "rgba(255,255,255,0.12)", fg: "#8b94a7", icon: "…", title: "Feed busy — retrying…" },
    NO_DATA: { bg: "rgba(255,255,255,0.04)", bd: "rgba(255,255,255,0.12)", fg: "#8b94a7", icon: "…", title: "Waiting for data…" },
    WAIT: { bg: "rgba(255,194,75,0.08)", bd: "rgba(255,194,75,0.4)", fg: "#ffc24b", icon: "⏳", title: "WAIT — not time to enter yet" },
    AT_ZONE: { bg: "rgba(96,165,250,0.09)", bd: "rgba(96,165,250,0.45)", fg: "#7db6ff", icon: "👀", title: "AT THE ZONE — hold for the close" },
    CONFIRMED: { bg: "rgba(46,232,143,0.13)", bd: "rgba(46,232,143,0.6)", fg: "#2ee88f", icon: "✅", title: side === "sell" ? "CONFIRMED — SELL IS LIVE" : "CONFIRMED — BUY IS LIVE" },
    INVALIDATED: { bg: "rgba(255,93,108,0.1)", bd: "rgba(255,93,108,0.55)", fg: "#ff5d6c", icon: "❌", title: "INVALID — do not take this setup" },
  };
  const s = S[state] ?? S.NO_DATA;
  return (
    <div className={`mt-3 rounded-xl border px-3.5 py-3 ${state === "CONFIRMED" ? "animate-pulse" : ""}`} style={{ background: s.bg, borderColor: s.bd }}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-extrabold uppercase tracking-[0.06em]" style={{ color: s.fg }}>{s.icon} {s.title}</span>
        <button onClick={() => void check()} disabled={loading}
          className="flex-shrink-0 text-[10px] font-semibold uppercase tracking-wide text-white/40 transition hover:text-white/70 disabled:opacity-50">
          {loading ? "…" : "↻ Check"}
        </button>
      </div>
      {st?.detail && <p className="mt-1 text-[12px] leading-relaxed text-white/70">{st.detail}</p>}
      {state === "CONFIRMED" && st?.enter != null && (
        <p className="mt-1.5 text-[12.5px] font-bold" style={{ color: s.fg }}>
          {side === "sell" ? "SELL" : "BUY"} now ≈ {st.enter} · stop {setup.stop} · TP1 {setup.tp1}
        </p>
      )}
      <p className="mt-1 text-[10px] text-white/30">Reads closed {setup.triggerTf || "trigger"} candles · auto-updates every 30s · educational, not financial advice.</p>
    </div>
  );
}

/* One saved setup you can return to — its own live confirmation keeps running. */
function TrackedRow({ t, onRemove }: { t: Tracked; onRemove: () => void }) {
  const c = t.side === "sell" ? "#ff5d6c" : "#2ee88f";
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-bold" style={{ color: c }}>{t.label}</p>
          <p className="mt-0.5 text-[10px] text-white/40">
            {(t.mode || "").toUpperCase()} · stop {t.stop} · TP1 {t.tp1}{t.tp2 != null ? ` · TP2 ${t.tp2}` : ""} · saved {agoShort(t.savedAt)}
          </p>
        </div>
        <button onClick={onRemove} aria-label="Stop tracking" className="flex-shrink-0 rounded-md px-1.5 py-0.5 text-[13px] text-white/35 transition hover:bg-white/5 hover:text-white/70">✕</button>
      </div>
      <LiveConfirm setup={t} />
    </div>
  );
}

/* ---------- level tile ---------- */
function LTile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
      <p className="text-[10px] uppercase tracking-wide text-white/40">{label}</p>
      <p className={`mt-0.5 text-lg font-bold ${tone || "text-white"}`}>{value}</p>
      {sub && <p className="text-[11px] text-white/45">{sub}</p>}
    </div>
  );
}

export function GenxDesk() {
  const next = useNextShell();
  const [mode, setMode] = useState<string>("quick");
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<Resp | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const [tracked, setTracked] = useState<Tracked[]>([]);
  // PLAY HISTORY (owner 09-17): every read a member runs is kept — they can reopen the exact readout
  // they traded from, even after re-analyzing.
  const [plays, setPlays] = useState<PlayRow[]>([]);
  const [showPlays, setShowPlays] = useState(false);
  const [replay, setReplay] = useState<{ at: string; mode: string | null } | null>(null);
  const loadPlays = useCallback(async () => {
    try { const r = await fetch("/api/genx/history", { cache: "no-store" }); const d = await r.json(); if (Array.isArray(d.plays)) setPlays(d.plays as PlayRow[]); } catch { /* ignore */ }
  }, []);
  useEffect(() => { void loadPlays(); }, [loadPlays]);
  useEffect(() => {
    const generated = (event: Event) => {
      const read = atlasGenxResult((event as CustomEvent<{ read?: unknown }>).detail?.read);
      if (!read) return;
      setRes(read as unknown as Resp); setReplay(null); setErr("");
      if (["quick", "intraday", "swing"].includes(read.mode)) setMode(read.mode);
      void loadPlays();
    };
    window.addEventListener(GENX_UPDATED_EVENT, generated);
    return () => window.removeEventListener(GENX_UPDATED_EVENT, generated);
  }, [loadPlays]);
  async function openPlay(id: string) {
    try {
      const r = await fetch(`/api/genx/history?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      const d = await r.json();
      if (d?.play?.genx) {
        setRes({ ok: true, signal_id: d.play.id, genx: d.play.genx as Genx, price: d.play.price ?? undefined, data_status: d.play.data_status ?? undefined, asOf: d.play.asOf,
          candles: Array.isArray(d.play.candles) ? d.play.candles : [], candles_tf: typeof d.play.candles_tf === "string" ? d.play.candles_tf : undefined });
        if (["quick", "intraday", "swing"].includes(d.play.mode)) setMode(d.play.mode);
        setReplay({ at: d.play.at, mode: d.play.mode ?? null });
        setErr(""); setShowPlays(false);
        try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  // A saved read opens as itself. The address never starts another paid analysis.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search), id = query.get("read");
    if (!id) return;
    void openPlay(id);
    query.delete("read");
    const rest = query.toString();
    window.history.replaceState({}, "", window.location.pathname + (rest ? "?" + rest : ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tracked setups: localStorage for instant render, then the account (synced
  // across the member's phone + computer) as the source of truth.
  useEffect(() => {
    try { const raw = localStorage.getItem(TRACK_KEY); if (raw) setTracked(JSON.parse(raw)); } catch { /* ignore */ }
    (async () => {
      try {
        const r = await fetch("/api/genx/tracked", { cache: "no-store" });
        const d = await r.json();
        if (Array.isArray(d.tracked)) {
          setTracked(d.tracked as Tracked[]);
          try { localStorage.setItem(TRACK_KEY, JSON.stringify(d.tracked)); } catch { /* ignore */ }
        }
      } catch { /* offline — keep the local cache */ }
    })();
  }, []);
  const persist = useCallback((next: Tracked[]) => {
    setTracked(next);
    try { localStorage.setItem(TRACK_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }, []);

  async function analyze() {
    setLoading(true); setErr("");
    try {
      const r = await fetch("/api/genx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode }) });
      const d: Resp = await r.json();
      if (d.notConfigured) { setErr("Gold market data isn’t configured on the server yet."); setRes(null); }
      else if (d.error === "insufficient_credits") { setErr(`Not enough credits to run GENX${typeof d.balance === "number" ? ` (balance ${d.balance})` : ""}.`); setRes(null); try { window.dispatchEvent(new Event("open-credits-flyer")); } catch { /* ignore */ } }
      else if (!r.ok || !d.ok) { setErr(d.detail || d.error || "GENX couldn’t read Gold right now — try again shortly."); setRes(null); }
      else { setRes(d); setReplay(null); void loadPlays(); }
    } catch { setErr("Couldn’t reach the server."); }
    finally { setLoading(false); }
  }

  const g = res?.genx;
  const side = g ? sideOf(g.action) : "wait";
  const hasPlan = g ? num(g.entry) != null && num(g.stop_loss) != null : false;
  const cardTone = side === "buy" ? "border-emerald-400/30" : side === "sell" ? "border-red-400/30" : "border-amber-400/30";
  const actTone = side === "buy" ? "text-emerald-400" : side === "sell" ? "text-red-400" : "text-amber-300";

  const trackKey = (s: { side: string; entryLow: number | null; entryHigh: number | null }) => `${s.side}|${s.entryLow}|${s.entryHigh}`;
  const isTracked = !!g && tracked.some((t) => trackKey(t) === trackKey(setupFromGenx(g)));
  function trackCurrent() {
    if (!g) return;
    const base = setupFromGenx(g);
    const label = `${base.side === "sell" ? "SELL" : "BUY"} ${g.entry_low != null && g.entry_high != null ? `${g.entry_low}–${g.entry_high}` : g.entry}`;
    const t: Tracked = { ...base, id: String(Date.now()), savedAt: Date.now(), tp2: g.tp2, label };
    persist([t, ...tracked.filter((x) => trackKey(x) !== trackKey(t))].slice(0, 8));
    fetch("/api/genx/tracked", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tracked: t }) }).catch(() => { /* offline; local cache holds it */ });
  }
  function untrack(id: string) {
    persist(tracked.filter((x) => x.id !== id));
    fetch(`/api/genx/tracked?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => { /* ignore */ });
  }
  const homeSetupOf = useCallback((read: GenxRead) => setupFromGenx(read as Genx), []);
  const shareDraft = genxStreamDraft(g, { symbol: "XAUUSD", generatedAt: res?.asOf ?? replay?.at });
  const shareSaved = !!g && !!res?.signal_id && res.data_status === "live" && /^(BUY|SELL)_(NOW|LIMIT)$/.test(g.action);

  // THE NEW SHELL (owner 11-20 brief §8): the same state and the same handlers, drawn as a gold workstation.
  if (next) {
    return (
      <GenxHome
        mode={mode} setMode={setMode} analyze={() => void analyze()} loading={loading} err={err}
        read={g ?? null} readCandles={res?.candles} readInterval={res?.candles_tf} readPrice={res?.price ?? null} readLive={res?.data_status === "live"} readAt={res?.asOf ?? null}
        readId={res?.signal_id}
        saved={replay} backToCurrent={() => { setRes(null); setReplay(null); setErr(""); }}
        plays={plays} openPlay={(id) => void openPlay(id)}
        tracked={tracked} isTracked={isTracked} hasPlan={hasPlan} track={trackCurrent} untrack={untrack}
        Confirm={LiveConfirm} setupOf={homeSetupOf}
      />
    );
  }

  return (
    <div className="rounded-2xl border border-amber-400/20 bg-[#0b0d14] p-5 text-white sm:p-6" style={{ backgroundImage: "radial-gradient(120% 80% at 0% 0%, rgba(255,194,75,0.06), transparent 60%)" }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-amber-300/80"><Gem className="h-3.5 w-3.5" /> Flagship · Gold intelligence engine</p>
          <h1 className="mt-1 bg-gradient-to-r from-amber-200 via-amber-400 to-amber-200 bg-clip-text font-serif text-4xl font-black tracking-tight text-transparent">GENX</h1>
          <p className="mt-1 text-sm text-white/50">Ask one question — “what should I do on Gold right now?” — and get a straight answer with the plan behind it.</p>
          <ToolWalkthrough tool="genx" />
        </div>
        {res?.price != null && (
          <div className="text-right">
            <p className="text-2xl font-bold tabular-nums">${res.price}</p>
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${res.data_status === "live" ? "bg-emerald-400/15 text-emerald-300" : "bg-white/10 text-white/50"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${res.data_status === "live" ? "bg-emerald-400" : "bg-white/40"}`} /> {res.data_status === "live" ? "LIVE" : "REFERENCE"}
            </span>
          </div>
        )}
      </div>

      {/* mode selector */}
      <div className="mt-5 grid grid-cols-3 gap-2">
        {MODES.map((m) => (
          <button key={m.id} onClick={() => setMode(m.id)} className={`rounded-xl border px-3 py-2.5 text-center transition-colors ${mode === m.id ? "border-amber-400/50 bg-amber-400/[0.1]" : "border-white/10 bg-white/[0.02] hover:border-white/25"}`}>
            <p className="text-sm font-bold text-white">{m.label}</p>
            <p className="text-[11px] text-white/45">{m.sub}</p>
          </button>
        ))}
      </div>

      <button onClick={analyze} disabled={loading} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-300 to-amber-500 px-4 py-3 text-sm font-bold text-[#1a1204] transition hover:from-amber-200 hover:to-amber-400 disabled:opacity-60">
        {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Analyzing Gold…</> : res ? "Re-analyze Gold" : "Analyze Gold now"}
      </button>
      <p className="mt-1.5 text-center text-[11px] text-white/40">{CREDIT_COST.genx} credits per read · free on the FLOW Pass</p>
      {loading && <p className="mt-2 text-center text-xs text-white/40">◆ Reading live Gold — structure, momentum, levels, liquidity…</p>}
      {err && <div className="mt-4 rounded-xl border border-red-500/25 bg-red-500/[0.07] px-4 py-3 text-sm text-red-300">{err}</div>}

      <div className="mt-3">
        <button onClick={() => { setShowPlays((v) => !v); if (!plays.length) void loadPlays(); }}
          className="w-full rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2 text-[12px] font-bold text-white/60 transition hover:border-white/25">
          🕘 Your past plays{plays.length ? ` (${plays.length})` : ""} {showPlays ? "▴" : "▾"}
        </button>
        {showPlays && (
          <div className="mt-2 space-y-1.5 rounded-2xl border border-white/10 bg-white/[0.02] p-2.5">
            {plays.length === 0 && <p className="px-1 py-2 text-[11px] text-white/35">No reads yet — every GENX analysis you run is kept here.</p>}
            {plays.map((p) => (
              <button key={p.id} onClick={() => void openPlay(p.id)}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2 text-left transition hover:border-amber-400/40">
                <span className="min-w-0">
                  <span className="block text-[12px] font-bold" style={{ color: p.direction === "bearish" ? "#ff5d6c" : p.direction === "bullish" ? "#2ee88f" : "#f5c451" }}>{p.action || "READ"}</span>
                  <span className="block text-[10px] text-white/40">{(p.mode || "").toUpperCase()} · {p.entryLow != null && p.entryHigh != null ? `${p.entryLow}–${p.entryHigh}` : p.entry ?? "—"} · stop {p.stop ?? "—"} · TP1 {p.tp1 ?? "—"}</span>
                </span>
                <span className="flex-shrink-0 text-right text-[10px] text-white/35">{p.confidence != null ? `${p.confidence}/100` : ""}<br />{agoShort(Date.parse(p.at))}</span>
              </button>
            ))}
            <p className="px-1 pt-1 text-[10px] leading-relaxed text-white/30">Opening one shows that analysis exactly as it was written — the levels are frozen at the time of the read, not updated to the current market.</p>
          </div>
        )}
      </div>

      {replay && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.07] px-3 py-2">
          <p className="text-[11px] font-semibold text-amber-200">Saved play from {new Date(replay.at).toLocaleString()} — frozen as it was written.</p>
          <button onClick={() => { setRes(null); setReplay(null); }} className="flex-shrink-0 rounded-lg border border-amber-400/40 px-2 py-1 text-[11px] font-bold text-amber-200">Back to live</button>
        </div>
      )}

      {tracked.length > 0 && (
        <div className="mt-4 rounded-2xl border border-white/10 bg-white/[0.02] p-3.5">
          <p className="mb-2.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-white/45">
            📌 Tracked setups <span className="text-white/25">({tracked.length})</span>
          </p>
          <div className="space-y-2.5">
            {tracked.map((t) => <TrackedRow key={t.id} t={t} onRemove={() => untrack(t.id)} />)}
          </div>
          <p className="mt-2.5 text-[10px] leading-relaxed text-white/30">Saved on this device. Each keeps checking live for its own confirmation — so re-analyzing never loses the setup you were waiting on.</p>
        </div>
      )}

      {g && (
        <>
          <SendToLiveButton source="genx" sourceId={res?.signal_id}
            draft={shareSaved ? undefined : shareDraft ?? undefined} eligible={!!shareDraft} />
          <div className={`mt-5 rounded-2xl border ${cardTone} bg-white/[0.02] p-5`}>
            <p className={`text-3xl font-black tracking-tight ${actTone}`}>{actionLabel(g.action)}</p>
            <p className="mt-1 text-sm text-white/60">
              <span className="text-lg font-bold text-white">{g.confidence_score}</span><span className="text-white/40">/100</span> · {confLabel(g.confidence_score)}
            </p>
            <p className="mt-1 text-[13px] text-white/50">
              Bias: {g.directional_bias === "bullish" ? "Bullish" : g.directional_bias === "bearish" ? "Bearish" : "Neutral"} · {g.market_structure} · {g.session}
            </p>

            <LiveConfirm setup={setupFromGenx(g)} />

            {hasPlan && (g.action.includes("WAIT") || g.action.includes("LIMIT")) && (
              <button onClick={() => trackCurrent()}
                className="mt-2 w-full rounded-lg border border-white/12 bg-white/[0.03] px-3 py-2 text-[12px] font-semibold text-white/70 transition hover:bg-white/[0.07]">
                {isTracked ? "✓ Tracking this setup — you'll find it up top" : "📌 Track this setup — come back to it later"}
              </button>
            )}

            {hasPlan ? (
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <LTile label="Entry" value={g.entry_low != null && g.entry_high != null ? `${g.entry_low}–${g.entry_high}` : String(g.entry)} />
                <LTile label="Stop loss" value={String(g.stop_loss)} sub={g.stop_pips != null ? `${g.stop_pips}p` : undefined} tone="text-red-300" />
                {g.tp1 != null && <LTile label="TP1" value={String(g.tp1)} sub={g.tp1_pips != null ? `+${g.tp1_pips}p` : undefined} tone="text-emerald-300" />}
                {g.tp2 != null && <LTile label="TP2" value={String(g.tp2)} sub={g.tp2_pips != null ? `+${g.tp2_pips}p` : undefined} tone="text-emerald-300" />}
                {g.tp3 != null && <LTile label="TP3" value={String(g.tp3)} sub={g.tp3_pips != null ? `+${g.tp3_pips}p` : undefined} tone="text-emerald-300" />}
                <LTile label="Expected hold" value={fmtHold(g.expected_hold_minutes)} />
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <LTile label="Preferred" value={g.directional_bias === "bullish" ? "Bullish" : g.directional_bias === "bearish" ? "Bearish" : "Neutral"} />
                <LTile label="Support" value={g.closest_support != null ? String(g.closest_support) : "—"} tone="text-emerald-300" />
                <LTile label="Resistance" value={g.closest_resistance != null ? String(g.closest_resistance) : "—"} tone="text-red-300" />
                <LTile label="Room" value={g.room_to_target_pips != null ? `${g.room_to_target_pips}p` : "—"} />
              </div>
            )}
            {g.trigger_condition && <p className="mt-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-white/60">{g.trigger_condition}</p>}

            {/* Right-now scalp — a live 30–80 pip trade on the leg toward the main
                entry. The main signal above is unchanged; this is the bonus trade
                for the wait, only shown when the 15m flow supports it. */}
            {g.scalp && (() => {
              const s = g.scalp!;
              const sell = s.side === "sell";
              const accent = sell ? "#ff5d6c" : "#2ee88f";
              const tint = sell ? "rgba(255,93,108,0.07)" : "rgba(46,232,143,0.07)";
              const bord = sell ? "rgba(255,93,108,0.4)" : "rgba(46,232,143,0.4)";
              return (
                <div className="mt-3 rounded-xl border px-3 py-3" style={{ borderColor: bord, background: tint }}>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color: accent }}>
                      ⚡ Right-now scalp · {s.side.toUpperCase()}
                    </span>
                    <span className="rounded-full border px-2 py-0.5 text-[10px] font-bold text-white/70" style={{ borderColor: bord }}>
                      catch ~{s.target_pips}p while you wait
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg border border-white/10 bg-black/20 py-1.5">
                      <p className="text-[9px] uppercase tracking-wide text-white/40">Enter now</p>
                      <p className="text-[14px] font-bold" style={{ color: accent }}>{s.entry}</p>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-black/20 py-1.5">
                      <p className="text-[9px] uppercase tracking-wide text-white/40">Stop</p>
                      <p className="text-[14px] font-bold text-white/80">{s.stop}<span className="text-[10px] font-normal text-white/40"> · {s.risk_pips}p</span></p>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-black/20 py-1.5">
                      <p className="text-[9px] uppercase tracking-wide text-white/40">Target</p>
                      <p className="text-[14px] font-bold text-white/80">{s.target}<span className="text-[10px] font-normal text-white/40"> · {s.rr}R</span></p>
                    </div>
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-white/65">{s.reason}</p>
                  <SendToLiveButton source="genx" sourceId={res?.signal_id}
                    draft={genxStreamDraft(g, { symbol: "XAUUSD", generatedAt: res?.asOf ?? replay?.at, scalp: true }) ?? undefined}
                    eligible={!!genxStreamDraft(g, { symbol: "XAUUSD", generatedAt: res?.asOf ?? replay?.at, scalp: true })} />
                </div>
              );
            })()}
          </div>

          {/* Phones: the clean, readable projected-path chart (fills the screen),
              keeping the plain-language confirmation explainer. Desktop: the full
              Market Flow Map, which has the width for all of its detail. */}
          <div className="sm:hidden">
            {(g.action === "WAIT_FOR_BUY_TRIGGER" || g.action === "WAIT_FOR_SELL_TRIGGER") && (
              <ConfirmHelp
                sell={g.action === "WAIT_FOR_SELL_TRIGGER"}
                level={g.action === "WAIT_FOR_SELL_TRIGGER" ? (g.closest_resistance ?? g.entry) : (g.closest_support ?? g.entry)}
              />
            )}
            <GenxChart candles={res?.candles || []} g={g} />
          </div>
          <div className="hidden sm:block">
            <GenxFlow candles={res?.candles || []} g={g} price={res?.price ?? null} live={res?.data_status === "live"} />
          </div>

          {g.market_story?.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45">What GENX sees</h3>
              <div className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-white/75">
                {g.market_story.map((s, i) => <p key={i}>{s}</p>)}
              </div>
            </section>
          )}

          {g.trade_reasoning?.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-300/80">Why GENX likes it</h3>
              <ul className="mt-2 space-y-1 text-[13px] text-white/75">
                {g.trade_reasoning.map((s, i) => <li key={i} className="flex gap-2"><span className="text-amber-400">›</span>{s}</li>)}
              </ul>
            </section>
          )}

          <button onClick={() => setOpen((o) => !o)} className="mt-5 flex items-center gap-1.5 text-[12px] font-semibold text-white/50 hover:text-white/80">
            <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} /> Full breakdown
          </button>
          {open && (
            <div className="mt-3 space-y-4">
              <div className="grid grid-cols-3 gap-2.5">
                <LTile label="Structure" value={g.market_structure} />
                <LTile label="Momentum" value={g.momentum} />
                <LTile label="Volatility" value={g.volatility} />
              </div>
              <div>
                <div className="flex justify-between text-[11px] text-white/50"><span>Buyers {g.buyer_control}%</span><span>Sellers {g.seller_control}%</span></div>
                <div className="mt-1 flex h-3 overflow-hidden rounded-full bg-red-500/30">
                  <div className="h-full bg-emerald-400/70" style={{ width: `${g.buyer_control}%` }} />
                </div>
              </div>
              {g.invalidation_reason && <p className="text-[13px] text-white/60"><span className="font-semibold text-white/75">Invalidation:</span> {g.invalidation_reason}</p>}
              {g.risk_factors?.length > 0 && (
                <div>
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45">Watch for</h3>
                  <ul className="mt-1.5 space-y-1 text-[13px] text-white/70">
                    {g.risk_factors.map((s, i) => <li key={i} className="flex gap-2"><span className="text-white/30">•</span>{s}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}

          <p className="mt-5 border-t border-white/10 pt-3 text-[11px] leading-relaxed text-white/35">
            Every price, level and score is computed by GENX’s deterministic engine from live Gold data — the AI only writes the plain-English read. Educational only; not financial advice. You approve every action on your own account.
          </p>
        </>
      )}
    </div>
  );
}
