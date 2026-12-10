import { createAdminClient } from "../supabase/admin";
import { runValidation } from "./forwardTrial";
import { runGoldSignals } from "./signals";
import { analyzeGold } from "./engine";
import { loadGoldMarket, readGoldQuote } from "./data";
import { advancePaper, setPaperRunning, validatePaperState } from "./paper";
import { activeGoldMember, savePaper } from "./store";

/** Shared market scan, per-member paper accounting. This module has no broker adapter. */
export async function scanGoldPaper() {
  const admin = createAdminClient();
  if (!admin) throw new Error("gold_database_unavailable");
  const input = await loadGoldMarket();
  const snapshot = analyzeGold(input);
  const quote = await readGoldQuote(snapshot.price).catch(() => null);
  const frames = Object.fromEntries(Object.entries(input.frames).map(([tf, bars]) => [tf, bars.slice(-180)]));
  const written = await admin.from("gold_market_state").upsert({ id: "latest", snapshot, frames, quote,
    worker_heartbeat_at: new Date().toISOString(), error: null });
  if (written.error) throw new Error("gold_snapshot_write_failed");
  let cursor: string | null = null, visited = 0, saved = 0, conflicts = 0;
  for (;;) {
    let query = admin.from("gold_paper_accounts").select("user_id,revision,state").or("running.eq.true,has_position.eq.true").order("user_id").limit(100);
    if (cursor) query = query.gt("user_id", cursor);
    const batch = await query;
    if (batch.error) throw new Error("gold_accounts_unavailable");
    const rows = batch.data ?? [];
    if (!rows.length) break;
    const profiles = await admin.from("profiles").select("id,status,role,access_expires_at").in("id", rows.map(row => row.user_id));
    if (profiles.error) throw new Error("gold_membership_unavailable");
    const access = new Map((profiles.data ?? []).map(profile => [profile.id, profile]));
    let pageQuote = await readGoldQuote(snapshot.price).catch(() => null);
    for (let offset = 0; offset < rows.length; offset += 8) {
      if (!pageQuote || Date.now() - pageQuote.at > 10_000) pageQuote = await readGoldQuote(snapshot.price).catch(() => null);
      await Promise.all(rows.slice(offset, offset + 8).map(async row => {
        visited++;
        let state = validatePaperState(row.state);
        if (!state) return; // Never reset a corrupted journal or recreate its exposure.
        const now = Date.now();
        if (!activeGoldMember(access.get(row.user_id) ?? null, now) && state.running) state = setPaperRunning(state, false, now);
        const next = advancePaper(state, { now, snapshot, bars: input.frames.m5, quote: pageQuote ?? undefined });
        if (await savePaper(admin, row.user_id, row.revision, next)) saved++; else conflicts++;
      }));
    }
    cursor = rows[rows.length - 1].user_id;
    if (rows.length < 100) break;
  }
  // The shared feed runs once per scan, outside all member loops. Its failures cannot undo member saves.
  const signals = await runGoldSignals(admin, input, snapshot, await readGoldQuote(snapshot.price).catch(() => null))
    .catch(() => ({ telegram: "signal_storage_error" }));
  // Experiments are independent, run after delivery and never publish signals.
  const experiments = await runValidation(admin, input, snapshot, await readGoldQuote(snapshot.price).catch(() => null))
    .catch(() => "unavailable");
  const candleCounts = Object.fromEntries(Object.entries(input.frames).map(([tf,bars]) => [tf,bars.length]));
  return { signals, experiments, candleCounts, news: snapshot.news.status, quoteReady: !!quote, status: snapshot.status, marketOpen: snapshot.session.marketOpen, candidates: snapshot.candidates.filter(c => c.status === "ready").length, visited, saved, conflicts };
}
