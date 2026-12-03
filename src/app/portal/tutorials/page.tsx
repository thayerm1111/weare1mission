import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TutorialGallery } from "@/components/tutorials/TutorialGallery";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { guideFromQuery } from "@/lib/training/guides";

export const metadata: Metadata = { title: "Tutorials | One Mission", alternates: { canonical: "/tutorials" } };

export default function TutorialsPage({ searchParams }: { searchParams: { guide?: string | string[] } }) {
  const guide = guideFromQuery(searchParams.guide);
  if (!isSupabaseConfigured) redirect(`/tutorials${guide ? `?guide=${guide}` : ""}`);
  return <TutorialGallery initialGuide={guide} />;
}
