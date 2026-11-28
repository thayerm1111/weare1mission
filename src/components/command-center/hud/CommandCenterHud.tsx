"use client";
import { ProductIcon } from "@/components/om/ProductIcon";
import { MarketStory, storyDirection } from "@/components/om/simple/MarketStory";
import { useNextShell } from "@/components/om/shell";
import { useExperienceMode } from "@/components/om/experience";
import "./atlas-mobile.css";
import "./atlas-simple.css";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowDownRight, ArrowLeftRight, ArrowUpRight, BarChart3, Bell, BookOpen, ChevronDown, ChevronRight, ChevronUp, Globe2, History, Layers, LineChart, Maximize2, Menu, MessageCircle, Mic, PenLine, Radar, RefreshCw,
  Settings, SlidersHorizontal, Sparkles, Square, Target, X, Zap,
} from "lucide-react";
import { H, fmt2, LABEL, alpha } from "./theme";
import { HudPanel, LiveDot, Chip, HUD_CSS, Sparkline } from "./Hud";
import { BrainOrb, type OrbState } from "./BrainOrb";
import { voiceBus, useVoiceBus, lineOpen } from "../voiceBus";
import { GoldChart, CHART_CMD_EVENT, type ChartBar, type ChartCmd, type ChartLine, type ChartMarker, type ChartZone } from "./GoldChart";
import { explainBus, useExplain, useUserDrawings, userDrawings } from "./explainBus";
import type { RadarBlip } from "./LiquidityRadar";
import type { Live } from "../CommandCenterLive";
import BrainConsole, { VOICE_MODES, dispatchChartAction, type VoiceMode } from "../BrainConsole";
import BrokerBar from "../BrokerBar";
import TradePanel, { CallTradeSheet, UnmanagedNotice } from "../TradePanel";
import { BrainTradeCard, ProfileSheet, TradeCompleteCard, type ProfileView } from "../BrainTrade";
import VoiceSession from "../VoiceSession";
import { ToolWalkthrough } from "@/components/om/ToolWalkthrough";
import { HudTour, tourSeen } from "./HudTour";
import { ATLAS_ENTERED_EVENT, takeFloorQuestion } from "./floorAsk";
import TradeAlert from "../TradeAlert";
import RiskConsent, { type ConsentView } from "../RiskConsent";
import { useLiveFeed } from "./useLiveFeed";
import {
  CHART_ACTION_EVENT, CHART_TFS, levelIdOf, validateChartAction, type ChartTf,
} from "../../../../command-center/core/atlasContract";
import { FEED_STATUS_WORD, FEED_POLL_MS, feedAgeWords } from "../../../../command-center/core/feed";
import { COMMENTARY_MODES, COPILOT_COOLDOWNS_MS } from "../../../../command-center/core/commentary";
import { marketOpen as marketOpenAt } from "../../../../command-center/core/sessions";
import { ReadCard, type PointTarget } from "./ReadCard";
import { ScenarioCards } from "./ScenarioCards";
import { IndicatorsPanel } from "./IndicatorsPanel";
import { ContextPanel, LiquidityPanel, StructurePanel, type CtxState } from "./DeeperPanels";
import { Timeline, type TimelineRow } from "./Timeline";
import { IdeaPanel, type IdeaPrefill } from "./IdeaPanel";
import { SimplePlan } from "./SimplePlan";
import type { AtlasIdea } from "../../../../command-center/engines/idea";
import {
  FEED_TONE, LEAN_TONE, ageShort, automationOf, leanLabel, orbLabelOf, orbVoiceOf, rangeFromArg, talkStateOf, tfFromArg,
} from "./hudModel";

/**
 * COMMAND CENTER XAUUSD — THE INTELLIGENCE HUD.
 *
 * LAYER 2 ONLY. This screen visualises and explains what ATLAS has already measured; it computes no
 * market opinion that could reach a trade. Every number here arrives from /api/command-center/live (the
 * engine's snapshot, ATLAS's read and scenarios, the feed state, and the read-only `intel` block from
 * command-center/present), from /tick + Realtime (useLiveFeed: the price and its honest status), from /bars
 * (the candles the worker already fetched) or from /context (informational macro quotes). Where the engine has
 * no measurement — probabilities, order flow — the screen says so rather than inventing one.
 *
 * THE LAYOUT (ATLAS integration, owner 11-11). A compact strip across the top (the price, whose it is, how
 * fresh the quote and the analysis each are, the session, the connection). Left: ATLAS's read, timeframe
 * alignment and key levels. Centre: the chart, given most of the room, with the scenario cards beneath it and
 * the indicators folded into one line between them. Right: the voice/chat copilot. Bottom: the intelligence
 * timeline. Deeper panels (candidate liquidity zones, market structure, global context, the lean journal) live
 * in the ANALYSIS drawer. Below 1280 px the same panels stack — chart, read, scenarios, levels — and the
 * copilot becomes a sheet behind a dock fixed to the bottom of the screen, so talking never means scrolling.
 */

const TF_BTNS: { id: ChartTf; label: string }[] = CHART_TFS.map((id) => ({ id, label: id === "1d" ? "D" : id }));
const TF_MIN: Record<ChartTf, number> = { "5m": 5, "15m": 15, "1h": 60, "4h": 240, "1d": 1440 };
const NAV = ["OVERVIEW", "ANALYSIS", "SCANNERS", "STRATEGY", "BACKTEST", "ALERTS", "JOURNAL"] as const;
/** What each section is for, in a few words (owner 11-21 brief §7) — the functions behind them are unchanged. */
const NAV_PURPOSE: Record<(typeof NAV)[number], string> = {
  OVERVIEW: "Gold's briefing, the chart and the conversation",
  ANALYSIS: "The lean journal, liquidity zones, structure and global context",
  SCANNERS: "The trade watcher: the setup ATLAS wants and its trade card",
  STRATEGY: "Your trading profile: risk, which trades ATLAS may look for, what it may do",
  BACKTEST: "A recorded replay of past sessions — not the live market, and not a performance backtest",
  ALERTS: "Levels and conditions ATLAS is watching for you",
  JOURNAL: "What ATLAS said and why, with times",
};
/** The redesign preview names the recorded replay for what it is. */
const navWord = (n: (typeof NAV)[number], next: boolean) => (next && n === "BACKTEST" ? "REPLAY" : n);
/** Gold's calendar, for the timeline's closed-market lines. */
const goldOpenAt = (t: number) => marketOpenAt(t);
type Nav = typeof NAV[number];
type TalkTab = "CHAT" | "VOICE" | "ANALYSIS" | "SETTINGS";
type Drawer = null | "trade" | "analysis" | "alerts" | "journal" | "idea";
type AnalysisTab = "journal" | "liquidity" | "structure" | "context";
/** The chat's timed written read — the part of its mode that does something in the HUD console. */
const BRIEFING_CHOICES: { id: VoiceMode; label: string }[] = [
  { id: "push_to_talk", label: "Off" }, { id: "briefing_1m", label: "Every minute" }, { id: "briefing_5m", label: "Every 5 minutes" },
];
const ANALYSIS_TABS: { id: AnalysisTab; label: string }[] = [
  { id: "journal", label: "Lean journal" }, { id: "liquidity", label: "Liquidity zones" },
  { id: "structure", label: "Structure" }, { id: "context", label: "Global context" },
];

const words = (s?: string | null) => (s ? s.replace(/_/g, " ") : "—");
const cap = (s: string) => s.replace(/(^|[\s(])(\w)/g, (_, a, b) => a + b.toUpperCase());
const hhmmss = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const toneCol = (t: string) => (t === "green" ? H.green : t === "red" ? H.red : t === "gold" ? H.gold2 : t === "blue" ? H.blue : t === "cyan" ? H.cyan2 : t === "text" ? H.text : H.mut);
/** A short opening from the actual engine read. Decimal prices are not sentence breaks. */
const openingSentence = (s: string) => s.trim().split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
/** Keep the condition and its prices; the full evidence labels remain in View analysis. */
const compactCondition = (s: string) => s.replace(/\s*\([^)]*\)/g, "").trim();

