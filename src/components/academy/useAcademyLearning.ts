"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type VerifiedLesson = { watched: boolean; practiced: boolean; watchedSeconds: number; duration: number; resumePosition?: number };
export type AdvancedProgress = { assessmentPassed: boolean; assessmentScore: number; replayPassed: boolean; assignmentSubmitted: boolean; completed: boolean; assignmentText?: string };
export type LearningState = {
  authenticated: boolean; membershipActive: boolean; foundation: Record<string, VerifiedLesson>;
  foundationCompletedCount: number; foundationTotal: number; advancedUnlocked: boolean;
  advanced: Record<string, AdvancedProgress>;
};
export type FilmActivity = { position: number; playing: boolean; ended?: boolean; seeking?: boolean };

export function useAcademyLearning() {
  const [learning, setLearning] = useState<LearningState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const authenticated = useRef(false);
  const current = useRef<{ lessonId: string; sessionId: string; position: number } | null>(null);
  const lastHeartbeat = useRef(0);
  const lastActivityLesson = useRef("");
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const accessGeneration = useRef(0);

  const enqueue = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = chain.current.catch(() => undefined).then(work);
    chain.current = next;
    return next;
  }, []);

  const clearAccess = useCallback(() => {
    accessGeneration.current++;
    authenticated.current = false;
    current.current = null;
    lastHeartbeat.current = 0;
    lastActivityLesson.current = "";
    if (mounted.current) { setLearning(null); setLoading(true); }
  }, []);

  const accept = useCallback((data: Record<string, unknown>) => {
    if (data.foundation && typeof data.advancedUnlocked === "boolean") {
      authenticated.current = data.authenticated === true;
      if (mounted.current) setLearning(data as unknown as LearningState);
    }
  }, []);

  // Reads share the write queue, so an earlier GET cannot overwrite a newer saved answer or heartbeat.
  const refresh = useCallback(() => enqueue(async () => {
    const generation = accessGeneration.current;
    try {
      const response = await fetch("/api/academy/learning", { cache: "no-store", credentials: "same-origin" });
      if (generation !== accessGeneration.current) return;
      if (response.status === 401 || response.status === 403) {
        clearAccess();
        if (mounted.current) { setError(""); setLoading(false); }
        return;
      }
      if (!response.ok) throw new Error("Your account progress could not load. Try again.");
      const data = await response.json();
      if (generation !== accessGeneration.current) return;
      accept(data); if (mounted.current) setError("");
    } catch (cause) {
      if (mounted.current && generation === accessGeneration.current) setError(cause instanceof Error ? cause.message : "Progress is temporarily unavailable.");
    } finally {
      if (mounted.current && generation === accessGeneration.current) setLoading(false);
    }
  }), [accept, clearAccess, enqueue]);

  const invalidateAccess = useCallback(() => { clearAccess(); return refresh(); }, [clearAccess, refresh]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const onFocus = () => { void refresh(); };
    const onVisibility = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  const post = useCallback(async (body: Record<string, unknown>) => {
    const generation = accessGeneration.current;
    const response = await fetch("/api/academy/learning", { method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (generation !== accessGeneration.current) throw new Error("Your account access changed. Recheck your progress before continuing.");
    if (response.status === 401 || response.status === 403) {
      void invalidateAccess();
      throw new Error("Your account access changed. Sign in again or refresh to check your progress.");
    }
    if (!response.ok) throw new Error("Your progress could not sync. Keep this page open and retry.");
    const data = await response.json();
    if (generation !== accessGeneration.current) throw new Error("Your account access changed. Recheck your progress before continuing.");
    accept(data); if (mounted.current) setError(""); return data;
  }, [accept, invalidateAccess]);

  const activity = useCallback((lessonId: string, value: FilmActivity) => {
    if (!authenticated.current || !Number.isFinite(value.position)) return;
    const now = Date.now();
    if (value.playing && !value.seeking && lastActivityLesson.current === lessonId && now - lastHeartbeat.current < 8000) return;
    lastHeartbeat.current = now;
    lastActivityLesson.current = value.playing ? lessonId : "";
    const generation = accessGeneration.current;
    void enqueue(async () => {
      if (generation !== accessGeneration.current || !authenticated.current) return;
      const previous = current.current;
      if (previous && previous.lessonId !== lessonId) {
        await post({ action: "watch-end", lessonId: previous.lessonId, sessionId: previous.sessionId, position: previous.position, playing: false });
        current.current = null;
      }
      if (value.seeking && current.current) {
        const seekSession = current.current;
        await post({ action: "watch-end", lessonId, sessionId: seekSession.sessionId, position: seekSession.position, playing: false });
        current.current = null;
      }
      if (!current.current) {
        if (!value.playing) return;
        const started = await post({ action: "watch-start", lessonId, position: value.position });
        current.current = { lessonId, sessionId: started.sessionId, position: value.position };
        return;
      }
      const session = current.current;
      await post({ action: value.playing ? "watch-heartbeat" : "watch-end", lessonId, sessionId: session.sessionId, position: value.position, playing: value.playing });
      session.position = value.position;
      if (!value.playing) current.current = null;
    }).catch(cause => {
      current.current = null;
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Your account progress could not sync. Continue playback to retry.");
    });
  }, [enqueue, post]);

  const practice = useCallback((lessonId: string, optionId: string) => {
    if (!authenticated.current) return;
    const generation = accessGeneration.current;
    void enqueue(async () => {
      if (generation !== accessGeneration.current || !authenticated.current) return;
      return post({ action: "practice", lessonId, optionId });
    }).catch(cause => {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Practice could not save to your account. Choose your answer again to retry.");
    });
  }, [enqueue, post]);

  return { learning, loading, error, refresh, invalidateAccess, activity, practice };
}
