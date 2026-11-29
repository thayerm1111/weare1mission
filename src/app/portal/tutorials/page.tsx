import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TutorialGallery } from "@/components/tutorials/TutorialGallery";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const metadata: Metadata = { title: "Tutorials | One Mission", alternates: { canonical: "/tutorials" } };

export default function TutorialsPage() {
  if (!isSupabaseConfigured) redirect("/tutorials");
  return <TutorialGallery />;
}
