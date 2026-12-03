import "server-only";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { memberAccessDenied } from "@/lib/memberAccess";
import { assessAcademyPractice } from "./academy-practice-content";
import { mediaAccessDenied } from "./media-access";
import {
  applyWatchEvent, emptyModuleProgress, isRecord, LearningError, learningSummary,
  normalizeLearningState, normalizeModuleProgress, type VerifiedLearningState,
} from "./advanced-progress";
import type { AdvancedCandle, AdvancedModule, AdvancedModuleProgress } from "./advanced-types";

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>;
type LearningContext = { userId: string; admin: AdminClient; membershipActive: boolean };
type StoredModule = Omit<AdvancedModule, "questions" | "replay" | "media"> & {
  questions: { id: string; prompt: string; options: string[]; correctIndex: number; explanation: string }[];
  replay: AdvancedModule["replay"] & { future: AdvancedCandle[]; correctIndex: number; explanation: string };
  media?: { objectKey: string; captionsKey: string; duration: number; chapters: { title: string; start: number }[]; poster?: string };
};

const TABLE = "academy_learning_progress";
const MODULE_TABLE = "academy_course_modules";
const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cross-Origin-Resource-Policy": "same-site",
  "Referrer-Policy": "no-referrer",
};
const MODULE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const NATIVE_ORIGINS = new Set(["capacitor://localhost", "https://localhost", "http://localhost"]);

function respond(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: PRIVATE_HEADERS });
}

async function guarded(work: () => Promise<Response>): Promise<Response> {
  try { return await work(); }
  catch (error) {
    if (error instanceof LearningError) return respond({ error: error.code }, error.status);
    return respond({ error: "learning_unavailable" }, 503);
  }
}

/** Cookie mutations require their own origin; native clients must authenticate with a Bearer token. */
function checkMutationOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const ownOrigin = new URL(request.url).origin;
  const bearer = /^Bearer\s+\S+$/i.test(request.headers.get("authorization") ?? "");
  if (origin && origin !== ownOrigin && !(bearer && NATIVE_ORIGINS.has(origin))) throw new LearningError("origin_not_allowed", 403);
  if (!origin && request.headers.get("sec-fetch-site") === "cross-site") throw new LearningError("origin_not_allowed", 403);
  const referer = request.headers.get("referer");
  if (!origin && referer && !bearer) {
    try { if (new URL(referer).origin !== ownOrigin) throw new Error("foreign"); }
    catch { throw new LearningError("origin_not_allowed", 403); }
  }
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  checkMutationOrigin(request);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw new LearningError("json_required", 415);
  const declaredSize = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredSize) && declaredSize > 65_536) throw new LearningError("request_too_large", 413);
  if (!request.body) throw new LearningError("invalid_request", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    total += item.value.byteLength;
    if (total > 65_536) { await reader.cancel(); throw new LearningError("request_too_large", 413); }
    chunks.push(item.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new LearningError("invalid_request", 400); }
  if (!isRecord(value)) throw new LearningError("invalid_request", 400);
  return value;
}

async function context(requireMembership = false): Promise<LearningContext> {
  const client = createClient();
  if (!client) throw new LearningError("learning_unavailable", 503);
  const { data, error } = await client.auth.getUser();
  if (error) throw new LearningError(typeof error.status === "number" && error.status >= 500 ? "learning_unavailable" : "unauthorized", typeof error.status === "number" && error.status >= 500 ? 503 : 401);
  if (!data.user || data.user.is_anonymous) throw new LearningError("unauthorized", 401);
  // This helper re-reads approval and expiry; neither user metadata nor a browser flag can authorize access.
  const denied = await memberAccessDenied(client, data.user.id);
  if (denied && denied.status !== 403) throw new LearningError(denied.status === 401 ? "unauthorized" : "membership_unavailable", denied.status);
  const membershipActive = !denied;
  if (requireMembership && !membershipActive) throw new LearningError("active_membership_required", 403);
  const admin = createAdminClient();
  if (!admin) throw new LearningError("learning_unavailable", 503);
  return { userId: data.user.id, admin, membershipActive };
}

async function readState(ctx: LearningContext): Promise<{ state: VerifiedLearningState; exists: boolean }> {
  const { data, error } = await ctx.admin.from(TABLE)
    .select("foundation,advanced,current_session,revision").eq("user_id", ctx.userId).maybeSingle();
  if (error) throw new LearningError("learning_unavailable", 503);
  return { state: normalizeLearningState(data), exists: Boolean(data) };
}

