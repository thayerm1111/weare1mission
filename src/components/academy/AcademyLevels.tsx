"use client";

import Link from "next/link";
import { CheckCircle2, GraduationCap, LockKeyhole } from "lucide-react";
import type { LearningState } from "./useAcademyLearning";

export function AcademyLevels({ current = "foundation", learning, loading, error, onRetry }: {
  current?: "foundation" | "advanced"; learning: LearningState | null; loading: boolean; error?: string; onRetry?: () => void;
}) {
  const unlocked = learning?.advancedUnlocked;
  return <div className="academy-levels-wrap">
    <nav className="academy-levels" aria-label="Academy levels">
      <Link href="/academy" aria-current={current === "foundation" ? "page" : undefined}><span className="academy-level-icon"><GraduationCap size={20} aria-hidden="true" /></span><span><strong>Foundation</strong><small>Learn to read gold</small></span>{learning?.foundationCompletedCount === 8 ? <CheckCircle2 size={18} aria-label="Completed" /> : null}</Link>
      <Link href="/academy/advanced" aria-current={current === "advanced" ? "page" : undefined}><span className="academy-level-icon">{unlocked ? <CheckCircle2 size={20} aria-hidden="true" /> : <LockKeyhole size={20} aria-hidden="true" />}</span><span><strong>Advanced Gold</strong><small>{unlocked ? "Your next level is open" : "Develop your trading process"}</small></span><span className="academy-level-tag">12 modules</span></Link>
    </nav>
    <div className="academy-verification" role="status">
      {loading ? <span>Checking your learning progress…</span> : error ? <><span>{error}</span>{onRetry ? <button type="button" onClick={onRetry}>Retry</button> : null}</> : learning ? <>
        <span>{learning.foundationCompletedCount}/{learning.foundationTotal} foundation lessons verified on your account</span>
        <span className="academy-verification-state">{unlocked ? "Advanced unlocked" : learning.membershipActive ? "Watch each lesson and complete its practice to unlock Advanced." : "Advanced also requires an approved membership."}</span>
      </> : <><span>Foundation videos are free for everyone.</span><Link href="/login?redirect=%2Facademy">Sign in to record completion and unlock Advanced</Link></>}
    </div>
  </div>;
}
