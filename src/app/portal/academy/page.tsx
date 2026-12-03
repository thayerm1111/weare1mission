import { redirect } from "next/navigation";
import { TradingAcademy } from "@/components/academy/TradingAcademy";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { academyMetadata } from "@/lib/academy-metadata";
import { getProfile } from "@/lib/auth";
import { memberProfileIsActive } from "@/lib/memberAccess";
import { academyCurriculum, academyPracticeChecks } from "@/lib/training/academy-content";
import { createHash } from "node:crypto";

export const metadata = academyMetadata;

export default async function AcademyPage({ searchParams }: { searchParams: { lesson?: string | string[] } }) {
  const lesson = typeof searchParams.lesson === "string" ? `?lesson=${encodeURIComponent(searchParams.lesson)}` : "";
  if (!isSupabaseConfigured) redirect(`/academy${lesson}`);
  const profile = await getProfile();
  const viewerCode = profile && memberProfileIsActive(profile)
    ? createHash("sha256").update(`one-mission-academy:${profile.id}`).digest("hex").slice(0, 10).toUpperCase()
    : undefined;
  return <TradingAcademy lessons={academyCurriculum} practiceChecks={academyPracticeChecks} viewerCode={viewerCode} />;
}