/** Compare-and-swap protects parallel tabs, delayed heartbeats and independent practice submissions. */
async function mutate(ctx: LearningContext, change: (state: VerifiedLearningState) => VerifiedLearningState): Promise<VerifiedLearningState> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { state, exists } = await readState(ctx);
    const next = change(state);
    const revision = state.revision + 1;
    const fields = { foundation: next.foundation, advanced: next.advanced, current_session: next.current_session, revision, updated_at: new Date().toISOString() };
    const query = exists
      ? ctx.admin.from(TABLE).update(fields).eq("user_id", ctx.userId).eq("revision", state.revision)
      : ctx.admin.from(TABLE).insert({ user_id: ctx.userId, ...fields });
    const { data, error } = await query.select("revision").maybeSingle();
    if (error) {
      if (!exists && error.code === "23505") continue;
      throw new LearningError("progress_save_failed", 503);
    }
    if (data) return { ...next, revision };
  }
  throw new LearningError("progress_conflict", 409);
}

async function advancedContext(): Promise<{ ctx: LearningContext; state: VerifiedLearningState }> {
  const ctx = await context(true);
  const { state } = await readState(ctx);
  if (!learningSummary(state, true).advancedUnlocked) throw new LearningError("foundation_required", 403);
  return { ctx, state };
}

