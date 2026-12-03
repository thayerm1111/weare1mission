import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TradingAcademy } from "@/components/academy/TradingAcademy";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const metadata: Metadata = { title: "Trading Academy | One Mission", alternates: { canonical: "/academy" } };

export default function AcademyPage({ searchParams }: { searchParams: { lesson?: string | string[] } }) {
  const lesson = typeof searchParams.lesson === "string" ? `?lesson=${encodeURIComponent(searchParams.lesson)}` : "";
  if (!isSupabaseConfigured) redirect(`/academy${lesson}`);
  return <TradingAcademy />;
}