function aggregate(bars: ChartBar[], minutes: number): ChartBar[] {
  const ms = minutes * 60_000, out: ChartBar[] = [];
  for (const b of bars) {
    const k = Math.floor(b.t / ms) * ms, last = out[out.length - 1];
    if (last && last.t === k) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.v = (last.v ?? 0) + (b.v ?? 0); }
    else out.push({ t: k, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out;
}

function eventKind(code: string): "price" | "structure" | "news" | "trade" {
  if (/NEWS|SESSION|MARKET_(CLOSED|OPENED)|FEED/.test(code)) return "news";
  if (/TRADE_|POSITION|PARTIAL|BREAK_EVEN|STOP_/.test(code)) return "trade";
  if (/STRUCTURE|LEVEL|BREAKOUT|RETEST|LIQUIDITY|REGIME|TIMEFRAME/.test(code)) return "structure";
  return "price";
}

/** Price of an event's level, wherever the engine put it. */
function evPrice(e: Record<string, unknown>): number | null {
  const lv = e.level as { price?: number } | null | undefined;
  const d = (e.data ?? {}) as Record<string, unknown>;
  const p = Number(lv?.price ?? d.level ?? d.price ?? NaN);
  return Number.isFinite(p) ? p : null;
}

/** A media query, read after mount (the server renders the desktop layout's markup either way). */
function useMedia(q: string): boolean {
  const [m, setM] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, [q]);
  return m;
}

/**
 * THE DESK. At 1280 px and up it is a cockpit: it fills the window and the panels share it; on a shorter
 * window the grid keeps a floor height and the root scrolls rather than silently cutting the bottom off.
 * Below 1280 px the column wrappers dissolve (display: contents) and each panel takes its place in one
 * column by `order` — chart, read, scenarios, levels, alignment, indicators — while the copilot becomes a
 * bottom sheet (the same mounted panel, moved off-screen, so a call or a conversation survives closing it).
 */
const DESK = `
.hud-grid { display:grid; gap:8px; min-width:0; }
.hud-col > *, .hud-grid > * { min-width:0; }
@media (min-width:1280px) {
  .hud-root { height:100dvh; overflow-x:hidden; overflow-y:auto; display:flex; flex-direction:column; }
  .hud-grid { grid-template-columns: minmax(284px,21%) minmax(0,1fr) minmax(318px,23%); flex:1 1 auto; min-height:600px; }
  .hud-col { min-height:0; display:flex; flex-direction:column; gap:8px; }
  .hud-left > .hud-read { flex:1 1 60%; min-height:240px; }
  .hud-left > .hud-tf { flex:0 0 auto; }
  .hud-left > .hud-levels { flex:1 1 28%; min-height:128px; }
  /* CHART FIRST (owner 11-11): the chart keeps a real height on a short window; the desk scrolls a little rather than squeeze it. */
  .hud-center > .hud-chart { flex:1 1 auto; min-height:384px; }
  .hud-center > .hud-ind { flex:0 0 auto; }
  .hud-center > .hud-scen { flex:0 0 auto; height:clamp(188px, 22vh, 210px); }
  .hud-right > .hud-talk { flex:1 1 auto; min-height:0; }
  .hud-bottom { flex:0 0 auto; height:100px; }
  .hud-bottom > * { min-height:0; height:100%; }
}
/* 1280–1535: the scenario cards are narrow, so their sentences take more lines — give them the room. */
@media (min-width:1280px) and (max-width:1535px) { .hud-center > .hud-scen { height:208px; } }
@media (max-width:1279px) {
  .hud-grid { display:flex; flex-direction:column; }
  .hud-col { display:contents; }
  .hud-chart { order:1; height:clamp(330px, 58vh, 620px); }
  .hud-read { order:2; }
  .hud-scen { order:3; }
  .hud-levels { order:4; max-height:340px; }
  .hud-tf { order:5; }
  .hud-ind { order:6; }
  .hud-root { --talk-h: min(46dvh, 430px); }
  .hud-root .hud-talk { position:fixed; left:0; right:0; bottom:0; top:auto; height:var(--talk-h); z-index:50;
    border-radius:14px 14px 0 0; transform:translateY(104%); visibility:hidden;
    transition: transform .28s cubic-bezier(.22,.9,.24,1), visibility 0s linear .28s; box-shadow: 0 -18px 50px rgba(0,0,0,0.6); }
  .hud-root .hud-talk.is-open { transform:none; visibility:visible; transition: transform .28s cubic-bezier(.22,.9,.24,1), visibility 0s, height .2s ease; }
  .hud-root .hud-talk.is-tall { height:min(86dvh, 780px); }
  /* CHART FIRST (owner 11-11): with the transcript open at its compact height the chart takes exactly the room
     above it, so the current candle, the price scale and what ATLAS is pointing at all stay in view. */
  .hud-root.talk-compact .hud-chart { height:calc(100dvh - var(--talk-h) - 8px); min-height:240px; scroll-margin-top:4px; }
  .hud-bottom .hud-timeline { max-height:320px; }
}
@media (min-width:768px) and (max-width:1279px) { .hud-root .hud-talk { left:auto; width:min(560px, 100vw); border-radius:14px 0 0 0; } }
`;

export function CommandCenterHud({ endpoint = "/api/command-center/live" }: { endpoint?: string } = {}) {
  const isReplay = endpoint.includes("replay");
  const { isSimple } = useExperienceMode();

  /* ── state — EVERY hook sits above the render, with no early return anywhere ─────────────────── */
  const [d, setD] = useState<Live | null>(null);
  /** The last /live failure. The last good read stays on screen, under a banner that says it is not updating. */
  const [err, setErr] = useState<{ msg: string; code: number | null; at: number } | null>(null);
  const [goodAt, setGoodAt] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [reloadAt, setReloadAt] = useState(0);
  const [mode, setMode] = useState<VoiceMode>("push_to_talk");
  const [tf, setTf] = useState<ChartTf>("15m");
  const [tfData, setTfData] = useState<{ tf: ChartTf; bars: ChartBar[]; at: number | null } | null>(null);
  const [overlays, setOverlays] = useState(true);
  const [liquidity, setLiquidity] = useState(true);
  const [watchLines, setWatchLines] = useState(true);
  const [talkTab, setTalkTab] = useState<TalkTab>(isReplay ? "CHAT" : "VOICE");
  const [nav, setNav] = useState<Nav>("OVERVIEW");
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [analysisTab, setAnalysisTab] = useState<AnalysisTab>("journal");
  const [callOpen, setCallOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [consent, setConsent] = useState<ConsentView | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [askSignal, setAskSignal] = useState<{ n: number; q: string } | null>(null);
  const [activity, setActivity] = useState({ busy: false, speaking: false, listening: false });
  const [ctx, setCtx] = useState<CtxState>(null);
  /** A level the member tapped: the chart marks it until they tap it again or a minute passes. */
  const [pinned, setPinned] = useState<{ price: number; label: string } | null>(null);
  const [now, setNow] = useState(0);   // 0 until mounted, so server and client render the same text
  const [flash, setFlash] = useState<"up" | "dn" | null>(null);
  const [desk, setDesk] = useState<{
    account: { equity: number | null; currency: string | null; isLive: boolean; liveAuthorized: boolean } | null;
    idempotencyKey: string | null; profile: ProfileView | null;
  }>({ account: null, idempotencyKey: null, profile: null });
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  /** Below 1280 px: the copilot sheet, and the header menu. */
  const [sheetOpen, setSheetOpen] = useState(false);
  /** The sheet at full height. It opens COMPACT, so the chart stays in view above it. */
  const [sheetTall, setSheetTall] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** The phone starts with the read and chart. Advanced panels stay mounted behind View analysis. */
  const [mobileView, setMobileView] = useState<"briefing" | "chart" | "levels">("briefing");
  const [mobileAnalysis, setMobileAnalysis] = useState(false);
  const [mobileChartTools, setMobileChartTools] = useState(false);
  const closeTalkButton = useRef<HTMLButtonElement>(null);
  const talkLauncher = useRef<HTMLElement | null>(null);
  /** The member is placing one of their own lines on the chart. */
  const [drawMode, setDrawMode] = useState(false);
  const ex = useExplain();
  const myLines = useUserDrawings();
  /** The scenario drawn on the chart (from a card, or from ATLAS). */
  const [selectedScenario, setSelectedScenario] = useState<string | null>(null);
  /** ATLAS drew on the chart while the sheet covered it: offer to show it. */
  const [chartPing, setChartPing] = useState<number | null>(null);
  const [tourOpen, setTourOpen] = useState(false);
  // In the redesign preview the way out is The Floor (owner 11-20 brief §11: "a clear Back to The Floor action").
  const toFloor = useNextShell();
  useEffect(() => {
    try {
      // The redesign preview opens on Chat — easier to find (owner 11-21 brief §7) — or on the member's own last
      // choice. Only the visible tab: nothing here touches the microphone, which starts on a tap and never on a load.
      if (toFloor && !isReplay) {
        const saved = window.localStorage.getItem("cc:talk-tab");
        setTalkTab(saved === "VOICE" || saved === "ANALYSIS" || saved === "SETTINGS" ? saved : "CHAT");
      }
    } catch { /* the portal, as before */ }
  }, [toFloor, isReplay]);
  /* GENERATE WITH ATLAS (owner 11-11). The panel mounts the first time it is asked for and then stays, so the
     last idea is still there when the drawer is reopened. `ideaRun` changes on every press of GENERATE. */
  const [ideaMounted, setIdeaMounted] = useState(false);
  const [ideaRun, setIdeaRun] = useState(0);
  /** The idea drawn on the chart (its entry, stop and targets), until hidden or replaced. */
  const [shownIdea, setShownIdea] = useState<AtlasIdea | null>(null);
  /** ATLAS's numbers for the order ticket, when an idea is the member's own call. */
  const [ticket, setTicket] = useState<IdeaPrefill | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);
  const chartPanelRef = useRef<HTMLDivElement | null>(null);
  const lastPrice = useRef<number | null>(null);
  const wasOnCall = useRef(false);

  const stacked = useMedia("(max-width: 1279px)");
  // The price and its honest status: streamed ticks (Realtime) or the /tick poll, with the /live answer's feed
  // folded in when it carries a fresher price. The replay is DEMO and fetches nothing.
  const lf = useLiveFeed({ enabled: !isReplay, demo: isReplay, serverFeed: d?.feed ?? null });
  const vb = useVoiceBus();

  // Read by event handlers without re-subscribing them on every render.
  const levelsRef = useRef<Live["levels"]>([]);
  levelsRef.current = d?.levels ?? [];
  const scenariosRef = useRef<NonNullable<Live["scenarios"]>>([]);
  scenariosRef.current = d?.scenarios ?? [];
  const stackedRef = useRef(stacked);
  stackedRef.current = stacked;
  const sheetOpenRef = useRef(sheetOpen);
  sheetOpenRef.current = sheetOpen;
  const tfRef = useRef(tf);
  tfRef.current = tf;

  /* ── data ─────────────────────────────────────────────────────────────── */
  useEffect(() => { setNow(Date.now()); const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  useEffect(() => { if (!pinned) return; const t = setTimeout(() => setPinned(null), 60_000); return () => clearTimeout(t); }, [pinned]);
  // Guided walkthrough: opens by itself the first time this browser sees the desk, and from GUIDE any time.
  useEffect(() => { if (!isReplay && !tourSeen()) { const t = setTimeout(() => setTourOpen(true), 1800); return () => clearTimeout(t); } }, [isReplay]);

  useEffect(() => {
    if (isReplay) return;
    let alive = true;
    fetch("/api/command-center/consent", { cache: "no-store" }).then((r) => r.json()).then((j) => { if (alive) setConsent(j.consent ?? null); }).catch(() => {});
    return () => { alive = false; };
  }, [isReplay]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(endpoint, { cache: "no-store" });
        if (!alive) return;
        if (!r.ok) {
          setErr({
            msg: r.status === 401 ? "Sign in to open the Command Center."
              : r.status === 402 ? "Your Command Center window has ended."
              : `The Command Center is not answering (${r.status}).`,
            code: r.status, at: Date.now(),
          });
          return;
        }
        const j = (await r.json()) as Live;
        if (!alive) return;
        setErr(null); setD(j); setGoodAt(Date.now());
      } catch {
        if (alive) setErr({ msg: "Can't reach the Command Center — check the connection.", code: null, at: Date.now() });
      } finally {
        if (alive) setRetrying(false);
      }
    };
    void load();
    const id = setInterval(load, 5000);
    return () => { alive = false; clearInterval(id); };
  }, [endpoint, reloadAt]);

  useEffect(() => {
    if (isReplay) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch("/api/command-center/trade", { cache: "no-store" });
        if (!alive || !r.ok) return;
        const j = await r.json();
        setDesk({ account: j.account ?? null, idempotencyKey: j.idempotencyKey ?? null, profile: j.profile ?? null });
      } catch { /* the card falls back */ }
    };
    void load();
    const id = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, [isReplay, reloadAt]);

  // Informational macro quotes — never an input to anything.
  useEffect(() => {
    if (isReplay) return;
    let alive = true;
    const load = () => fetch("/api/command-center/context", { cache: "no-store" })
      .then(async (r) => { const j = await r.json().catch(() => ({})); return { ok: r.ok, j }; })
      .then(({ ok, j }) => { if (alive) setCtx({ rows: j.rows ?? [], history: j.history ?? [], at: j.at ?? null, error: ok ? (j.error ?? null) : (j.error ?? `unavailable`) }); })
      .catch(() => { if (alive) setCtx((c) => c ?? { rows: [], history: [], at: null, error: "unreachable" }); });
    load(); const id = setInterval(load, 5 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [isReplay]);

  // Chart candles: 5m from the live read, others from the worker's own bars (or aggregated in the replay).
  useEffect(() => {
    if (tf === "5m" || isReplay) return;
    let alive = true;
    const load = () => fetch(`/api/command-center/bars?tf=${tf}`, { cache: "no-store" }).then((r) => r.json())
      .then((j) => {
        if (alive && Array.isArray(j.bars)) setTfData({ tf, bars: j.bars as ChartBar[], at: typeof j.at === "number" ? j.at : null });
      }).catch(() => {});
    load(); const id = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [tf, isReplay]);
  const tfBars = tfData && tfData.tf === tf ? tfData.bars : [];
  const tfBarsAt = tfData && tfData.tf === tf ? tfData.at : null;

  const chartBars: ChartBar[] = useMemo(() => {
    const m5 = (d?.bars ?? []) as ChartBar[];
    const raw = tf === "5m" ? m5.slice(-160)
      : isReplay || !tfBars.length ? aggregate(m5, TF_MIN[tf] ?? 15).slice(-160)
      : tfBars.slice(-170);
    /*
     * A weekend is not chart data. On the higher timeframes the series runs back through Friday's close,
     * and a flat two-day line squashes the part a trader is actually looking at. If there is a gap of
     * more than three hours in the first two-thirds of the series, the chart starts after it — as long
     * as enough candles remain to be worth drawing.
     */
    const step = (TF_MIN[tf] ?? 15) * 60_000;
    for (let i = raw.length - 1; i > 0; i--) {
      if (raw[i].t - raw[i - 1].t > Math.max(3 * 3600_000, step * 4) && raw.length - i >= 24 && i > raw.length * 0.25) {
        return raw.slice(i);
      }
    }
    return raw;
  }, [d?.bars, tf, tfBars, isReplay]);

  // The headline price is the feed's (the freshest the screen has), else the read's; it flashes on a change.
  const headPrice = lf.feed.price ?? d?.price ?? null;
  useEffect(() => {
    const p = headPrice;
    if (p != null && lastPrice.current != null && p !== lastPrice.current) {
      setFlash(p > lastPrice.current ? "up" : "dn");
      const id = setTimeout(() => setFlash(null), 900);
      lastPrice.current = p;
      return () => clearTimeout(id);
    }
    lastPrice.current = p;
  }, [headPrice]);

  /* ── talking to ATLAS ─────────────────────────────────────────────────── */
  const onCall = lineOpen(vb.status);
  const voiceMode = orbVoiceOf(vb.activity);
  const voiceLevel = voiceMode === "speaking" ? vb.outLevel : voiceMode === "listening" ? vb.inLevel : 0;
  useEffect(() => {
    // A short two-note tone when the line comes up, one note when it drops — the desk telling you it heard.
    const live = vb.status === "listening";
    if (live && !wasOnCall.current) chime([660, 990]);
    if (!onCall && wasOnCall.current && vb.status !== "listening") chime([520]);
    wasOnCall.current = live || (onCall && wasOnCall.current);
  }, [vb.status, onCall]);

  const openTalk = useCallback((tab?: TalkTab) => {
    if (toFloor && !sheetOpenRef.current) {
      const active = document.activeElement;
      talkLauncher.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    if (tab) setTalkTab(tab);
    if (toFloor || stackedRef.current) setSheetOpen(true);
  }, [toFloor]);
  const closeTalk = useCallback(() => {
    setSheetOpen(false);
    if (!toFloor) return;
    const launcher = talkLauncher.current;
    if (launcher?.isConnected && launcher.getClientRects().length) launcher.focus();
    else document.querySelector<HTMLButtonElement>("[data-atlas-chat-trigger]")?.focus();
  }, [toFloor]);
  useEffect(() => {
    if (!toFloor || !sheetOpen) return;
    const close = closeTalkButton.current;
    close?.focus({ preventScroll: true });
    close?.closest("section")?.scrollIntoView({ block: "nearest" });
  }, [toFloor, sheetOpen]);
  const tapCore = useCallback(() => {
    if (isReplay) { openTalk("CHAT"); return; }
    if (lineOpen(voiceBus.get().status)) { voiceBus.end(); return; }
    const blocked = voiceBus.get().status === "locked" || !voiceBus.ready();
    /* CHART FIRST: on a phone the line opens under the chart, in the dock — the market stays on screen. The
       transcript is one tap away. Only something that needs reading (voice not unlocked yet) opens the sheet. */
    setTalkTab("VOICE");
    if (toFloor || !stackedRef.current || blocked) openTalk("VOICE");
    if (blocked) return;
    voiceBus.start();     // inside the tap: Safari only lets audio begin from the gesture that asked for it
  }, [isReplay, openTalk, toFloor]);
  const ask = useCallback((q: string) => { openTalk("CHAT"); setAskSignal({ n: Date.now(), q }); }, [openTalk]);
  // A question typed on The Floor (owner 11-20) is asked here once the member is inside and the entrance has
  // finished — through the same `ask` the chips on this screen use, and only once (floorAsk.ts).
  useEffect(() => {
    if (isReplay) return;
    const onEntered = () => {
      let q: string | null = null;
      try { q = takeFloorQuestion(window.sessionStorage, Date.now()); } catch { /* no storage: nothing to ask */ }
      if (q) ask(q);
    };
    window.addEventListener(ATLAS_ENTERED_EVENT, onEntered);
    return () => window.removeEventListener(ATLAS_ENTERED_EVENT, onEntered);
  }, [ask, isReplay]);
  /** One press: open the idea drawer and have ATLAS's engine generate. */
  const generate = useCallback(() => {
    setIdeaMounted(true); setIdeaRun(Date.now()); setDrawer("idea"); setNav("OVERVIEW"); setSheetOpen(false); setMenuOpen(false);
  }, []);
  /** Reopen the drawer on the idea that is already there. */
  const openIdea = useCallback(() => { setIdeaMounted(true); setDrawer("idea"); setSheetOpen(false); setMenuOpen(false); }, []);
  const showIdea = useCallback((i: AtlasIdea | null) => setShownIdea(i), []);
  // /command-center?generate=1 (the portal's "Generate with ATLAS"): generate once the first read is in.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current || !d) return;
    deepLinked.current = true;
    try { if (new URLSearchParams(window.location.search).get("generate") === "1") generate(); } catch { /* no URL */ }
  }, [d, generate]);
  const onActivity = useCallback((a: { busy: boolean; speaking: boolean; listening: boolean }) => setActivity(a), []);

  /* ── ATLAS explains on the chart ──────────────────────────────────────── */
  // What is REAL for this snapshot: an answer is explained against this and nothing else (core/explain.ts).
  useEffect(() => {
    if (!d) { explainBus.setContext(null); return; }
    const m5 = (d.bars ?? []) as ChartBar[];
    const named: { price: number; label: string; role?: "entry" | "stop" | "target" }[] = [];
    if (shownIdea?.entry && shownIdea.stop) {
      named.push({ price: shownIdea.entry.price, label: "Idea entry", role: "entry" }, { price: shownIdea.stop.price, label: "Idea stop", role: "stop" });
      for (const t of shownIdea.targets) named.push({ price: t.price, label: `Idea ${t.label}`, role: "target" });
    }
    if (d.trade?.active && d.trade.entry != null) {
      named.push({ price: d.trade.entry, label: "Your entry", role: "entry" });
      if (d.trade.stop != null) named.push({ price: d.trade.stop, label: "Your stop", role: "stop" });
      if (d.trade.takeProfit != null) named.push({ price: d.trade.takeProfit, label: "Your target", role: "target" });
    }
    explainBus.setContext({
      levels: (d.levelsAll ?? d.levels ?? []).map((l) => ({ kind: l.kind, price: l.price, label: l.label })),
      read: d.read ?? null,
      scenarios: d.scenarios ?? [],
      // The candles a spoken candle may resolve to: the 5-minute series, the series on screen, and the 15-minute
      // and 1-hour candles folded from the 5-minute ones (the first, possibly incomplete, bucket left out) — so a
      // candle ATLAS names on another timeframe is a real one, and the chart offers the switch instead of guessing.
      bars: {
        "15m": aggregate(m5, 15).slice(1), "1h": aggregate(m5, 60).slice(1),
        "5m": m5, ...(tf !== "5m" ? { [tf]: chartBars } : {}),
      },
      price: headPrice,
      snapshotId: d.analysis?.snapshotId ?? null,
      analysisAt: d.analysis?.analysisAt ?? d.at ?? null,
      named,
      now: Date.now(),
    });
  }, [d, tf, chartBars, headPrice, shownIdea]);
  // Deterministic, on every price: has gold traded through something the current explanation stands on?
  useEffect(() => { if (headPrice != null) explainBus.onPrice(headPrice); }, [headPrice]);
  // If it happens WHILE ATLAS is still saying it, the obsolete audio stops and ATLAS says the correction.
  useEffect(() => explainBus.onCorrection((text, during) => {
    if (during && lineOpen(voiceBus.get().status)) voiceBus.correct(text);
  }), []);
  // The chart's own stop button on the caption.
  useEffect(() => {
    const on = () => voiceBus.stopSpeaking();
    window.addEventListener("cc:stop-speaking", on);
    return () => window.removeEventListener("cc:stop-speaking", on);
  }, []);
  /* MEASURED, NOT CLAIMED: how long a quote takes from our server receiving it to this screen having it (on the
     server's clock, so a browser clock that is off does not flatter it). The middle of the last 40 ticks. */
  const [quoteDelay, setQuoteDelay] = useState<{ ms: number; n: number } | null>(null);
  const delays = useRef<number[]>([]);
  const offsetRef = useRef(0);
  offsetRef.current = lf.clockOffsetMs;
  const onTickLf = lf.onTick;
  useEffect(() => onTickLf((t) => {
    const ms = Date.now() + offsetRef.current - t.receivedTs;
    if (!Number.isFinite(ms) || ms < -2000 || ms > 120_000) return;
    delays.current = [...delays.current.slice(-39), Math.max(0, ms)];
    if (delays.current.length % 5 === 0 || delays.current.length < 5) {
      const sorted = [...delays.current].sort((a, b) => a - b);
      setQuoteDelay({ ms: Math.round(sorted[Math.floor(sorted.length / 2)]), n: sorted.length });
    }
  }), [onTickLf]);
  // CHART FIRST: when the transcript opens at its compact height on a phone, the chart is brought to the top so
  // it sits exactly in the room above it.
  useEffect(() => {
    if (!stacked || !sheetOpen || sheetTall) return;
    if (toFloor) return;
    const t = window.setTimeout(() => chartPanelRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 120);
    return () => window.clearTimeout(t);
  }, [stacked, sheetOpen, sheetTall, toFloor]);
  useEffect(() => { if (!sheetOpen) setSheetTall(false); }, [sheetOpen]);
  const chartCmd = useCallback((c: ChartCmd) => window.dispatchEvent(new CustomEvent(CHART_CMD_EVENT, { detail: c })), []);
  /** Ask ATLAS something: out loud when a line is open, otherwise in the chat. */
  const askAtlas = useCallback((q: string) => {
    if (lineOpen(voiceBus.get().status) && voiceBus.sendText(q)) return;
    ask(q);
  }, [ask]);
  /** "Show me": step through what the last answer pointed at; with nothing to show yet, ask for it. */
  const showMe = useCallback(() => {
    if (!explainBus.showNext()) askAtlas("Show me on the chart what you're seeing in gold right now.");
    scrollToChart();
  }, [askAtlas]);  // eslint-disable-line react-hooks/exhaustive-deps

  /* ── ATLAS's hands on the chart ───────────────────────────────────────── */
  const scrollToChart = useCallback(() => {
    if (!stackedRef.current) return;
    setMobileView("chart");
    // Wait for the phone workspace to become visible before measuring its chart.
    window.requestAnimationFrame(() => {
      const el = chartPanelRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.top > window.innerHeight * 0.35) el.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  }, []);

  /** Show a piece of evidence, a trigger or a price on the chart — only as something real. */
  const pointAt = useCallback((t: PointTarget) => {
    const levels = levelsRef.current;
    const label = t.label.slice(0, 80);
    const ref = t.ref ?? null;
    if (ref) {
      if (ref.kind === "level") {
        const lv = levels.find((l) => levelIdOf(l) === ref.levelId);
        if (lv) dispatchChartAction({ type: "highlight_level", levelId: ref.levelId, price: lv.price, label: `${cap(lv.label)} ${fmt2(lv.price)}` });
        else setPinned({ price: ref.price, label });
      } else if (ref.kind === "zone") {
        dispatchChartAction({ type: "show_zone", from: Math.min(ref.from, ref.to), to: Math.max(ref.from, ref.to), label: ref.label || label });
      } else {
        const ctf = ref.tf as ChartTf;
        if ((CHART_TFS as readonly string[]).includes(ref.tf)) {
          dispatchChartAction({ type: "mark_candle", tf: ctf, t: ref.t, label: ref.kind === "swing" ? `Swing ${ref.type} ${fmt2(ref.price)}` : label });
          // The candle is on that timeframe: show it there (the chart draws it once its candles are loaded).
          if (ctf !== tfRef.current) setTf(ctf);
        }
      }
    } else if (t.price != null && Number.isFinite(t.price)) {
      const lv = levels.find((l) => Math.abs(l.price - (t.price as number)) < 0.06);
      if (lv) dispatchChartAction({ type: "highlight_level", levelId: levelIdOf(lv), price: lv.price, label: `${cap(lv.label)} ${fmt2(lv.price)}` });
      else setPinned({ price: t.price, label });
    }
    scrollToChart();
  }, [scrollToChart]);

  const showScenario = useCallback((id: string | null) => {
    dispatchChartAction({ type: "scenario", scenarioId: id });
    setSelectedScenario(id);
    if (id) scrollToChart();
  }, [scrollToChart]);

  // The screen's half of a chart action: the timeframe, and which scenario card is open. (GoldChart draws.)
  useEffect(() => {
    const on = (e: Event) => {
      const raw = (e as CustomEvent<unknown>).detail;
      const a = validateChartAction(raw, { levels: [], candles: {}, scenarios: [], price: null });
      if (a?.type === "timeframe") setTf(a.tf);
      const r = raw as { type?: unknown; scenarioId?: unknown } | null;
      if (r && r.type === "scenario") {
        const id = r.scenarioId == null ? null : String(r.scenarioId);
        if (id == null || scenariosRef.current.some((s) => s.id === id)) setSelectedScenario(id);
      }
      if (a?.type === "clear") setSelectedScenario(null);
      // Drawn while the sheet covers the chart: say so, with a way to look.
      if (r && r.type !== "timeframe" && r.type !== "clear" && stackedRef.current && sheetOpenRef.current) setChartPing(Date.now());
    };
    window.addEventListener(CHART_ACTION_EVENT, on);
    return () => window.removeEventListener(CHART_ACTION_EVENT, on);
  }, []);
  useEffect(() => { if (!chartPing) return; const t = setTimeout(() => setChartPing(null), 12_000); return () => clearTimeout(t); }, [chartPing]);

  /** The older [[UI: …]] vocabulary, still sent beside the structured answer. */
  const onUiAction = useCallback((name: string, arg: string | number | null) => {
    if (name === "FOCUS_TIMEFRAME") { const t = tfFromArg(arg); if (t) setTf(t); return; }
    if (name === "SHOW_LEVEL" || name === "MARK_CHART") {
      const range = name === "MARK_CHART" ? rangeFromArg(arg) : null;
      if (range) { dispatchChartAction({ type: "show_zone", from: range[0], to: range[1], label: "ATLAS" }); return; }
      const p = typeof arg === "number" ? arg : typeof arg === "string" && arg.trim() !== "" ? Number(arg.replace(/,/g, "")) : NaN;
      if (!Number.isFinite(p)) return;
      const lv = levelsRef.current.find((l) => Math.abs(l.price - p) < 0.06);
      if (lv) dispatchChartAction({ type: "highlight_level", levelId: levelIdOf(lv), price: lv.price, label: `${cap(lv.label)} ${fmt2(lv.price)}` });
      else if (name === "MARK_CHART") setPinned({ price: p, label: "ATLAS mark" });
      return;
    }
    if (name === "SHOW_TRADE") { setDrawer("trade"); return; }
    if (name === "SHOW_SCENARIO") {
      setMobileView("briefing");
      setMobileAnalysis(true);
      const list = scenariosRef.current;
      const key = arg == null ? "" : String(arg).toLowerCase();
      const dir = /^bull|^up/.test(key) ? "up" : /^bear|^down/.test(key) ? "down" : /^neutral|^range/.test(key) ? "range" : null;
      const sc = list.find((s) => s.id === String(arg)) ?? (dir ? list.find((s) => s.direction === dir && (s.status === "watching" || s.status === "developing")) : undefined);
      if (sc) { dispatchChartAction({ type: "scenario", scenarioId: sc.id }); setSelectedScenario(sc.id); }
      else document.querySelector("[data-tour='scenarios']")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return;
    }
    if (name === "SHOW_METRICS") {
      setMobileView("chart");
      setMobileAnalysis(true);
      setIndicatorsOpen(true);
      window.setTimeout(() => document.querySelector("[data-tour='indicators']")?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 60);
      return;
    }
    if (name === "OPEN_SETTINGS") { setProfileOpen(true); return; }
    if (name === "OPEN_BROKER") window.dispatchEvent(new CustomEvent("cc:open-broker"));
  }, []);

  // Escape closes the top-most of this screen's own overlays.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || tourOpen || profileOpen || consentOpen || callOpen || document.querySelector("dialog[open]")) return;
      if (menuOpen) setMenuOpen(false);
      else if (drawer) { setDrawer(null); setNav("OVERVIEW"); }
      else if (sheetOpen) closeTalk();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen, drawer, sheetOpen, closeTalk, tourOpen, profileOpen, consentOpen, callOpen]);
  // Only the classic desk changes the visibility of its transcript on rotation.
  useEffect(() => { if (!toFloor && !stacked) setSheetOpen(false); }, [stacked, toFloor]);

  const announce = useMemo(() => {
    const st = d?.statements?.[0];
    const loud = d?.events?.find((e) => e.channel === "urgent" || e.channel === "voice");
    if (st && (!loud || st.at >= loud.at)) return { key: `s${st.at}`, text: st.text, urgent: st.channel === "urgent" };
    if (loud) return { key: loud.key, text: loud.detail, urgent: loud.channel === "urgent" };
    return null;
  }, [d]);

  const timelineRows: TimelineRow[] = useMemo(() => {
    const market: TimelineRow[] = (d?.events ?? []).map((e) => ({ key: e.key, at: e.at, text: e.detail, kind: eventKind(e.code), lean: e.lean, urgent: e.channel === "urgent" }));
    const pos: TimelineRow[] = (d?.trade?.events ?? []).map((e, i) => ({ key: `t${e.at}-${i}`, at: e.at, text: e.detail, kind: "trade", urgent: e.channel === "urgent" }));
    const said: TimelineRow[] = (vb.commentary ?? []).map((c) => ({ key: `c${c.id}`, at: c.at, text: c.text, kind: "atlas", spoken: c.spoken, tag: "ATLAS" }));
    return [...market, ...pos, ...said].sort((a, b) => b.at - a.at);
  }, [d?.events, d?.trade?.events, vb.commentary]);

  /* ── derived view state (display only) ─────────────────────────────────── */
  const intel = d?.intel ?? null;
  const thesis = d?.thesis ?? null;
  const trade = d?.trade;
  const setup = d?.setup ?? null;
  const read = d?.read ?? null;
  const profile = desk.profile ?? d?.profile ?? null;
  const alive = !!d?.connected && !!d?.marketOpen;
  const hardBlock = (d?.blockers ?? []).some((b) => b.code !== "market_closed");
  const orbState: OrbState = !alive ? "idle"
    : activity.speaking ? "speaking"
    : activity.busy ? "analyzing"
    : trade?.active ? "in_trade"
    : hardBlock || d?.brain?.presence === "high_news_risk" || d?.brain?.presence === "protecting_trade" ? "risk_event"
    : setup?.state === "armed" || setup?.state === "ready" ? "trade_ready"
    : setup?.state === "developing" ? "opportunity"
    : "watching";
  const accessEnded = err?.code === 401 || err?.code === 402;
  const talk = talkStateOf({ activity: vb.activity, lineOpen: onCall, chatBusy: activity.busy, replay: isReplay, accessEnded });
  const auto = automationOf({
    tradeActive: !!trade?.active, tradeSide: trade?.side ?? null,
    autoEntry: !!profile?.autoEntry, autoManagement: !!profile?.autoManagement, serverMode: d?.autopilotMode ?? null,
  });

  const atlasVisionBias = read?.lean === "bullish_lean" ? "buy" as const :
    read?.lean === "bearish_lean" ? "sell" as const :
    read?.lean === "balanced" ? "range" as const : "mixed" as const;
  const directionScore = read?.lean !== "insufficient_data" && typeof read?.score === "number" && Number.isFinite(read.score) ? Math.max(-100, Math.min(100, Math.round(read.score))) : null;
  const feed = lf.feed;
  const feedCol = toneCol(FEED_TONE[feed.status]);
  const analysisAt = d?.analysis?.analysisAt ?? d?.at ?? null;
  const analysisAgeMs = isReplay || analysisAt == null || !now ? null : Math.max(0, now + lf.clockOffsetMs - analysisAt);
  const freshness = analysisAt != null
    ? `snapshot ${hhmmss(analysisAt)}${isReplay ? " (recorded)" : analysisAgeMs != null ? ` · ${ageShort(analysisAgeMs)} old` : ""}`
    : "no snapshot yet";
  const connection = feed.status === "demo" ? "Replay (recorded bars)"
    : lf.polling ? `Polling every ${FEED_POLL_MS / 1000} s`
    : lf.channel === "subscribed" ? "Stream connected"
    : lf.channel === "connecting" ? "Connecting to the stream"
    : lf.channel === "error" || lf.channel === "closed" ? "Reconnecting"
    : feed.transport === "snapshot" ? "Engine snapshot via /live"
    : "No push channel";
  const feedTitle = [
    `${FEED_STATUS_WORD[feed.status]} — ${feed.reason}`,
    feed.receivedTs != null ? `Received ${hhmmss(feed.receivedTs)}${feed.ageMs != null ? ` (${feedAgeWords(feed.ageMs)} ago)` : ""}` : "No price received yet",
    feed.providerTs != null ? `Provider time ${hhmmss(feed.providerTs)} (gold is stamped to the minute)` : "No provider timestamp",
  ].join("\n");
  const quoteAge = feed.status === "demo" ? "recorded" : feed.ageMs != null ? ageShort(feed.ageMs) : "—";
  // Presentation only: use the server's read verbatim, with its own freshness. A connected stream
  // does not make a closed market or the last good analysis into a current trading opportunity.
  const mobileClosed = !isReplay && (d?.marketOpen === false || feed.status === "closed");
  const mobileReadTitle = mobileClosed ? "Gold is closed."
    : err && !read ? "The read is unavailable." : read?.summary ? openingSentence(read.summary) : "Reading gold…";
  const mobileReadStatus = isReplay ? "Recorded read"
    : err ? "Last available read"
    : mobileClosed ? "Market closed"
    : feed.status === "live" ? "Gold insight"
    : FEED_STATUS_WORD[feed.status].replace(/^MARKET /, "").toLowerCase();
  const mobileWatch = mobileClosed ? "Fresh candles after the open."
    : read?.nextWatch ? compactCondition(read.nextWatch.text) : "Waiting for a clear condition.";
  const mobileInvalidation = mobileClosed ? "A new read when gold reopens."
    : read?.invalidation ? compactCondition(read.invalidation.text) : "No change level confirmed.";

  const BriefSection = isSimple ? "details" : "div";
  const watchRef = read?.nextWatch?.ref;
  const simpleWatch = read?.setupStage === "in_trade" ? "Check the open position below." : read?.setupStage === "ready" ?
    "Review the entry and stop in the gold plan." : watchRef && "price" in watchRef ?
    "Watch how gold reacts near " + fmt2(watchRef.price) + "." : watchRef?.kind === "zone" ?
    "Watch gold as it returns to the marked area." : "Wait for gold to show a clearer setup.";

  const nyTime = now ? new Date(now).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false }) : "--:--:--";
  const nyDate = now ? new Date(now).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" }) : "";

  const markers: ChartMarker[] = (d?.events ?? []).flatMap((e) => {
    const raw = e as unknown as Record<string, unknown>;
    const map: Record<string, string> = { STRUCTURE_BREAK: "BOS", STRUCTURE_RECLAIM: "Reclaim", LIQUIDITY_SWEEP: "Liquidity sweep", FAILED_BREAKOUT: "Failed break", BREAKOUT_CONFIRMED: "Breakout", RETEST_HOLDING: "Retest holding", RETEST_FAILING: "Retest failing" };
    const label = map[e.code]; if (!label) return [];
    return [{ at: e.at, price: evPrice(raw), label, tone: e.lean === "bearish" ? "down" : e.lean === "bullish" ? "up" : "gold" } as ChartMarker];
  })
    // One of each kind, newest first: three "Failed break" labels stacked on the same candles is noise.
    .filter((m, i, all) => all.findIndex((x) => x.label === m.label) === i)
    // And one answer per question: only the NEWEST of a contradicting pair is shown — that is the current read.
    .filter((m, i, all) => {
      const family = (l: string) => (/^Retest/.test(l) ? "retest" : /Breakout|Failed break/.test(l) ? "break" : l);
      return all.findIndex((x) => family(x.label) === family(m.label)) === i;
    })
    .slice(0, 5);

  const zones: ChartZone[] = [];
  if (intel?.liquidity.aboveZone) zones.push({ from: intel.liquidity.aboveZone[0], to: intel.liquidity.aboveZone[1], tone: "supply", label: `Resistance ${fmt2(intel.liquidity.aboveZone[0])} – ${fmt2(intel.liquidity.aboveZone[1])}` });
  if (intel?.liquidity.belowZone) zones.push({ from: intel.liquidity.belowZone[0], to: intel.liquidity.belowZone[1], tone: "demand", label: `Support ${fmt2(intel.liquidity.belowZone[0])} – ${fmt2(intel.liquidity.belowZone[1])}` });
  const pathPts = intel?.path?.points ?? null;
  if (pathPts && pathPts.length > 1) {
    const end = pathPts[pathPts.length - 1];
    zones.push({ from: end - 0.6, to: end + 0.6, tone: "target", label: `Scenario level ${fmt2(end)}` });
  }

  const showRead = isReplay || (!mobileClosed && !err && feed.status === "live" && analysisAgeMs != null && analysisAgeMs <= 180_000);
  const simpleZones: ChartZone[] = [];
  if (showRead && watchRef?.kind === "zone") {
    const match = zones.find(z => z.tone !== "target" && z.from === watchRef.from && z.to === watchRef.to);
    simpleZones.push(match ?? { from: watchRef.from, to: watchRef.to, tone: "watch", label: watchRef.label });
  } else if (showRead && headPrice != null) {
    const distance = (z: ChartZone) => Math.max(0, Math.min(z.from, z.to) - headPrice, headPrice - Math.max(z.from, z.to));
    const nearest = zones.filter(z => z.tone !== "target").sort((a, b) => distance(a) - distance(b))[0];
    if (nearest) simpleZones.push(nearest);
  }

  const lines: ChartLine[] = [];
  if (watchLines) {
    for (const w of thesis?.watching ?? []) lines.push({ price: w, label: "Atlas watch", color: H.gold2 });
    if (thesis?.invalidationPrice != null) lines.push({ price: thesis.invalidationPrice, label: "Read fails here", color: H.red });
  }
  const simpleLines: ChartLine[] = [];
  if (showRead && watchLines && !trade?.active && watchRef && "price" in watchRef) {
    simpleLines.push({ price: watchRef.price, label: "Watching", color: H.gold2 });
  }
  const focusedLines: ChartLine[] = [];
  if (pinned) focusedLines.push({ price: pinned.price, label: `◆ ${pinned.label}`, color: H.cyan2, dashed: false });
  if (trade?.active && trade.entry != null) {
    focusedLines.push({ price: trade.entry, label: `Entry ${trade.side?.toUpperCase()}`, color: H.blue, dashed: false });
    if (trade.stop != null) focusedLines.push({ price: trade.stop, label: "Stop", color: H.red, dashed: false });
    if (trade.takeProfit != null) focusedLines.push({ price: trade.takeProfit, label: "Target", color: H.green, dashed: false });
  } else if (setup?.side && setup.stop != null && setup.entryHigh != null) {
    lines.push({ price: setup.entryHigh, label: `Proposed ${setup.side.toUpperCase()}`, color: H.blue, tag: false });
    lines.push({ price: setup.stop, label: "Proposed stop", color: H.red, tag: false });
  }
  lines.push(...focusedLines);
  simpleLines.push(...focusedLines);

  // The idea the member asked to see (GENERATE): its own levels, exactly as the engine returned them.
  if (shownIdea?.entry && shownIdea.stop && shownIdea.side) {
    const e = shownIdea.entry, buy = shownIdea.side === "buy";
    const ideaZone: ChartZone | null = e.high - e.low > 0.005 ? { from: e.low, to: e.high, tone: buy ? "demand" : "supply", label: `Atlas idea · ${buy ? "buy" : "sell"} zone ${fmt2(e.low)} – ${fmt2(e.high)}` } : null;
    if (ideaZone) zones.push(ideaZone);
    const ideaLines: ChartLine[] = [
      { price: e.price, label: `Idea entry ${buy ? "BUY" : "SELL"}`, color: H.blue, dashed: e.type !== "market" },
      { price: shownIdea.stop.price, label: "Idea stop", color: H.red, dashed: false },
      ...shownIdea.targets.map(t => ({ price: t.price, label: `Idea ${t.label}`, color: H.green, dashed: t.basis === "measured" })),
    ];
    lines.push(...ideaLines);
    if (!trade?.active) {
      simpleLines.splice(0, simpleLines.length, ...ideaLines.slice(0, 3), ...focusedLines);
      simpleZones.splice(0, simpleZones.length, ...(ideaZone ? [ideaZone] : []));
    }
  }

  // Every blip is computed server-side in the read-only present layer, so the meaning shown is the same
  // sentence everywhere and nothing is invented in the browser.
  const blips: RadarBlip[] = (intel?.radar ?? []).map((b) => ({
    price: b.price, kind: b.kind, label: b.label, meaning: b.meaning, swept: b.swept, side: b.side, distance: b.distance,
  }));

  const tfWord = TF_BTNS.find((b) => b.id === tf)?.label ?? tf;
  const change = intel?.day.change ?? null;
  const spark = (d?.bars ?? []).slice(-60).map((b) => (b as ChartBar).c);

  const setupPill = trade?.active
    ? { text: `IN TRADE · ${trade.side?.toUpperCase()} ${trade.qty ?? ""} · ${trade.metrics ? `${trade.metrics.pips >= 0 ? "+" : ""}${Math.round(trade.metrics.pips)} pips` : ""}`, color: H.green }
    : setup?.side && setup.state !== "none" && setup.state !== "blocked"
      ? { text: `${setup.side.toUpperCase()} ${setup.style === "quick" ? "SCALP" : setup.style === "swing" ? "SWING" : "NORMAL"} · ${words(setup.state).toUpperCase()}`, color: H.gold2 }
      : null;

  const openAnalysis = (t: AnalysisTab) => { setAnalysisTab(t); setDrawer("analysis"); setNav("ANALYSIS"); setSheetOpen(false); };
  const goNav = (n: Nav) => {
    setNav(n); setMenuOpen(false);
    if (n === "ANALYSIS") { setAnalysisTab("journal"); setDrawer("analysis"); }
    else if (n === "SCANNERS") setDrawer("trade");
    else if (n === "STRATEGY") { if (!isReplay) setProfileOpen(true); }
    else if (n === "BACKTEST") window.location.href = "/command-center/replay";
    else if (n === "ALERTS") setDrawer("alerts");
    else if (n === "JOURNAL") setDrawer("journal");
    else setDrawer(null);
  };
  const closeDrawer = () => { setDrawer(null); setNav("OVERVIEW"); };
  const retry = () => { setRetrying(true); setReloadAt(Date.now()); };

  /* ── render ───────────────────────────────────────────────────────────── */
  return (
    <div data-experience={isSimple ? "simple" : "advanced"} data-mobile-view={mobileView} data-mobile-analysis={mobileAnalysis || undefined} data-mobile-chart-tools={mobileChartTools || undefined} data-mobile-tour={tourOpen || undefined} data-talk-open={sheetOpen || undefined} data-voice-active={onCall || undefined} className={`hud-root w-full px-[10px] pt-[8px] xl:pb-[10px] ${onCall ? "pb-[164px]" : "pb-[92px]"} ${!toFloor && stacked && sheetOpen && !sheetTall ? "talk-compact" : ""}`} style={{ background: `radial-gradient(1200px 500px at 12% -10%, rgba(var(--cc-00c7e8-rgb,0,199,232),0.06), transparent), radial-gradient(900px 500px at 100% 0%, rgba(var(--cc-d5a93d-rgb,213,169,61),0.05), transparent), ${H.bg0}`, color: H.text, fontFamily: "Inter, var(--font-inter), system-ui, sans-serif" }}>
      <style dangerouslySetInnerHTML={{ __html: HUD_CSS + DESK }} />
      {tourOpen && <HudTour onClose={() => setTourOpen(false)} />}

      {toFloor && <div className="om-atlas-os-heading"><ProductIcon kind="atlas" size="lg" /><div>{!isSimple && <span>GOLD INTELLIGENCE</span>}<h1>Atlas Command Center</h1><p>{isSimple ? "Your gold AI" : "Your live gold workspace."}</p></div></div>}
      {toFloor && <div className="atlas-pocket-header">
        <span className="atlas-pocket-mark" aria-hidden="true"><Sparkles /></span>
        <div><h1>Atlas</h1><span>Gold Command Center</span></div>
        <button type="button" aria-label="Atlas history" onClick={() => { setNav("JOURNAL"); setDrawer("journal"); }}><History /></button>
        <button type="button" aria-label="Atlas menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((x) => !x)}><Menu /></button>
      </div>}

      <ToolWalkthrough tool="atlas" />

      {/* ── HEADER ────────────────────────────────────────────────────── */}
      <header className="om-atlas-os-toolbar relative mb-[8px] flex h-[42px] shrink-0 items-center gap-2 sm:gap-3">
        {toFloor && (
          <a href="/portal/trading" aria-label="Back to OM OS" className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center gap-1 rounded-full px-2.5 py-1.5 text-[12.5px] font-medium sm:px-3" style={{ color: H.text, border: `1px solid ${H.line}`, background: "rgba(255,255,255,0.04)" }}>
            <span aria-hidden="true">‹</span><span className="hidden sm:inline" aria-hidden="true"> OM OS</span>
          </a>
        )}
        <a href={toFloor ? "/portal/trading" : "/portal"} className="flex shrink-0 items-center gap-2.5" aria-label={toFloor ? "Back to OM OS" : "Back to the portal"}>
          <span className="grid h-9 w-9 place-items-center rounded-full" style={{ border: `1px solid ${H.lineHi}`, boxShadow: "0 0 12px rgba(var(--cc-00c7e8-rgb,0,199,232),0.25), inset 0 0 10px rgba(var(--cc-d5a93d-rgb,213,169,61),0.25)" }}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><path d="M12 3 L21 20 H3 Z" fill="none" stroke={H.gold3} strokeWidth="1.6" /><circle cx="12" cy="14" r="2.2" fill={H.cyan2} /></svg>
          </span>
          <span className="hidden min-[1440px]:block">
            <span className="block text-[15px] font-semibold leading-none tracking-[0.06em]" style={{ color: H.text }}>COMMAND CENTER XAUUSD</span>
            <span className="mt-1 block text-[8.5px] font-medium tracking-[0.3em]" style={{ color: H.mut }}>THE ULTIMATE GOLD INTELLIGENCE MACHINE</span>
          </span>
          {/* In the redesign preview a phone's header holds the way back, the mark, the broker, the feed and the menu:
              the two-line name gives way to the mark there, so nothing is pushed off the screen's edge (owner 11-21). */}
          <span className={`block text-[11.5px] font-semibold leading-[1.15] tracking-[0.06em] min-[1440px]:hidden ${toFloor ? "max-sm:hidden" : ""}`} style={{ color: H.text }}>
            <span className="block">COMMAND CENTER</span>
            <span className="block" style={{ color: H.gold2 }}>XAUUSD</span>
          </span>
        </a>

        <nav data-tour="nav" className="hud-scroll mx-auto hidden h-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-[10px] px-1.5 lg:flex" style={{ border: `1px solid ${H.line}`, background: "rgba(var(--cc-07101a-rgb,7,16,26),0.7)" }}>
          {NAV.map((n) => (
            <button key={n} onClick={() => goNav(n)} title={NAV_PURPOSE[n]} aria-current={nav === n ? "page" : undefined}
              className="relative h-[30px] shrink-0 rounded-[7px] px-2.5 text-[9.5px] font-semibold tracking-[0.14em] transition min-[1440px]:px-3"
              style={{
                color: nav === n ? H.gold3 : H.mut,
                background: nav === n ? "linear-gradient(180deg, rgba(var(--cc-d5a93d-rgb,213,169,61),0.16), rgba(var(--cc-d5a93d-rgb,213,169,61),0.04))" : "transparent",
                border: nav === n ? "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.5)" : "1px solid transparent",
                boxShadow: nav === n ? "0 0 14px rgba(var(--cc-d5a93d-rgb,213,169,61),0.25)" : "none",
              }}>
              {navWord(n, toFloor)}
            </button>
          ))}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
          {/* Broker connect at every width: one instance, its modal rendered into <body> (BrokerBar). */}
          {!isReplay && <BrokerBar size="auto" />}
          {!isReplay && (
            <button onClick={() => setTourOpen(true)} className="hidden rounded-[7px] px-2.5 py-1.5 text-[9.5px] font-bold tracking-[0.14em] lg:block" title="A guided walk through every part of the Command Center"
              style={{ color: H.cyan2, border: "1px solid rgba(var(--cc-00c7e8-rgb,0,199,232),0.35)", background: "rgba(var(--cc-00c7e8-rgb,0,199,232),0.06)" }}>GUIDE</button>
          )}
          {/* GENERATE WITH ATLAS: one press, the engine's trade idea and where to enter. */}
          <button onClick={generate} data-tour="generate" data-generate-open="" title="ATLAS's engine gives you its trade idea and where to enter"
            className={`hidden items-center gap-1.5 rounded-[7px] px-2.5 py-1.5 text-[9.5px] font-black tracking-[0.14em] transition hover:brightness-110 ${toFloor ? "xl:inline-flex" : "sm:inline-flex"}`}
            style={{ color: "var(--cc-1a1305,#1A1305)", background: "linear-gradient(180deg, var(--cc-ffd875,#FFD875), var(--cc-d5a93d,#D5A93D))", boxShadow: "0 0 14px rgba(var(--cc-d5a93d-rgb,213,169,61),0.35)" }}>
            <Sparkles className="h-3 w-3" />GENERATE
          </button>
          {!isReplay && (
            <button onClick={() => { setTicket(null); setCallOpen(true); }} className="hidden rounded-[7px] px-2.5 py-1.5 text-[9.5px] font-bold tracking-[0.14em] lg:block"
              style={{ color: H.gold2, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.4)", background: "rgba(var(--cc-d5a93d-rgb,213,169,61),0.08)" }}>MANUAL</button>
          )}
          {/* The feed's own status: green LIVE only when a streamed tick arrived within seconds (core/feed.ts). */}
          <span data-feed-status={feed.status} title={feedTitle}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 py-1.5 text-[10px] font-bold tracking-[0.12em] sm:px-3 sm:text-[11px]"
            style={{ color: feedCol, border: `1px solid ${alpha(feedCol, "66")}`, background: `${alpha(feedCol, "12")}` }}>
            {feed.status === "live" ? <LiveDot color={feedCol} /> : <span className="h-[6px] w-[6px] rounded-full" style={{ background: feedCol }} />}
            {toFloor
              ? <><span className="max-sm:hidden">{FEED_STATUS_WORD[feed.status]}</span><span className="sm:hidden">{FEED_STATUS_WORD[feed.status].replace(/^MARKET /, "")}</span></>
              : FEED_STATUS_WORD[feed.status]}
          </span>
          {isReplay && <span className="rounded-[6px] px-2 py-1 text-[9.5px] font-bold tracking-[0.14em]" style={{ color: H.gold2, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.45)" }}>REPLAY</span>}
          <span className="atlas-ny-clock hidden text-right md:block">
            <span className="block text-[10px] tracking-[0.14em]" style={{ color: H.mut }}>NEW YORK <b className="ml-1 text-[13px] font-semibold tabular-nums tracking-normal" style={{ color: H.text }}>{nyTime}</b></span>
            <span className="block text-[9px]" style={{ color: H.mut2 }}>{nyDate}</span>
          </span>
          <span className="hidden text-[9.5px] font-semibold leading-tight tracking-[0.2em] min-[1800px]:block" style={{ color: H.mut }}>DISCIPLINE<br />CREATES FREEDOM.</span>
          <button onClick={() => setMenuOpen((x) => !x)} data-hud-menu="" aria-label="Menu" aria-expanded={menuOpen} className={`grid place-items-center rounded-[7px] lg:hidden ${toFloor ? "h-10 w-10" : "h-8 w-8"}`}
            style={{ color: H.text, border: `1px solid ${H.line}` }}>{menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}</button>
        </div>

        {menuOpen && (
          <div className="atlas-header-menu hud-in absolute right-0 top-[46px] z-[46] w-[220px] rounded-[10px] p-1.5 lg:hidden" style={{ background: H.bg1, border: `1px solid ${H.lineHi}`, boxShadow: "0 16px 40px rgba(0,0,0,0.6)" }}>
            {NAV.map((n) => (
              <button key={n} onClick={() => goNav(n)} className="block w-full rounded-[6px] px-3 py-2 text-left text-[11px] font-semibold tracking-[0.14em]"
                style={{ color: nav === n ? H.gold3 : H.text }}>
                {navWord(n, toFloor)}
                {toFloor && <span className="mt-0.5 block text-[10.5px] font-normal normal-case tracking-normal" style={{ color: H.mut }}>{NAV_PURPOSE[n]}</span>}
              </button>
            ))}
            <button onClick={generate} className="block w-full rounded-[6px] px-3 py-2 text-left text-[11px] font-black tracking-[0.14em]" style={{ color: H.gold3 }}>✦ GENERATE WITH ATLAS</button>
            {!isReplay && <button onClick={() => { setMenuOpen(false); setTourOpen(true); }} className="block w-full rounded-[6px] px-3 py-2 text-left text-[11px] font-semibold tracking-[0.14em]" style={{ color: H.cyan2 }}>GUIDE</button>}
            {!isReplay && <button onClick={() => { setMenuOpen(false); setTicket(null); setCallOpen(true); }} className="block w-full rounded-[6px] px-3 py-2 text-left text-[11px] font-semibold tracking-[0.14em]" style={{ color: H.gold2 }}>MANUAL TRADE</button>}
            {!isReplay && <button onClick={() => { setMenuOpen(false); window.dispatchEvent(new CustomEvent("cc:open-broker")); }} className="atlas-pocket-account">Connected account</button>}
          </div>
        )}
      </header>

      {/* ── THE STRIP: price · source · freshness · session · connection · automation ── */}
      <div data-tour="price" className="atlas-price-strip mb-[8px] shrink-0 overflow-hidden rounded-[10px]"
        style={{ background: `linear-gradient(180deg, ${H.panel2} 0%, ${H.panel} 100%)`, border: `1px solid ${H.lineHi}`, boxShadow: "0 0 22px rgba(var(--cc-00c7e8-rgb,0,199,232),0.06)" }}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-1.5 xl:flex-nowrap xl:gap-x-5">
          <div className="flex min-w-0 shrink-0 items-center gap-3">
            <span className="hidden sm:block"><GoldBars /></span>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold tracking-[0.1em]" style={{ color: H.text }}>XAUUSD <span className="font-normal tracking-normal" style={{ color: H.mut }}>Gold spot / USD</span></p>
              <p className="flex items-baseline gap-2 whitespace-nowrap">
                <span data-price="" className={`text-[25px] font-semibold leading-none tabular-nums xl:text-[26px] ${flash === "up" ? "hud-flash-up" : flash === "dn" ? "hud-flash-dn" : ""}`} style={{ letterSpacing: "0.01em" }}>
                  {headPrice != null ? headPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}
                </span>
                <span className="text-[11.5px] font-semibold tabular-nums" style={{ color: change == null ? H.mut : change >= 0 ? H.green : H.red }}
                  title="Change against the New York daily open, from the engine's levels">
                  {change == null ? "vs open —" : `${change >= 0 ? "▲ +" : "▼ "}${change.toFixed(2)} (${change >= 0 ? "+" : ""}${intel?.day.changePct?.toFixed(2)}%)`}
                </span>
              </p>
            </div>
          </div>
          <span className="hidden min-[1440px]:block"><Sparkline values={spark} color={change != null && change < 0 ? H.red : H.green} w={84} h={28} /></span>

          {/* phone: one compact line */}
          <p className="atlas-quote-summary w-full text-[10.5px] leading-snug md:hidden" style={{ color: H.mut }} title={feedTitle}>
            {feed.provider} · {feed.quoteType} · <span style={{ color: feedCol }}>quote {quoteAge}</span> · analysis {isReplay ? "recorded" : analysisAgeMs != null ? `${ageShort(analysisAgeMs)} old` : "—"} · {words(d?.session)}
          </p>

          {/* tablet and desktop: labelled facts */}
          <div className="atlas-source-facts hidden min-w-0 flex-1 items-center gap-x-4 gap-y-1 md:flex md:flex-wrap xl:flex-nowrap xl:gap-x-5">
            <Fact k="Source" title={`${feed.provider} · ${feed.symbol} composite (${feed.quoteType}). A composite spot price — not a broker's executable bid or ask.`}
              v={<><span className="min-[1536px]:hidden">{feed.provider} · {feed.quoteType}</span><span className="hidden min-[1536px]:inline">{feed.provider} · {feed.symbol} composite ({feed.quoteType})</span></>} />
            <Fact k="Quote" title={feedTitle} v={<span style={{ color: feedCol }}>{feed.receivedTs != null && feed.status !== "demo" ? `${hhmmss(feed.receivedTs)} · ${quoteAge}` : quoteAge}</span>} />
            <Fact k="Analysis" title={`Which analysis everything else on the desk is: engine ${d?.analysis?.analysisVersion ?? "—"}${d?.analysis?.snapshotId != null ? `, snapshot #${d.analysis.snapshotId}` : ""}. A quote moves faster than a conclusion — the two carry their own times.`}
              v={analysisAt != null ? `${hhmmss(analysisAt)}${isReplay ? " · recorded" : analysisAgeMs != null ? ` · ${ageShort(analysisAgeMs)}` : ""}` : "—"} />
            <Fact k="Session" v={<>{cap(words(d?.session))}<span style={{ color: d?.marketOpen ? H.green : H.mut }}> · {d?.marketOpen === false ? "closed" : d?.marketOpen ? "open" : "—"}</span></>} />
            <Fact k="Connection" title={feed.reason} v={connection} />
            <div className="hidden min-[1536px]:block">
              <Fact k="Day H / L" v={intel?.day.high != null ? `${fmt2(intel.day.high)} / ${fmt2(intel.day.low)}` : "—"} title={intel?.day.range != null ? `Range ${fmt2(intel.day.range)}${d?.spread != null ? ` · spread ${fmt2(d.spread)}` : ""}` : undefined} />
            </div>
          </div>

          {isSimple && toFloor && <span className="atlas-quote-caption">{isReplay ? "Recorded quote" : feed.status === "live" ? "Quote · " + quoteAge : FEED_STATUS_WORD[feed.status]}</span>}
          {/* automation — honest about what the screen can know */}
          <button data-tour="automation" onClick={() => (isReplay ? null : setProfileOpen(true))} title={`${auto.word} — ${auto.detail}. Opens risk, styles and automation.`}
            className="ml-auto inline-flex shrink-0 items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left transition hover:brightness-110"
            style={{ border: "1px solid rgba(var(--cc-ffd875-rgb,255,216,117),0.45)", background: "linear-gradient(180deg, rgba(var(--cc-d5a93d-rgb,213,169,61),0.14), rgba(var(--cc-d5a93d-rgb,213,169,61),0.04))" }}>
            <Zap className="h-4 w-4 shrink-0" style={{ color: toneCol(auto.tone) }} />
            <span className="min-w-0">
              <span className="block text-[8px] font-semibold uppercase tracking-[0.16em]" style={{ color: H.mut }}>Automation</span>
              <span className="block whitespace-nowrap text-[10.5px] font-bold tracking-[0.08em]" style={{ color: toneCol(auto.tone) }} data-automation="">{auto.word}</span>
            </span>
          </button>
        </div>
      </div>

      {/* ── notices: replay, blockers, consent, and the in-place error banner ── */}
      {(isReplay || d?.reason || hardBlock || (consent && !consent.signed) || err) && (
        <div className="atlas-notices mb-[8px] flex shrink-0 flex-wrap gap-2">
          {err && (
            <div role="alert" data-error-banner="" className="flex w-full flex-wrap items-center gap-2 rounded-[8px] px-3 py-1.5 text-[11.5px]"
              style={{ border: `1px solid color-mix(in srgb, ${H.red} 40%, transparent)`, background: "rgba(var(--cc-ff5364-rgb,255,83,100),0.08)", color: H.text }}>
              <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: H.red }} />
              <span className="min-w-0 flex-1">
                <b style={{ color: H.red }}>{err.msg}</b>{" "}
                {d && goodAt
                  ? <span style={{ color: H.mut }}>Showing the last good read from {hhmmss(goodAt)}{now ? ` (${ageShort(now - goodAt)} ago)` : ""} — it is not updating.</span>
                  : <span style={{ color: H.mut }}>Nothing has loaded yet.</span>}
              </span>
              {err.code === 401 && <a href="/login" className="rounded-[6px] px-3 py-1 text-[10.5px] font-bold tracking-[0.1em]" style={{ color: H.gold3, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.5)" }}>SIGN IN</a>}
              <button onClick={retry} disabled={retrying} className="inline-flex items-center gap-1.5 rounded-[6px] px-3 py-1 text-[10.5px] font-bold tracking-[0.1em] disabled:opacity-60"
                style={{ color: H.gold3, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.5)", background: "rgba(var(--cc-d5a93d-rgb,213,169,61),0.1)" }}>
                <RefreshCw className={`h-3 w-3 ${retrying ? "animate-spin" : ""}`} />{retrying ? "RETRYING…" : "RETRY"}
              </button>
            </div>
          )}
          {isReplay && <Notice color={H.gold2}>{isSimple && toFloor ? "Replay · recorded gold prices" : "REPLAY — recorded XAUUSD stepped through the live engine. This is not the market."}</Notice>}
          {!isReplay && (hardBlock || d?.reason) && <span className={!hardBlock && mobileClosed ? "atlas-closed-notice" : undefined}><Notice color={H.gold2}>{d?.blockers?.[0]?.detail ?? d?.reason}</Notice></span>}
          {consent && !consent.signed && (
            <button onClick={() => setConsentOpen(true)}><Notice color={H.red}>{consent.stale ? "Risk disclosure updated — sign the new version to keep trading." : "Risk disclosure not signed — you can read the market and talk to ATLAS, but not trade. Tap to read and sign."}</Notice></button>
          )}
        </div>
      )}

      {/* ── MAIN GRID ─────────────────────────────────────────────────── */}
      {toFloor && <section className="atlas-clear-brief" aria-label="Atlas gold briefing">
        {isSimple ? <MarketStory market="Gold" lean direction={storyDirection(read?.lean)}
          stage={read?.setupStage === "in_trade" ? "inTrade" : read?.setupStage === "ready" ? "review" : read?.setupStage === "developing" ? "forming" : "looking"}
          feed={isReplay ? "recorded" : mobileClosed ? "closed" : err ? "delayed" : !read ? "loading" : feed.status !== "live" || analysisAgeMs == null || analysisAgeMs > 180_000 ? "delayed" : "current"}
          next={simpleWatch} stamp={isReplay ? "Replay" : undefined}/> : <div className="atlas-clear-main">
          <div className="atlas-clear-meta">
            <span><i data-live={feed.status === "live" && !err && !mobileClosed} />{mobileReadStatus}</span>
            <span title={feedTitle}>XAU/USD · {quoteAge}</span>
          </div>
          <div className="atlas-clear-direction" data-bias={mobileClosed || !read || err ? "mixed" : atlasVisionBias}>
            <div className="atlas-direction-orb" aria-hidden="true">
              <svg viewBox="0 0 80 80" fill="none"><circle cx="40" cy="40" r="36"/><circle cx="40" cy="40" r="29" strokeDasharray="2 5"/><circle cx="40" cy="40" r="20"/></svg>
              {mobileClosed || !read || err ? <ArrowLeftRight/> : atlasVisionBias === "buy" ? <ArrowUpRight/> : atlasVisionBias === "sell" ? <ArrowDownRight/> : <ArrowLeftRight/>}
            </div>
            <div className="atlas-direction-copy"><span>{err ? "Last market direction" : "Market direction"}</span><h2>{mobileClosed ? "Market closed" : read ? leanLabel(read.lean) : "Awaiting analysis"}</h2>{read?.strength && !mobileClosed && <small>{cap(read.strength)} directional evidence</small>}</div>
            <div className="atlas-direction-quote"><span>{feed.status === "live" && !err && !mobileClosed ? "Live gold price" : "Last available price"}</span><strong>{headPrice == null ? "—" : fmt2(headPrice)}</strong><small>USD / oz</small></div>
          </div>
          <p className="atlas-clear-summary">{mobileReadTitle}</p>
          {read && <details className="atlas-clear-details"><summary>Full gold briefing and evidence</summary><p>{read.summary}</p><p>EVIDENCE STRENGTH: {read.score == null ? "—" : `${Math.abs(read.score)}/100`} · Directional agreement, not the probability of a winning trade.</p></details>}
          <div className="atlas-strength" aria-label={directionScore == null ? "Evidence balance unavailable" : "Signed evidence balance " + directionScore + " out of 100"}>
            <div className="atlas-strength-head"><span>Directional evidence</span><strong>{directionScore == null ? "—" : (directionScore > 0 ? "+" : "") + directionScore + " / 100"}</strong></div>
            <div className="atlas-strength-track" aria-hidden="true"><i className="atlas-strength-center"/>{directionScore != null && <i className="atlas-strength-mark" style={{left: ((directionScore + 100) / 2) + "%"}}/>}</div>
            <div className="atlas-strength-labels"><span>Bearish</span><span>Balanced</span><span>Bullish</span></div>
          </div>
          <div className="atlas-clear-facts">
            <div><span>Trend · {read?.htfTrend.tf ?? "—"}</span><strong>{cap(words(read?.htfTrend.state))}</strong></div>
            <div><span>Momentum</span><strong>{cap(words(read?.momentum.state))}</strong></div>
            <div><span>Setup status</span><strong>{mobileClosed ? "Closed" : err ? "Last read" : !read ? "Waiting" : read.setupStage === "ready" ? "Ready to review" : read.setupStage === "in_trade" ? "In trade" : read.setupStage === "none" ? "No valid setup" : "Watching"}</strong></div>
          </div>
          <small className="atlas-clear-age">Analysis: {freshness} · Direction is not an entry.</small>
        </div>}
        <div className="atlas-clear-action">
          <BriefSection className="atlas-conditions-disclosure">{isSimple && <summary>Show levels on chart</summary>}
          <div className="atlas-clear-conditions">
            <button type="button" disabled={mobileClosed || !read?.nextWatch?.ref} onClick={() => { if (read?.nextWatch?.ref) pointAt({ ref: read.nextWatch.ref, label: "Atlas is watching" }); }}><span><Target size={14} aria-hidden="true"/> What Atlas is watching</span><strong>{mobileClosed ? mobileWatch : read?.nextWatch?.text ?? mobileWatch}</strong></button>
            <button type="button" disabled={mobileClosed || !read?.invalidation || (!read.invalidation.ref && read.invalidation.price == null)} onClick={() => { if (read?.invalidation) pointAt({ ref: read.invalidation.ref, price: read.invalidation.price ?? undefined, label: "Changes the view" }); }}><span><AlertTriangle size={14} aria-hidden="true"/> What changes the view</span><strong>{mobileClosed ? mobileInvalidation : read?.invalidation?.text ?? mobileInvalidation}</strong></button>
          </div>
          </BriefSection>
          <button type="button" className="atlas-clear-generate" data-generate-primary="" onClick={generate}><Sparkles size={22} aria-hidden="true" /><span><strong>Generate Gold Signal</strong>{!isSimple && <small>Entry · Stop loss · Take profits</small>}</span><ChevronRight size={20} aria-hidden="true" /></button>
          {!isSimple && <small className="atlas-clear-disclaimer">Uses Atlas’s existing gold engine. May return no valid trade. Does not place an order.</small>}
          <div className="atlas-clear-secondary">
            <button type="button" data-atlas-chat-trigger="" data-tour="dock" aria-expanded={sheetOpen} aria-controls="atlas-desk-conversation" onClick={() => openTalk("CHAT")}><MessageCircle size={16} aria-hidden="true" />Ask Atlas</button>
            {!isReplay && <button type="button" aria-pressed={onCall} onClick={tapCore}>{onCall ? <Square size={15} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}{onCall ? "End voice" : "Voice"}</button>}
            <button type="button" className="atlas-simple-explain" onClick={() => ask("Explain the current gold direction, the next entry condition and the price that would invalidate it. Show the evidence on the chart.")}><Zap size={16} aria-hidden="true" />Explain the chart</button>
            <button type="button" className="atlas-vision-tools" aria-expanded={mobileChartTools} onClick={() => setMobileChartTools(x => !x)}><SlidersHorizontal size={15} aria-hidden="true" />Chart controls</button>
            {shownIdea && <button type="button" onClick={openIdea}>Last signal<ChevronRight size={15}/></button>}
          </div>
          {(!isSimple || shownIdea || trade?.active || !!trade?.unmanaged?.length) && <SimplePlan idea={shownIdea} trade={trade ?? null} now={now} replay={isReplay}
            readUnavailable={!!err || mobileClosed || feed.status !== "live"}
            onReview={openIdea} onManage={() => setDrawer("trade")} />}
        </div>
        <BriefSection className="atlas-clear-alignment atlas-alignment-disclosure">{isSimple && <summary>View timeframes</summary>}
          <div className="atlas-clear-alignment-heading"><span>Timeframe alignment</span><small>{intel ? intel.alignment.agree + " of " + intel.alignment.rows.length + " agree" : "Awaiting data"}</small></div>
          <div className="atlas-clear-frames" role="group" aria-label="Chart timeframe and market trend">
            {TF_BTNS.map((b) => {
              const r = intel?.alignment.rows.find(x => x.tf === b.id);
              return <button key={b.id} type="button" aria-pressed={tf === b.id} onClick={() => { setTf(b.id); scrollToChart(); }} data-trend={r?.dir ?? "neutral"}><span>{b.label}</span><strong>{r?.dir === "up" ? <ArrowUpRight size={16}/> : r?.dir === "down" ? <ArrowDownRight size={16}/> : <ArrowLeftRight size={16}/>} {r?.word ?? "No read"}</strong></button>;
            })}
          </div>
        </BriefSection>
      </section>}
      <div className="hud-grid">
        {/* LEFT — the read, the timeframes, the levels */}
        <div className="hud-col hud-left">
          <ReadCard className="hud-read" read={read} analysisAt={analysisAt} analysisAgeMs={analysisAgeMs} replay={isReplay} onPoint={pointAt}
            briefing={toFloor ? { closed: d?.marketOpen === false } : undefined}
            onExplain={() => ask("Explain your current read in detail: what you think, why, what changed, what you're watching, what would invalidate it and what would strengthen it.")} />

          <HudPanel className="hud-tf" tour="tf" title="TIMEFRAME ALIGNMENT" icon={<Layers className="h-3.5 w-3.5" />}
            right={<span className="text-[9.5px] font-bold tracking-[0.14em]" style={{ color: intel?.alignment.bias === "BEARISH BIAS" ? H.red : intel?.alignment.bias === "BULLISH BIAS" ? H.green : H.gold2 }}>{intel?.alignment.bias ?? "NO READ"}</span>}
            bodyClass="flex flex-col px-3 pb-2">
            <div className="grid grid-cols-5 gap-1.5">
              {["1d", "4h", "1h", "15m", "5m"].map((k) => {
                const r = intel?.alignment.rows.find((x) => x.tf === k);
                const col = r ? (r.dir === "down" ? H.red : r.dir === "up" ? H.green : H.mut) : H.mut2;
                return (
                  <div key={k} title={r ? words(r.state) : "Not enough closed bars"} className="flex flex-col items-center justify-center rounded-[6px] py-1" style={{ border: `1px solid ${H.line}`, background: "rgba(var(--cc-03070b-rgb,3,7,11),0.5)" }}>
                    <p className="text-[11.5px] font-semibold">{k === "1d" ? "1D" : k.toUpperCase()}</p>
                    <p className="max-w-full truncate px-1 text-[9.5px]" style={{ color: col }}>{r?.word ?? "No read"}</p>
                    <p className="text-[12px] leading-none" style={{ color: col }}>{!r ? "·" : r.dir === "down" ? "⌄" : r.dir === "up" ? "⌃" : "—"}</p>
                  </div>
                );
              })}
            </div>
            <p className="mt-1.5 text-center text-[8.5px] tracking-[0.14em]" style={{ color: H.mut }}>
              {intel ? `${intel.alignment.agree} OF ${intel.alignment.rows.length} AGREE · DISAGREEMENT SHOWN` : "STRONGER ALIGNMENT = CLEARER READ"}
            </p>
          </HudPanel>

          <HudPanel className="hud-levels" tour="levels" title="KEY LEVELS" icon={<Target className="h-3.5 w-3.5" />}
            right={<button onClick={() => setDrawer("alerts")} className="inline-flex items-center gap-1 rounded-[5px] px-2 py-[2px] text-[9px] font-bold tracking-[0.12em]" style={{ color: H.gold2, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.45)" }}><Bell className="h-3 w-3" />ALERTS</button>}
            bodyClass="hud-scroll overflow-y-auto px-2 pb-2">
            {(intel?.keyLevels ?? []).map((l, i) => {
              const isPx = l.role === "price";
              const col = isPx ? H.gold3 : l.role === "invalidation" ? H.red : l.watched || l.role === "watch" ? H.gold2 : l.role === "resistance" ? "#E7A0A7" : "#9FE3C8";
              const isPinned = !isPx && pinned != null && Math.abs(pinned.price - l.price) < 0.01;
              return (
                <button key={i} type="button" title={isPx ? "The price at the last analysis" : "Mark this level on the chart"}
                  onClick={() => { if (!isPx) { setPinned(isPinned ? null : { price: l.price, label: cap(l.label) }); if (!isPinned) scrollToChart(); } }}
                  className="flex w-full items-center gap-3 rounded-[5px] px-2 py-[3px] text-left text-[11px] transition hover:brightness-125"
                  style={isPx
                    ? { border: `1px solid ${H.gold2}`, background: "rgba(var(--cc-d5a93d-rgb,213,169,61),0.1)", boxShadow: "0 0 10px rgba(var(--cc-d5a93d-rgb,213,169,61),0.2)" }
                    : isPinned ? { border: `1px solid ${H.cyan2}`, background: "rgba(var(--cc-00c7e8-rgb,0,199,232),0.08)" } : { border: "1px solid transparent" }}>
                  <span className="w-[66px] font-semibold tabular-nums" style={{ color: isPx ? H.gold3 : H.text }}>{fmt2(l.price)}</span>
                  <span className="min-w-0 flex-1 truncate" style={{ color: isPx ? H.gold3 : H.mut }} title={l.label}>{cap(l.label)}</span>
                  <span className="shrink-0 text-[10px]" style={{ color: isPinned ? H.cyan2 : col }}>{isPx ? "→" : isPinned ? "pinned" : l.watched || l.role === "watch" ? "● watch" : l.role === "invalidation" ? "✕ fails" : "•".repeat(Math.max(1, 4 - Math.min(3, Math.floor(Math.abs(l.price - (d?.price ?? l.price)) / Math.max(1, (intel?.volatility.atr ?? 5)))) ))}</span>
                </button>
              );
            })}
            {!intel?.keyLevels?.length && <p className="px-2 py-2 text-[11px]" style={{ color: H.mut }}>Levels appear with the first market read.</p>}
          </HudPanel>
        </div>

        {/* CENTRE — the chart, the indicators folded, the scenarios */}
        <div className="hud-col hud-center">
          <div ref={chartPanelRef} className="hud-chart min-h-0">
            <HudPanel tour="chart" hi className="h-full" bodyClass="flex h-full flex-col">
              <div ref={chartRef} className="flex h-full min-h-0 flex-col" style={{ background: H.panel }}>
                <div className="atlas-chart-toolbar hud-scroll flex shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b px-2 py-1.5" style={{ borderColor: H.lineSoft }}>
                  <div className="flex shrink-0 items-center gap-0.5 rounded-[7px] p-0.5" style={{ border: `1px solid ${H.line}` }} role="group" aria-label="Chart timeframe">
                    {TF_BTNS.map((b) => (
                      <button key={b.id} title={`${b.id} candles`} aria-pressed={tf === b.id}
                        onClick={() => setTf(b.id)}
                        className="rounded-[5px] px-2 py-1 text-[11px] transition sm:px-2.5"
                        style={{ color: tf === b.id ? H.gold3 : H.mut, border: tf === b.id ? "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.55)" : "1px solid transparent", background: tf === b.id ? "rgba(var(--cc-d5a93d-rgb,213,169,61),0.1)" : "transparent" }}>{b.label}</button>
                    ))}
                  </div>
                  {/* One Generate per screen in the redesign preview (owner 11-21 brief §7): the top bar's on a desk, the
                      dock's on a phone. This third copy beside the timeframes is the classic layout's. */}
                  <button onClick={generate} data-generate-chart="" title="ATLAS's engine gives you its trade idea and where to enter"
                    className={`${toFloor ? "!hidden " : ""}inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[10px] font-black tracking-[0.12em] transition hover:brightness-110`}
                    style={{ color: H.gold3, border: "1px solid rgba(var(--cc-ffd875-rgb,255,216,117),0.7)", background: "linear-gradient(180deg, rgba(var(--cc-d5a93d-rgb,213,169,61),0.22), rgba(var(--cc-d5a93d-rgb,213,169,61),0.06))", boxShadow: "0 0 12px rgba(var(--cc-d5a93d-rgb,213,169,61),0.25)" }}>
                    <Sparkles className="h-3.5 w-3.5" />GENERATE
                  </button>
                  {shownIdea && (
                    <button onClick={openIdea} data-idea-pill="" className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[9.5px] font-bold tracking-[0.08em]"
                      style={{ color: shownIdea.side === "buy" ? H.green : H.red, border: `1px solid color-mix(in srgb, ${shownIdea.side === "buy" ? H.green : H.red} 53%, transparent)`, background: "rgba(0,0,0,0.3)" }}>
                      IDEA · {shownIdea.side === "buy" ? "BUY" : "SELL"} {shownIdea.entry ? fmt2(shownIdea.entry.price) : ""} ▸
                    </button>
                  )}
                  <span data-hud-advanced="" className="inline-flex items-center gap-1">
                    <ToolBtn icon={<BarChart3 className="h-3.5 w-3.5" />} label="Watch lines" title="ATLAS's watched levels and the price its thesis fails at" on={watchLines} onClick={() => setWatchLines((x) => !x)} />
                    <ToolBtn icon={<Sparkles className="h-3.5 w-3.5" style={{ color: H.gold2 }} />} label="ATLAS overlays" title="Structure events and ATLAS's conditional path" on={overlays} onClick={() => setOverlays((x) => !x)} />
                    <ToolBtn icon={<Layers className="h-3.5 w-3.5" />} label="Liquidity zones" title="Candidate liquidity zones — inferred from structure, not an order book" on={liquidity} onClick={() => setLiquidity((x) => !x)} />
                  </span>
                  {setupPill && (
                    <button onClick={() => setDrawer("trade")} className="ml-1 inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[9.5px] font-bold tracking-[0.08em] hud-in"
                      style={{ color: setupPill.color, border: `1px solid ${setupPill.color}`, background: "rgba(0,0,0,0.3)", boxShadow: `0 0 12px ${alpha(setupPill.color, "55")}` }}>
                      <LiveDot color={setupPill.color} size={5} />{setupPill.text} ▸
                    </button>
                  )}
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <button aria-label="Atlas settings" title="Risk, styles and automation" onClick={() => !isReplay && setProfileOpen(true)} className="p-1" style={{ color: H.mut }}><Settings className="h-4 w-4" /></button>
                    <button aria-label="Fullscreen" title="Fullscreen chart" onClick={() => { const el = chartRef.current; if (el) void (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen()); }} className="p-1" style={{ color: H.mut }}><Maximize2 className="h-4 w-4" /></button>
                  </div>
                </div>
                {/* ATLAS ON THE CHART: show what it said, ask about a candle, your own line, clear its drawings. */}
                <div className="hud-scroll flex shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b px-2 py-1" style={{ borderColor: H.lineSoft }} data-atlas-controls="">
                  <span className="mr-0.5 shrink-0 text-[8.5px] font-bold tracking-[0.16em]" style={{ color: H.cyan2 }}>ATLAS</span>
                  <CtlBtn onClick={showMe} title="Step through what ATLAS's last answer pointed at, on the chart" data-ctl="show">Show me{ex.status === "showing" && ex.explanation ? ` ${ex.segment + 1}/${ex.explanation.segments.length}` : ""}</CtlBtn>
                  <CtlBtn onClick={() => chartCmd({ type: "explain_candle" })} title="Ask about the candle you tapped — or the one forming now" data-ctl="candle">Explain this candle</CtlBtn>
                  <CtlBtn onClick={() => askAtlas("What would change your view right now? Show me the level on the chart.")} title="What would make ATLAS change its mind" data-ctl="view">What changes your view?</CtlBtn>
                  <CtlBtn onClick={() => { chartCmd({ type: "clear_atlas" }); setSelectedScenario(null); }} title="Remove everything ATLAS drew. Your own lines stay." data-ctl="clear-atlas">Clear Atlas drawings</CtlBtn>
                  <CtlBtn onClick={() => chartCmd({ type: "to_live" })} title="Back to the newest candle" data-ctl="live">Return to live</CtlBtn>
                  <span className="mx-0.5 h-3 w-px shrink-0" style={{ background: H.line }} aria-hidden />
                  <CtlBtn onClick={() => setDrawMode((x) => !x)} active={drawMode} tone="violet" title="Place a line of your own. ATLAS never moves or clears it." data-ctl="draw"><PenLine className="h-3 w-3" />{drawMode ? "Tap the chart…" : "Draw a line"}</CtlBtn>
                  {myLines.length > 0 && <CtlBtn onClick={() => userDrawings.clear()} tone="violet" title="Remove your own lines" data-ctl="clear-mine">Clear my lines ({myLines.length})</CtlBtn>}
                </div>
                <div className="min-h-0 flex-1 px-1 pt-1">
                  <GoldChart
                    bars={chartBars} price={d?.price ?? null} focused={isSimple} markers={isSimple ? markers.slice(0, 1) : markers}
                    zones={isSimple ? simpleZones : zones} lines={isSimple ? simpleLines : lines}
                    path={isSimple ? null : pathPts} pathLabel={intel?.path?.label ?? "Atlas scenario"}
                    showOverlays={overlays} showLiquidity={liquidity}
                    tfLabel={`XAUUSD · ${tfWord}`}
                    activityLabel={chartBars.some((b) => b.v && b.v > 0) ? "Activity · tick volume" : "Activity · bar range (spot gold has no traded volume)"}
                    tf={tf} ticks={lf.recentTicks} feed={lf.feed}
                    barsAsOf={tf === "5m" || isReplay ? d?.at ?? null : tfBarsAt}
                    levels={d?.levelsAll ?? d?.levels} scenarios={d?.scenarios}
                    drawMode={drawMode} onDrew={() => setDrawMode(false)} onAsk={askAtlas} ownClear={false}
                  />
                </div>
              </div>
            </HudPanel>
          </div>

          {toFloor && <div className="atlas-pocket-followthrough">
            <div className="atlas-pocket-timeframes" role="group" aria-label="Gold chart timeframe">
              {TF_BTNS.map((b) => <button key={b.id} type="button" aria-pressed={tf === b.id} onClick={() => setTf(b.id)}>{b.label}</button>)}
            </div>
            <div className="atlas-pocket-conditions atlas-duplicate-conditions">
              <button type="button" className="atlas-pocket-condition" disabled={mobileClosed || !read?.nextWatch?.ref} onClick={() => { if (read?.nextWatch?.ref) pointAt({ ref: read.nextWatch.ref, label: "Atlas is watching" }); }}>
                <span>Watching next</span><strong>{mobileWatch}</strong>
              </button>
              <button type="button" className="atlas-pocket-condition" disabled={mobileClosed || !read?.invalidation || (!read.invalidation.ref && read.invalidation.price == null)} onClick={() => { if (read?.invalidation) pointAt({ ref: read.invalidation.ref, price: read.invalidation.price ?? undefined, label: "Changes the view" }); }}>
                <span>Changes the view</span><strong>{mobileInvalidation}</strong>
              </button>
            </div>
            {trade?.active && <button type="button" className="atlas-pocket-position" onClick={() => setDrawer("trade")}><span>Open {trade.side} position</span><span>{trade.metrics ? `${trade.metrics.pips >= 0 ? "+" : ""}${Math.round(trade.metrics.pips)} pips` : "View trade"}<ChevronRight /></span></button>}
            {shownIdea && <button type="button" className="atlas-pocket-position" onClick={openIdea}><span>Your gold setup</span><ChevronRight /></button>}
            <button type="button" className="atlas-pocket-analysis" aria-expanded={mobileAnalysis} onClick={() => setMobileAnalysis((x) => !x)}><span>{mobileAnalysis ? "Hide analysis" : "View analysis"}</span>{mobileAnalysis ? <ChevronUp /> : <ChevronRight />}</button>
            <button type="button" className="atlas-pocket-generate" data-generate-pocket="" onClick={generate}><Sparkles />Generate Gold Signal</button>
          </div>}

          <IndicatorsPanel className="hud-ind" d={d} open={indicatorsOpen} onToggle={() => setIndicatorsOpen((x) => !x)} freshness={freshness} />

          <ScenarioCards className="hud-scen" scenarios={d ? d.scenarios ?? [] : null} selectedId={selectedScenario}
            onShow={showScenario} onPoint={pointAt} now={now} replay={isReplay} />
        </div>

        {/* RIGHT — the copilot (a sheet below 1280 px) */}
        <div id="atlas-desk-conversation" className="hud-col hud-right">
          <HudPanel className={`hud-talk ${sheetOpen ? "is-open" : ""} ${sheetTall ? "is-tall" : ""}`} tour={stacked && !sheetOpen ? undefined : "talk"} title="TALK WITH ATLAS" icon={<Mic className="h-3.5 w-3.5" />}
            right={
              <span className="flex items-center gap-2">
                <span data-talk-state={talk.tone} className="inline-flex items-center gap-1.5 text-[10px]" style={{ color: talk.tone === "live" ? H.green : talk.tone === "busy" ? H.cyan2 : talk.tone === "warn" ? H.gold2 : H.mut }}>
                  {talk.tone === "live" ? <LiveDot size={5} /> : <span className="h-[5px] w-[5px] rounded-full" style={{ background: talk.tone === "busy" ? H.cyan2 : talk.tone === "warn" ? H.gold2 : H.mut2 }} />}
                  {talk.label}
                </span>
                {!toFloor && <button onClick={() => setSheetTall((x) => !x)} aria-label={sheetTall ? "Shrink the transcript so the chart shows" : "Expand the transcript"} data-sheet-size={sheetTall ? "tall" : "compact"}
                  className="grid h-7 w-7 place-items-center rounded-[6px] xl:hidden" style={{ color: H.cyan2, border: "1px solid rgba(var(--cc-27d7f2-rgb,39,215,242),0.4)" }}>{sheetTall ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}</button>}
                <button type="button" ref={closeTalkButton} onClick={closeTalk} aria-label="Close Atlas conversation" className={`atlas-talk-close grid h-7 w-7 place-items-center rounded-[6px] ${toFloor ? "" : "xl:hidden"}`} style={{ color: H.mut, border: `1px solid ${H.line}` }}><X className="h-4 w-4" /></button>
              </span>
            }
            bodyClass="flex h-full flex-col">
            {/* the ATLAS core: tap to talk (the compact sheet on a phone leaves it to the dock, to keep the room for words) */}
            <div className={`atlas-talk-core shrink-0 items-center gap-3 px-3 pb-2 ${stacked && !sheetTall ? "hidden" : "flex"}`}>
              <button type="button" onClick={tapCore} aria-label={onCall ? "End the conversation with ATLAS" : "Talk to ATLAS"} title={onCall ? "Tap to end" : "Tap to talk to ATLAS"}
                data-tour={stacked && !sheetOpen ? undefined : "core"} className="group relative grid shrink-0 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60">
                <BrainOrb state={voiceMode === "listening" || voiceMode === "muted" ? "listening" : voiceMode ? "speaking" : orbState}
                  intensity={d?.intensity ?? 0} alive={alive} pulseKey={read?.since ?? thesis?.id ?? null} size={82}
                  voice={voiceMode ? { mode: voiceMode, level: voiceLevel } : null} />
              </button>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold tracking-[0.2em]">ATLAS</p>
                {onCall ? (
                  <div className="hud-in">
                    <p className="text-[9px] font-bold tracking-[0.22em]" style={{ color: voiceMode === "listening" ? H.cyan2 : voiceMode === "muted" ? H.gold2 : H.gold3 }} data-voice-activity={vb.activity}>
                      {orbLabelOf(vb.activity)}<span style={{ color: H.mut }}> · TAP THE CORE TO END</span>
                    </p>
                    {vb.you && <p className="mt-0.5 line-clamp-1 text-[10.5px]" style={{ color: H.mut }}>You: &ldquo;{vb.you}&rdquo;</p>}
                    {vb.atlas && <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug" style={{ color: H.text }}>{vb.atlas}</p>}
                    {vb.error && <p className="mt-0.5 line-clamp-2 text-[10px]" style={{ color: H.red }}>{vb.error}</p>}
                  </div>
                ) : (
                  <>
                    <p className="text-[8.5px] tracking-[0.26em]" style={{ color: H.gold2 }}>GOLD INTELLIGENCE CORE</p>
                    {vb.error && vb.status !== "idle"
                      ? <p className="mt-0.5 line-clamp-2 text-[10px]" style={{ color: H.red }}>{vb.error}</p>
                      : <p className="mt-0.5 text-[10.5px]" style={{ color: H.mut }}>{isReplay ? "Voice is off in the replay — chat below." : "Tap the core to talk, or type below."}</p>}
                  </>
                )}
              </div>
            </div>
            {chartPing && stacked && sheetOpen && (
              <button onClick={() => { setChartPing(null); setSheetOpen(false); window.setTimeout(scrollToChart, 280); }}
                className="mx-3 mb-2 shrink-0 rounded-[7px] px-3 py-1.5 text-left text-[11px] font-semibold" style={{ color: H.cyan2, border: "1px solid rgba(var(--cc-27d7f2-rgb,39,215,242),0.45)", background: "rgba(var(--cc-00c7e8-rgb,0,199,232),0.08)" }}>
                ATLAS marked the chart — view it ▸
              </button>
            )}
            <div className="atlas-talk-tabs grid shrink-0 grid-cols-4 gap-1.5 px-3 pb-2">
              {(["CHAT", "VOICE", "ANALYSIS", "SETTINGS"] as TalkTab[]).map((t) => (
                <button key={t} onClick={() => { setTalkTab(t); if (toFloor) { try { window.localStorage.setItem("cc:talk-tab", t); } catch { /* a private window */ } } }} className="rounded-[6px] py-1 text-[9.5px] font-semibold tracking-[0.14em]"
                  style={{ color: talkTab === t ? H.gold3 : H.mut, border: `1px solid ${talkTab === t ? "rgba(var(--cc-e7c467-rgb,231,196,103),0.6)" : H.line}`, background: talkTab === t ? "rgba(var(--cc-d5a93d-rgb,213,169,61),0.12)" : "transparent", boxShadow: talkTab === t ? "0 0 10px rgba(var(--cc-d5a93d-rgb,213,169,61),0.2)" : "none" }}>{t}</button>
              ))}
            </div>
            <div className="min-h-0 flex-1 border-t" style={{ borderColor: H.lineSoft }}>
              {/* Chat stays mounted so a conversation survives switching tabs (and closing the sheet). */}
              <div className={talkTab === "CHAT" ? "atlas-chat-body h-full" : "hidden"}>
                <BrainConsole variant="hud" keyboardActive={talkTab === "CHAT" && (sheetOpen || (!toFloor && !stacked))} announce={announce} onUiAction={onUiAction} mode={mode} onModeChange={setMode} live={!!d?.live} askSignal={askSignal} onActivity={onActivity}
                  chartTf={tf}
                  seen={read ? { snapshotId: read.snapshotId, at: read.at, lean: read.lean } : d?.analysis ? { snapshotId: d.analysis.snapshotId, at: d.analysis.analysisAt } : null}
                  quick={[
                    { label: "What's your read?", q: "What's your read right now, why, and what would change it?" },
                    { label: "Run the scenarios", q: "Run through the scenarios: what's the base case, the alternative, and what would change your view?" },
                    { label: "Key levels", q: "What are the key levels above and below price right now, and which one matters most?" },
                    { label: "Where do timeframes disagree?", q: "What are the timeframes saying, and where do they disagree?" },
                    ...(intel?.structure.nextWatched != null ? [{ label: `Watch ${fmt2(intel.structure.nextWatched)}`, q: `Watch ${fmt2(intel.structure.nextWatched)} for me and tell me when price reaches it.` }] : []),
                    // Help with the rest of the platform — answered whether gold is open or closed (owner 11-21 brief §8).
                    ...(toFloor ? [{ label: "How the tools fit together", q: "Explain the difference between OM AI Plays, GENX, Market Pulse, and FLOW." }] : []),
                  ]} />
              </div>
              {/* Always mounted, only hidden: the ATLAS core starts this line from anywhere on the screen. */}
              <div className={talkTab === "VOICE" ? "hud-scroll h-full overflow-y-auto p-2" : "hidden"}>
                {isReplay ? <p className="p-3 text-[12px]" style={{ color: H.mut }}>Voice is off in the replay.</p> : <VoiceSession onUiAction={onUiAction} live={d} />}
                <p className="px-2 pt-2 text-[10.5px]" style={{ color: H.mut }}>Prefer typing or quick push-to-talk? Use <button className="underline" onClick={() => setTalkTab("CHAT")} style={{ color: H.gold2 }}>Chat</button> — press space to speak there.</p>
              </div>
              {talkTab === "ANALYSIS" && (
                <div className="hud-scroll h-full space-y-3 overflow-y-auto p-3">
                  <LeanJournal items={d?.readHistory} compact />
                  <button onClick={() => openAnalysis("journal")} className="text-[10px] font-bold tracking-[0.12em]" style={{ color: H.gold2 }}>FULL ANALYSIS ▸</button>
                </div>
              )}
              {talkTab === "SETTINGS" && (
                <div className="hud-scroll h-full space-y-3 overflow-y-auto p-3">
                  <div>
                    <p className={LABEL} style={{ color: H.mut }}>Voice commentary — what ATLAS volunteers</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5" data-commentary-mode={vb.commentaryMode}>
                      {COMMENTARY_MODES.map((m) => (
                        <Chip key={m.id} active={vb.commentaryMode === m.id} title={m.hint} onClick={() => { if (!isReplay) voiceBus.setCommentary({ mode: m.id }); }}>{m.label}</Chip>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11px] leading-snug" style={{ color: H.mut }}>{COMMENTARY_MODES.find((m) => m.id === vb.commentaryMode)?.hint}</p>
                    {isReplay && <p className="mt-1 text-[10.5px]" style={{ color: H.gold2 }}>Voice is off in the replay, so commentary can&apos;t be changed here.</p>}
                  </div>
                  <div style={{ opacity: vb.commentaryMode === "copilot" ? 1 : 0.5 }}>
                    <p className={LABEL} style={{ color: H.mut }}>Session copilot — at most one line every</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {COPILOT_COOLDOWNS_MS.map((ms) => (
                        <Chip key={ms} tone="cyan" active={vb.copilotCooldownMs === ms} onClick={() => { if (!isReplay) voiceBus.setCommentary({ copilotCooldownMs: ms }); }}
                          title={vb.commentaryMode === "copilot" ? undefined : "Applies in Session copilot mode"}>{ms < 60_000 ? `${ms / 1000} s` : `${ms / 60_000} min`}</Chip>
                      ))}
                    </div>
                  </div>
                  <div>
                    {/* The chat console is text only and always posts ATLAS's announcements; the one thing its mode
                        changes is a written read on a timer — so that is the only choice offered. */}
                    <p className={LABEL} style={{ color: H.mut }}>Scheduled written read in chat</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {BRIEFING_CHOICES.map((c) => (
                        <Chip key={c.id} active={mode === c.id} onClick={() => setMode(c.id)} title={VOICE_MODES.find((m) => m.id === c.id)?.hint}>{c.label}</Chip>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11px]" style={{ color: H.mut }}>
                      {mode === "briefing_1m" || mode === "briefing_5m" ? `${VOICE_MODES.find((m) => m.id === mode)?.hint} Live market only.` : "Off — ATLAS writes when you ask, and posts its own alerts."}
                    </p>
                  </div>
                  <div data-measured="">
                    <p className={LABEL} style={{ color: H.mut }}>Measured on this screen</p>
                    <div className="mt-1.5 space-y-1 text-[11px] tabular-nums" style={{ color: H.text }}>
                      <p><span style={{ color: H.mut }}>Quote → screen</span> {isReplay ? "replay — nothing streamed" : quoteDelay ? `${quoteDelay.ms} ms (median of the last ${quoteDelay.n} quotes, ${lf.polling ? `polled every ${FEED_POLL_MS / 1000} s` : lf.channel === "subscribed" ? "streamed" : "snapshot"})` : "no quote received yet"}</p>
                      <p><span style={{ color: H.mut }}>Quote gaps</span> {lf.stats.lastGapMs != null ? `last ${lf.stats.lastGapMs} ms · longest ${lf.stats.maxGapMs ?? "—"} ms · ${lf.stats.disconnects} reconnect${lf.stats.disconnects === 1 ? "" : "s"}` : "—"}</p>
                      <p><span style={{ color: H.mut }}>Analysis age</span> {isReplay ? "recorded" : analysisAgeMs != null ? ageShort(analysisAgeMs) : "—"}</p>
                      <p><span style={{ color: H.mut }}>Question heard → first audio</span> {vb.firstAudioMs != null ? `${(vb.firstAudioMs / 1000).toFixed(2)} s (last reply; from your question's transcript arriving)` : "no voice reply yet"}</p>
                      {vb.echoesDropped > 0 && <p><span style={{ color: H.mut }}>Own voice ignored</span> {vb.echoesDropped}×</p>}
                    </div>
                    <p className="mt-1 text-[10px] leading-snug" style={{ color: H.mut2 }}>Quote delay is our server&apos;s receipt to this browser, on the server&apos;s clock. The provider&apos;s own timestamp for gold is to the minute, so it cannot measure sub-second lag before that.</p>
                  </div>
                  {!isReplay && <button onClick={() => setProfileOpen(true)} className="rounded-[6px] px-3 py-1.5 text-[10px] font-bold tracking-[0.12em]" style={{ color: H.gold2, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.45)" }}>RISK, STYLES & AUTOMATION ▸</button>}
                </div>
              )}
            </div>
          </HudPanel>
        </div>
      </div>

      {/* ── BOTTOM — the timeline, and the way into the deeper panels ── */}
      <div className="hud-bottom mt-[8px] grid gap-[8px] xl:grid-cols-[minmax(0,1fr)_268px]">
        <Timeline rows={timelineRows} className="hud-timeline" closedAt={(t) => !goldOpenAt(t)} live={alive} />
        <HudPanel tour="deeper" title="DEEPER ANALYSIS" icon={<BookOpen className="h-3 w-3" />} bodyClass="grid grid-cols-2 content-start gap-1.5 px-2.5 pb-2">
          {([
            ["journal", "Lean journal", <BookOpen key="j" className="h-3.5 w-3.5" />],
            ["liquidity", "Liquidity zones", <Radar key="l" className="h-3.5 w-3.5" />],
            ["structure", "Structure", <LineChart key="s" className="h-3.5 w-3.5" />],
            ["context", "Global context", <Globe2 key="c" className="h-3.5 w-3.5" />],
          ] as [AnalysisTab, string, ReactNode][]).map(([id, label, icon]) => (
            <button key={id} onClick={() => openAnalysis(id)} className="flex min-w-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[10.5px] font-semibold transition hover:brightness-125"
              style={{ color: H.text, border: `1px solid ${H.line}`, background: "rgba(var(--cc-03070b-rgb,3,7,11),0.4)" }}>
              <span style={{ color: H.gold2 }}>{icon}</span><span className="truncate">{label}</span>
            </button>
          ))}
        </HudPanel>
      </div>

      {/* ── below 1280 px: the dock that opens the copilot ── */}
      {!toFloor && sheetOpen && sheetTall && <div className="fixed inset-0 z-[49] xl:hidden" style={{ background: "rgba(0,0,0,0.5)" }} onClick={() => setSheetTall(false)} aria-hidden />}
      {!toFloor && <div data-dock="" data-tour={stacked ? "dock" : undefined} className="fixed inset-x-0 bottom-0 z-[45] xl:hidden"
        style={{ background: "linear-gradient(180deg, rgba(var(--cc-050b11-rgb,5,11,17),0.92), rgba(var(--cc-03070b-rgb,3,7,11),0.98))", borderTop: `1px solid ${H.lineHi}`, paddingBottom: "env(safe-area-inset-bottom)", backdropFilter: "blur(8px)" }}>
        {onCall && !sheetOpen && (
          <div className="mx-auto max-w-[760px] px-3 pt-2" data-voice-dock={vb.activity} aria-live="polite">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[9px] font-bold tracking-[0.18em]" style={{ color: voiceMode === "listening" ? H.cyan2 : voiceMode === "muted" ? H.gold2 : H.gold3 }}>
                <LiveDot color={voiceMode === "listening" ? H.cyan2 : H.gold3} size={5} />{orbLabelOf(vb.activity)}
              </span>
              {vb.firstAudioMs != null && <span className="text-[9px] tabular-nums" style={{ color: H.mut2 }} title="Measured on the last reply: from your question's transcript arriving to ATLAS's first audio">first audio {(vb.firstAudioMs / 1000).toFixed(1)} s</span>}
              <span className="ml-auto flex items-center gap-1.5">
                {voiceMode === "speaking" && (
                  <button onClick={() => voiceBus.stopSpeaking()} className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[9.5px] font-bold tracking-[0.1em]" style={{ color: H.red, border: `1px solid color-mix(in srgb, ${H.red} 40%, transparent)` }}><Square className="h-2.5 w-2.5" />STOP</button>
                )}
                <button onClick={() => openTalk("VOICE")} data-dock-transcript="" className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[9.5px] font-bold tracking-[0.1em]" style={{ color: H.cyan2, border: "1px solid rgba(var(--cc-27d7f2-rgb,39,215,242),0.4)" }}>TRANSCRIPT<ChevronUp className="h-3 w-3" /></button>
              </span>
            </div>
            {vb.error ? <p className="mt-1 line-clamp-2 text-[11px]" style={{ color: H.red }}>{vb.error}</p> : (
              <>
                {(vb.partial || vb.you) && <p className="mt-1 line-clamp-1 text-[10.5px]" style={{ color: H.mut }}>You: &ldquo;{vb.partial || vb.you}&rdquo;</p>}
                <p className="mt-0.5 line-clamp-2 min-h-[30px] text-[11.5px] leading-snug" style={{ color: H.text }}>{vb.atlas || (voiceMode === "listening" ? "Listening — ask about gold." : "…")}</p>
              </>
            )}
          </div>
        )}
        <div className="atlas-dock-legacy mx-auto flex max-w-[760px] items-center gap-2 px-3 py-2">
          <button onClick={() => openTalk("CHAT")} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-3 py-2 text-left"
            style={{ border: `1px solid ${H.line}`, background: "rgba(var(--cc-09131d-rgb,9,19,29),0.9)" }} aria-label="Talk to ATLAS">
            <span className="relative grid h-7 w-7 shrink-0 place-items-center rounded-full" style={{ background: "radial-gradient(circle at 40% 35%, var(--cc-ffd875,#FFD875), var(--cc-8a5f12,#8A5F12) 70%)", boxShadow: `0 0 0 2px ${talk.tone === "live" ? "rgba(var(--cc-29dfa6-rgb,41,223,166),0.6)" : "rgba(var(--cc-27d7f2-rgb,39,215,242),0.35)"}, 0 0 10px rgba(var(--cc-ffd875-rgb,255,216,117),0.4)` }}>
              <span className="h-2 w-2 rounded-full" style={{ background: "var(--cc-fff3d0,#FFF3D0)" }} />
            </span>
            <span className="min-w-0">
              <span className="block text-[12.5px] font-semibold" style={{ color: H.text }}>Talk to ATLAS</span>
              <span className="block truncate text-[10px]" style={{ color: talk.tone === "live" ? H.green : talk.tone === "warn" ? H.gold2 : H.mut }}>
                {onCall ? orbLabelOf(vb.activity).toLowerCase() : read ? `${leanLabel(read.lean)} · ${talk.label.toLowerCase()}` : talk.label.toLowerCase()}
              </span>
            </span>
          </button>
          <button onClick={generate} aria-label="Generate a trade idea with ATLAS" data-generate-dock=""
            className="flex h-12 shrink-0 flex-col items-center justify-center gap-0.5 rounded-[10px] px-3"
            style={{ color: "var(--cc-1a1305,#1A1305)", background: "linear-gradient(180deg, var(--cc-ffd875,#FFD875), var(--cc-d5a93d,#D5A93D))", boxShadow: "0 0 14px rgba(var(--cc-d5a93d-rgb,213,169,61),0.35)" }}>
            <Sparkles className="h-4 w-4" /><span className="text-[8.5px] font-black tracking-[0.12em]">GENERATE</span>
          </button>
          <button onClick={tapCore} aria-label={onCall ? "End the voice line" : "Talk to ATLAS by voice"}
            className="relative grid h-12 w-12 shrink-0 place-items-center rounded-full"
            style={{ background: "radial-gradient(circle at 40% 35%, #3A2C0C, #120D04)", border: `2px solid ${onCall ? "var(--cc-ffd875,#FFD875)" : "var(--cc-d5a93d,#D5A93D)"}`, color: "var(--cc-ffd875,#FFD875)", boxShadow: onCall ? "0 0 0 5px rgba(var(--cc-ffd875-rgb,255,216,117),0.12), 0 0 22px rgba(var(--cc-ffd875-rgb,255,216,117),0.5)" : "0 0 14px rgba(var(--cc-d5a93d-rgb,213,169,61),0.35)" }}>
            {onCall && <span className="hud-ping absolute inset-0 rounded-full" style={{ border: "1px solid var(--cc-ffd875,#FFD875)" }} />}
            {onCall ? <X className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>
        </div>
      </div>}

      {/* ── DRAWERS (trade / analysis / alerts / journal) ─────────────── */}
      {/* GENERATE WITH ATLAS — its own drawer, kept mounted so the idea survives closing it. */}
      {ideaMounted && (
        <div className={drawer === "idea" ? "atlas-drawer-overlay fixed inset-0 z-[55] flex justify-end" : "hidden"} style={{ background: "rgba(0,0,0,0.45)" }} onClick={closeDrawer} data-idea-drawer={drawer === "idea" ? "open" : "closed"}>
          <aside className="atlas-mobile-drawer hud-scroll h-full w-full max-w-[620px] overflow-y-auto p-3" style={{ background: H.bg1, borderLeft: `1px solid ${H.lineHi}` }} onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <p className="inline-flex items-center gap-2 text-[12px] font-bold tracking-[0.16em]" style={{ color: H.gold2 }}><Sparkles className="h-3.5 w-3.5" />GENERATE WITH ATLAS</p>
              <button onClick={closeDrawer} aria-label="Close" style={{ color: H.mut }}><X className="h-5 w-5" /></button>
            </div>
            <IdeaPanel endpoint={isReplay ? endpoint : "/api/command-center/idea"} replay={isReplay} runSignal={ideaRun}
              shown={shownIdea ? shownIdea.id ?? "unsaved" : null}
              onShow={(i, byUser) => { showIdea(i); if (i && byUser && stackedRef.current) { setDrawer(null); window.setTimeout(scrollToChart, 60); } }}
              onTake={() => setDrawer("trade")}
              onManual={(p) => { setTicket(p); setCallOpen(true); }}
              onAsk={(q) => { setDrawer(null); ask(q); }}
              canTrade={!consent || consent.signed}
              riskPct={profile?.riskPct ?? null}
              account={desk.account ? { equity: desk.account.equity, currency: desk.account.currency, isLive: desk.account.isLive } : null} />
          </aside>
        </div>
      )}

      {drawer && drawer !== "idea" && (
        <div className="atlas-drawer-overlay fixed inset-0 z-[55] flex justify-end" style={{ background: "rgba(0,0,0,0.45)" }} onClick={closeDrawer}>
          <aside className="atlas-mobile-drawer hud-scroll hud-in h-full w-full max-w-[620px] overflow-y-auto p-3" style={{ background: H.bg1, borderLeft: `1px solid ${H.lineHi}` }} onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[12px] font-bold tracking-[0.16em]" style={{ color: H.gold2 }}>{drawer === "trade" ? "ATLAS'S TRADE" : drawer === "analysis" ? "ANALYSIS" : drawer === "alerts" ? "ALERTS & WATCHES" : "TODAY'S ATLAS"}</p>
              <button onClick={closeDrawer} aria-label="Close" style={{ color: H.mut }}><X className="h-5 w-5" /></button>
            </div>
            {drawer === "trade" && (
              <div className="space-y-3">
                {trade?.unmanaged?.length ? <UnmanagedNotice trade={trade} onChanged={() => setReloadAt(Date.now())} /> : null}
                {trade?.active ? <TradePanel trade={trade} onChanged={() => setReloadAt(Date.now())} /> : (
                  <BrainTradeCard setup={setup} profile={profile} account={desk.account} idempotencyKey={desk.idempotencyKey}
                    marketOpen={d?.marketOpen ?? true} onChanged={() => setReloadAt(Date.now())}
                    onOpenManual={() => { setTicket(null); setCallOpen(true); }} onOpenProfile={() => setProfileOpen(true)} />
                )}
                {d?.experience?.completed && !trade?.active && <TradeCompleteCard c={d.experience.completed} />}
              </div>
            )}
            {drawer === "analysis" && (
              <div>
                <div className="mb-3 flex flex-wrap gap-1.5" role="tablist">
                  {ANALYSIS_TABS.map((t) => (
                    <button key={t.id} role="tab" aria-selected={analysisTab === t.id} onClick={() => setAnalysisTab(t.id)} className="rounded-[6px] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.1em]"
                      style={{ color: analysisTab === t.id ? H.gold3 : H.mut, border: `1px solid ${analysisTab === t.id ? "rgba(var(--cc-e7c467-rgb,231,196,103),0.6)" : H.line}`, background: analysisTab === t.id ? "rgba(var(--cc-d5a93d-rgb,213,169,61),0.12)" : "transparent" }}>{t.label}</button>
                  ))}
                </div>
                {analysisTab === "journal" && (
                  <div className="space-y-4">
                    <div>
                      <p className={LABEL} style={{ color: H.gold2 }}>The lean, over time</p>
                      <p className="mb-2 mt-0.5 text-[11px]" style={{ color: H.mut }}>Every change of ATLAS&apos;s lean, newest first, with the reason the rules allowed it. Entries are never rewritten.</p>
                      <LeanJournal items={d?.readHistory} />
                    </div>
                    <div className="rounded-[8px] p-3" style={{ border: `1px solid ${H.line}` }}>
                      <p className={LABEL} style={{ color: H.gold2 }}>Engine thesis</p>
                      <p className="mb-2 mt-0.5 text-[11px]" style={{ color: H.mut }}>The working view the setup engine reads. It is computed separately from the lean above.</p>
                      <ThesisExplainer d={d} onAsk={(q) => { closeDrawer(); ask(q); }} full />
                    </div>
                  </div>
                )}
                {analysisTab === "liquidity" && (
                  <LiquidityPanel d={d} blips={blips} alive={alive} liquidity={liquidity} onToggleLiquidity={() => setLiquidity((x) => !x)}
                    pinned={pinned} onPin={(p) => { setPinned(p); if (p) { closeDrawer(); scrollToChart(); } }} freshness={freshness} />
                )}
                {analysisTab === "structure" && <StructurePanel d={d} bars={chartBars} freshness={freshness} />}
                {analysisTab === "context" && <ContextPanel ctx={ctx} replay={isReplay} news={intel?.news ?? null} />}
              </div>
            )}
            {drawer === "alerts" && (
              <div className="space-y-2">
                {d?.watches?.length ? d.watches.map((w) => (
                  <div key={w.id} className="rounded-[8px] p-3" style={{ border: `1px solid ${H.line}` }}>
                    <p className="text-[12.5px]">{w.label ?? (w.price != null ? fmt2(w.price) : words(w.kind))} <span style={{ color: H.mut }}>· {words(w.kind)}</span></p>
                    <p className="mt-0.5 text-[11px]" style={{ color: H.mut }}>&ldquo;{w.said}&rdquo;</p>
                    <div className="mt-2 h-[3px] overflow-hidden rounded-full" style={{ background: "rgba(255,255,255,0.07)" }}><div className="h-full" style={{ width: `${Math.round((w.progress ?? 0) * 100)}%`, background: H.gold2 }} /></div>
                  </div>
                )) : <p className="text-[12px]" style={{ color: H.mut }}>No alerts armed. Ask ATLAS to watch a level — &ldquo;watch 4,360 for me&rdquo; — and it appears here.</p>}
                <button onClick={() => { closeDrawer(); ask("What level should I have you watch right now, and why?"); }} className="mt-2 rounded-[6px] px-3 py-1.5 text-[10px] font-bold tracking-[0.12em]" style={{ color: H.gold2, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.45)" }}>ASK WHAT TO WATCH ▸</button>
              </div>
            )}
            {drawer === "journal" && (
              <div className="space-y-1">
                {d?.journal?.length ? d.journal.slice().reverse().map((j) => (
                  <div key={j.id} className="flex gap-3 border-b py-2" style={{ borderColor: H.lineSoft }}>
                    <span className="w-[62px] shrink-0 text-[11px] tabular-nums" style={{ color: H.mut }}>{new Date(j.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                    <div><p className="text-[12.5px] font-semibold">{j.label} <span className="font-normal" style={{ color: H.mut }}>· {j.confidence}</span></p>{j.reasonEnded && <p className="text-[11.5px]" style={{ color: H.mut }}>ended — {j.reasonEnded}</p>}</div>
                  </div>
                )) : <p className="text-[12px]" style={{ color: H.mut }}>No reads recorded today yet.</p>}
                <button onClick={() => openAnalysis("journal")} className="mt-3 text-[10px] font-bold tracking-[0.12em]" style={{ color: H.gold2 }}>THE LEAN JOURNAL ▸</button>
              </div>
            )}
          </aside>
        </div>
      )}

      {!isReplay && (
        <>
          <RiskConsent open={consentOpen} onClose={() => setConsentOpen(false)} onSigned={(c) => setConsent(c)} />
          <TradeAlert setup={setup} riskPct={d?.profile?.riskPct ?? 0.5} balance={desk.account?.equity ?? null} currency={desk.account?.currency ?? null}
            hasPosition={!!trade?.active} onChanged={() => setReloadAt(Date.now())} onDetails={() => setDrawer("trade")} />
          <ProfileSheet open={profileOpen} profile={profile} onClose={() => { setProfileOpen(false); setNav("OVERVIEW"); }}
            onSaved={(p) => { setDesk((x) => ({ ...x, profile: p })); setReloadAt(Date.now()); }} />
          <CallTradeSheet price={d?.price ?? null} levels={(d?.levels ?? []).map((l) => ({ price: l.price, label: l.label }))}
            open={callOpen} onClose={() => { setCallOpen(false); setTicket(null); }} onDone={() => setReloadAt(Date.now())}
            prefill={ticket} defaultRisk={profile?.riskPct ?? null} />
        </>
      )}
    </div>
  );
}

/* ── small pieces ─────────────────────────────────────────────────────── */

function Fact({ k, v, title }: { k: string; v: ReactNode; title?: string }) {
  return (
    <div className="min-w-0 shrink-0" title={title}>
      <p className="text-[8px] font-semibold uppercase tracking-[0.16em]" style={{ color: H.mut }}>{k}</p>
      <p className="mt-0.5 truncate whitespace-nowrap text-[11.5px] font-semibold tabular-nums" style={{ color: H.text }}>{v}</p>
    </div>
  );
}

/** The lean's history: when it changed, to what, and the reason the rules allowed it. */
function LeanJournal({ items, compact = false }: { items: Live["readHistory"]; compact?: boolean }) {
  if (!items?.length) return <p className="text-[12px]" style={{ color: H.mut }}>No lean changes recorded yet.</p>;
  const today = new Date().toDateString();
  return (
    <ol className="space-y-1.5" data-lean-journal="">
      {items.map((h, i) => {
        const col = toneCol(LEAN_TONE[h.lean] ?? "mut");
        const dt = new Date(h.at);
        return (
          <li key={`${h.at}-${i}`} className="rounded-[7px] px-2.5 py-2" style={{ border: `1px solid ${i === 0 ? `${alpha(col, "66")}` : H.lineSoft}`, background: i === 0 ? `${alpha(col, "0D")}` : "transparent" }}>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-[10.5px] tabular-nums" style={{ color: H.mut }}>{dt.toDateString() === today ? hhmm(h.at) : dt.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}</span>
              <span className="rounded-[4px] px-1.5 py-[1px] text-[9px] font-bold uppercase tracking-[0.1em]" style={{ color: col, border: `1px solid ${alpha(col, "66")}` }}>{leanLabel(h.lean)}</span>
              {i === 0 && <span className="text-[9px]" style={{ color: H.mut2 }}>current</span>}
            </p>
            {h.reason && <p className="mt-1 text-[11.5px] leading-snug" style={{ color: H.text }}>{h.reason}</p>}
            {!compact && h.summary && <p className="mt-0.5 text-[11px] leading-snug" style={{ color: H.mut }}>{h.summary}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** The engine thesis translated: what, why, what changed, watching, what invalidates, what strengthens. */
function ThesisExplainer({ d, onAsk, full = false }: { d: Live | null; onAsk: (q: string) => void; full?: boolean }) {
  const t = d?.thesis;
  if (!t) return <p className="text-[12px]" style={{ color: H.mut }}>No engine thesis yet — ATLAS is still building one.</p>;
  const p5 = d?.changes?.find((c) => c.horizon === "5m");
  const rows: [string, ReactNode][] = [
    ["What it reads", <><b>{t.label.toUpperCase()}</b> <span style={{ color: H.mut }}>· {t.strength} · conviction {t.confidence}/100 (not a win probability)</span></>],
    ["Why", <ul className="space-y-0.5">{[...t.reasonStarted, ...t.reasonStrengthened].slice(0, 5).map((r, i) => <li key={i}>— {r}</li>)}</ul>],
    ["What changed", d?.previousThesis?.reasonEnded ? `Before this it read ${d.previousThesis.label.toLowerCase()}, until ${d.previousThesis.reasonEnded}.` : p5 ? `Pressure (derived) ${p5.pressureFrom} → ${p5.pressureTo} over five minutes; price ${p5.priceMove >= 0 ? "+" : ""}${p5.priceMove.toFixed(2)}.` : "Nothing material in the last few minutes."],
    ["Weakening", t.reasonWeakened.length ? t.reasonWeakened[t.reasonWeakened.length - 1] : "Nothing is working against it right now."],
    ["Watching", t.watching.length ? t.watching.map((w) => fmt2(w)).join(" · ") : "—"],
    ["Wrong if", t.invalidationPrice != null ? `Price accepts beyond ${fmt2(t.invalidationPrice)}.` : "No single price invalidates it yet."],
    ["Stronger if", d?.scenario ? (t.label.toLowerCase().includes("bear") ? d.scenario.bear : t.label.toLowerCase().includes("bull") ? d.scenario.bull : d.scenario.neutral) : "—"],
  ];
  return (
    <div className="space-y-2.5">
      {rows.map(([k, v]) => (
        <div key={k}>
          <p className={LABEL} style={{ color: H.gold2 }}>{k}</p>
          <div className="mt-0.5 text-[12px] leading-relaxed" style={{ color: "#C9D3DB" }}>{v}</div>
        </div>
      ))}
      {full && d?.timeframes && (
        <div>
          <p className={LABEL} style={{ color: H.gold2 }}>Timeframe story</p>
          {["1d", "4h", "1h", "15m", "5m"].filter((k) => d.timeframes[k]).map((k) => (
            <p key={k} className="text-[12px]" style={{ color: "#C9D3DB" }}><span className="inline-block w-9 tabular-nums" style={{ color: H.mut }}>{k}</span>{words(d.timeframes[k].state)}</p>
          ))}
        </div>
      )}
      <button onClick={() => onAsk("What would change your mind right now?")} className="rounded-[6px] px-3 py-1.5 text-[10px] font-bold tracking-[0.12em]" style={{ color: H.gold2, border: "1px solid rgba(var(--cc-e7c467-rgb,231,196,103),0.45)" }}>WHAT WOULD CHANGE YOUR MIND? ▸</button>
    </div>
  );
}

/** A short tone from the Web Audio API — no files. Quiet on purpose; it confirms, it doesn't announce. */
function chime(freqs: number[]) {
  try {
    const W = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const Ctx = W.AudioContext ?? W.webkitAudioContext; if (!Ctx) return;
    const ctx = new Ctx(); const t = ctx.currentTime;
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.11); g.gain.linearRampToValueAtTime(0.06, t + i * 0.11 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.11 + 0.25);
      o.connect(g); g.connect(ctx.destination); o.start(t + i * 0.11); o.stop(t + i * 0.11 + 0.3);
    });
    window.setTimeout(() => { void ctx.close().catch(() => {}); }, 900);
  } catch { /* no audio — the orb still says it */ }
}

/** A chart toggle: an icon with its name beside it on wide screens, and as its accessible name everywhere. */
function ToolBtn({ icon, label, on, onClick, title }: { icon: ReactNode; label: string; on: boolean; onClick?: () => void; title?: string }) {
  return (
    <button onClick={onClick} title={title ?? label} aria-label={label} aria-pressed={on}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px] transition"
      style={{ color: on ? H.text : H.mut, border: `1px solid ${on ? H.line : "transparent"}`, background: on ? "rgba(var(--cc-59afff-rgb,89,175,255),0.06)" : "transparent" }}>
      {icon}<span className="hidden min-[1600px]:inline">{label}</span>
    </button>
  );
}

/** One of ATLAS's chart controls: a quiet chip, cyan for ATLAS's and violet for the member's own. */
function CtlBtn({ children, onClick, title, active = false, disabled = false, tone = "cyan", ...rest }: { children: ReactNode; onClick: () => void; title?: string; active?: boolean; disabled?: boolean; tone?: "cyan" | "violet" } & Record<`data-${string}`, string>) {
  const c = tone === "violet" ? "#B69CFF" : H.cyan2;
  return (
    <button onClick={onClick} title={title} disabled={disabled} aria-pressed={active} {...rest}
      className="inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2 py-[3px] text-[10px] font-semibold transition hover:brightness-125 disabled:opacity-40"
      style={{ color: active ? "#06090D" : c, border: `1px solid ${alpha(c, "55")}`, background: active ? c : `${alpha(c, "0D")}` }}>
      {children}
    </button>
  );
}

function Notice({ children, color }: { children: ReactNode; color: string }) {
  return <span className="inline-block rounded-[6px] px-3 py-1.5 text-left text-[11.5px]" style={{ color, border: `1px solid ${alpha(color, "55")}`, background: `${alpha(color, "10")}` }}>{children}</span>;
}

function GoldBars() {
  return (
    <svg width="40" height="30" viewBox="0 0 44 32" aria-hidden>
      <defs><linearGradient id="gb" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#FFE9A8" /><stop offset=".5" stopColor="#E0AE3F" /><stop offset="1" stopColor="#8A5E14" /></linearGradient></defs>
      <path d="M6 30 L10 20 H24 L28 30 Z" fill="url(#gb)" /><path d="M20 30 L24 20 H38 L42 30 Z" fill="url(#gb)" /><path d="M13 19 L17 9 H31 L35 19 Z" fill="url(#gb)" />
      <path d="M17 9 H31" stroke="#FFF3CF" strokeWidth=".8" />
    </svg>
  );
}

export default CommandCenterHud;