function validCandles(value: unknown): value is AdvancedCandle[] {
  return Array.isArray(value) && value.length <= 300 && value.every(c => isRecord(c)
    && [c.open, c.high, c.low, c.close].every(n => typeof n === "number" && Number.isFinite(n))
    && Number(c.high) >= Math.max(Number(c.open), Number(c.close), Number(c.low))
    && Number(c.low) <= Math.min(Number(c.open), Number(c.close), Number(c.high)));
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function storedModule(value: unknown, moduleId: string): StoredModule {
  if (!isRecord(value) || value.id !== moduleId || typeof value.title !== "string" || typeof value.description !== "string"
    || typeof value.subtitle !== "string" || typeof value.number !== "number" || typeof value.estimatedMinutes !== "number"
    || !strings(value.objectives) || !Array.isArray(value.chapters) || !value.chapters.length
    || !Array.isArray(value.questions) || !value.questions.length || !isRecord(value.replay) || !isRecord(value.assignment)
    || !Array.isArray(value.sources)) throw new LearningError("module_unavailable", 503);
  const chaptersValid = value.chapters.every(c => isRecord(c) && typeof c.id === "string" && typeof c.title === "string"
    && typeof c.narration === "string" && strings(c.keyPoints) && isRecord(c.visual)
    && typeof c.visual.type === "string" && strings(c.visual.labels));
  const questionsValid = value.questions.every(q => isRecord(q) && typeof q.id === "string" && typeof q.prompt === "string"
    && strings(q.options) && q.options.length >= 2 && Number.isInteger(q.correctIndex)
    && Number(q.correctIndex) >= 0 && Number(q.correctIndex) < q.options.length && typeof q.explanation === "string");
  const replay = value.replay;
  if (!chaptersValid || !questionsValid || !validCandles(replay.candles) || !validCandles(replay.future)
    || !strings(replay.options) || replay.options.length < 2 || !Number.isInteger(replay.correctIndex)
    || Number(replay.correctIndex) < 0 || Number(replay.correctIndex) >= replay.options.length
    || typeof replay.title !== "string" || typeof replay.brief !== "string" || typeof replay.explanation !== "string"
    || !Array.isArray(replay.levels) || !replay.levels.every(l => isRecord(l) && typeof l.label === "string" && typeof l.price === "number" && Number.isFinite(l.price))
    || typeof value.assignment.title !== "string" || typeof value.assignment.prompt !== "string"
    || !strings(value.assignment.deliverables) || !strings(value.assignment.rubric)
    || !value.sources.every(s => isRecord(s) && typeof s.title === "string" && typeof s.url === "string" && /^https:\/\//.test(s.url))) {
    throw new LearningError("module_unavailable", 503);
  }
  if (new Set(value.questions.map(q => (q as { id: string }).id)).size !== value.questions.length) throw new LearningError("module_unavailable", 503);
  return value as StoredModule;
}

async function readModule(ctx: LearningContext, moduleId: string): Promise<StoredModule> {
  if (!MODULE_ID.test(moduleId)) throw new LearningError("module_not_found", 404);
  const { data, error } = await ctx.admin.from(MODULE_TABLE).select("content").eq("module_id", moduleId).maybeSingle();
  if (error) throw new LearningError("module_unavailable", 503);
  if (!data) throw new LearningError("module_not_found", 404);
  return storedModule(data.content, moduleId);
}

function mediaFor(module: StoredModule): StoredModule["media"] | undefined {
  const media = module.media;
  const filmPath = new RegExp(`^advanced-v1/${module.id}/[a-f0-9]{64}\\.mp4$`);
  const captionPath = new RegExp(`^advanced-v1/${module.id}/[a-f0-9]{64}\\.vtt$`);
  if (!media || !(media.objectKey === `advanced-v1/${module.id}.mp4` || filmPath.test(media.objectKey))
    || !(media.captionsKey === `advanced-v1/${module.id}.vtt` || captionPath.test(media.captionsKey))
    || !Number.isFinite(media.duration) || media.duration <= 0 || !Array.isArray(media.chapters)
    || !media.chapters.every(c => typeof c.title === "string" && Number.isFinite(c.start) && c.start >= 0 && c.start <= media.duration)) return undefined;
  return media;
}

/** Explicit serialization avoids accidentally disclosing newly added answer or replay fields. */
export function presentAdvancedModule(module: StoredModule): AdvancedModule {
  const media = mediaFor(module);
  return {
    id: module.id, number: module.number, title: module.title, subtitle: module.subtitle,
    description: module.description, estimatedMinutes: module.estimatedMinutes, objectives: module.objectives,
    chapters: module.chapters.map(c => ({
      id: c.id, title: c.title, narration: c.narration, keyPoints: c.keyPoints,
      visual: { type: c.visual.type, labels: c.visual.labels, ...(c.visual.example ? { example: c.visual.example } : {}) },
    })),
    questions: module.questions.map(q => ({ id: q.id, prompt: q.prompt, options: q.options })),
    assignment: {
      title: module.assignment.title, prompt: module.assignment.prompt,
      deliverables: module.assignment.deliverables, rubric: module.assignment.rubric,
    },
    replay: {
      title: module.replay.title, brief: module.replay.brief,
      candles: module.replay.candles.map(c => ({ open: c.open, high: c.high, low: c.low, close: c.close })),
      levels: module.replay.levels.map(l => ({ label: l.label, price: l.price })),
      options: module.replay.options,
    },
    sources: module.sources.map(s => ({ title: s.title, url: s.url })),
    media: media ? {
      src: `/api/academy/learning/media/${module.id}/film`,
      captions: `/api/academy/learning/media/${module.id}/captions`,
      duration: media.duration, chapters: media.chapters.map(c => ({ title: c.title, start: c.start })),
      ...(typeof media.poster === "string" && /^\/images\/academy\/[a-zA-Z0-9/_.-]+$/.test(media.poster) && !media.poster.includes("..") ? { poster: media.poster } : {}),
    } : null,
  };
}

export async function getLearningProgress(): Promise<Response> {
  return guarded(async () => {
    const ctx = await context();
    const { state } = await readState(ctx);
    return respond(learningSummary(state, ctx.membershipActive));
  });
}

export async function postLearningProgress(request: Request): Promise<Response> {
  return guarded(async () => {
    const body = await readBody(request);
    const ctx = await context();
    const lessonId = typeof body.lessonId === "string" ? body.lessonId : "";
    if (body.action === "practice") {
      const result = typeof body.optionId === "string" ? assessAcademyPractice(lessonId, body.optionId) : null;
      if (!result) throw new LearningError("invalid_practice", 400);
      const state = result.correct ? await mutate(ctx, before => {
        const lesson = before.foundation[lessonId];
        if (!lesson) throw new LearningError("invalid_practice", 400);
        return { ...before, foundation: { ...before.foundation, [lessonId]: { ...lesson, practiced: true } } };
      }) : (await readState(ctx)).state;
      return respond({ ...learningSummary(state, ctx.membershipActive), ...result });
    }
    if (!["watch-start", "watch-heartbeat", "watch-end"].includes(String(body.action)) || typeof body.position !== "number") throw new LearningError("invalid_action", 400);
    const action = body.action as "watch-start" | "watch-heartbeat" | "watch-end";
    const sessionId = action === "watch-start" ? randomUUID() : typeof body.sessionId === "string" ? body.sessionId : "";
    if (!sessionId || (action !== "watch-start" && typeof body.playing !== "boolean")) throw new LearningError("invalid_playback", 400);
    const now = Date.now();
    const state = await mutate(ctx, before => applyWatchEvent(before, { action, lessonId, position: body.position as number, sessionId, playing: body.playing === true }, now));
    return respond({ ...learningSummary(state, ctx.membershipActive), sessionId: action === "watch-end" ? null : sessionId });
  });
}

export async function getAdvancedModule(moduleId: string): Promise<Response> {
  return guarded(async () => {
    const { ctx, state } = await advancedContext();
    const module = await readModule(ctx, moduleId);
    return respond({ ok: true, module: presentAdvancedModule(module), progress: state.advanced[moduleId] ?? emptyModuleProgress() });
  });
}

export async function postAdvancedModule(request: Request, moduleId: string): Promise<Response> {
  return guarded(async () => {
    const body = await readBody(request);
    const { ctx } = await advancedContext();
    const module = await readModule(ctx, moduleId);
    let update: (progress: AdvancedModuleProgress) => AdvancedModuleProgress;
    let result: Record<string, unknown>;
    if (body.action === "assessment") {
      if (!isRecord(body.answers) || Object.keys(body.answers).length !== module.questions.length) throw new LearningError("answer_every_question", 400);
      const answers = body.answers;
      if (module.questions.some(q => !Number.isInteger(answers[q.id]) || Number(answers[q.id]) < 0 || Number(answers[q.id]) >= q.options.length)) throw new LearningError("invalid_answers", 400);
      const feedback = module.questions.map(q => ({ questionId: q.id, correct: answers[q.id] === q.correctIndex, explanation: q.explanation }));
      const score = Math.round(100 * feedback.filter(f => f.correct).length / feedback.length);
      const passed = score >= 80;
      result = { action: "assessment", score, passed, feedback };
      update = before => ({ ...before, assessmentScore: Math.max(before.assessmentScore, score), assessmentPassed: before.assessmentPassed || passed, assessmentAttempts: before.assessmentAttempts + 1 });
    } else if (body.action === "replay") {
      if (!Number.isInteger(body.optionIndex) || Number(body.optionIndex) < 0 || Number(body.optionIndex) >= module.replay.options.length) throw new LearningError("invalid_replay_answer", 400);
      const passed = body.optionIndex === module.replay.correctIndex;
      result = {
        action: "replay", passed, feedback: module.replay.explanation,
        future: module.replay.future.map(c => ({ open: c.open, high: c.high, low: c.low, close: c.close })),
      };
      update = before => ({ ...before, replayPassed: before.replayPassed || passed, replayAttempts: before.replayAttempts + 1 });
    } else if (body.action === "assignment") {
      if (typeof body.text !== "string" || body.text.trim().length < 120 || body.text.length > 20_000) throw new LearningError("assignment_length_120_to_20000", 400);
      const text = body.text.trim();
      const timestamp = new Date().toISOString();
      result = { action: "assignment", submitted: true, submittedAt: timestamp, reviewStatus: "self_review" };
      update = before => ({ ...before, assignmentSubmitted: true, assignmentSubmittedAt: timestamp, assignmentText: text });
    } else throw new LearningError("invalid_action", 400);
    const state = await mutate(ctx, before => {
      if (!learningSummary(before, true).advancedUnlocked) throw new LearningError("foundation_required", 403);
      const progress = normalizeModuleProgress(update(before.advanced[moduleId] ?? emptyModuleProgress()));
      return { ...before, advanced: { ...before.advanced, [moduleId]: progress } };
    });
    return respond({ ok: true, ...result, progress: state.advanced[moduleId] });
  });
}

export async function getAdvancedMedia(request: Request, moduleId: string, asset: string): Promise<Response> {
  return guarded(async () => {
    const denied = await mediaAccessDenied(request);
    if (denied) return new Response(null, { status: denied.status, headers: PRIVATE_HEADERS });
    const { ctx } = await advancedContext();
    if (asset !== "film" && asset !== "captions") throw new LearningError("asset_not_found", 404);
    const module = await readModule(ctx, moduleId);
    const media = mediaFor(module);
    if (!media) throw new LearningError("asset_unavailable", 404);
    const storage = ctx.admin.storage.from("member-tutorials");
    if (asset === "captions") {
      const { data, error } = await storage.download(media.captionsKey);
      if (error || !data) throw new LearningError("asset_unavailable", 503);
      return new Response(request.method === "HEAD" ? null : data, {
        headers: { ...PRIVATE_HEADERS, "Content-Type": "text/vtt; charset=utf-8", "Content-Length": String(data.size) },
      });
    }
    const { data, error } = await storage.createSignedUrl(media.objectKey, 60);
    if (error || !data?.signedUrl) throw new LearningError("asset_unavailable", 503);
    // Preserve the original GET/HEAD and Range headers for the CDN, including Safari's initial probe.
    return new Response(null, { status: 307, headers: { ...PRIVATE_HEADERS, Location: data.signedUrl } });
  });
}
