import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdvancedAcademy } from "@/components/academy/AdvancedAcademy";
import { streamVisitor } from "@/app/stream/server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Advanced Gold Academy | One Mission" }, description: "Professional XAUUSD learning: market structure, liquidity, execution, risk and research. Unlock with approved membership and foundation completion.", robots: { index: false, follow: false } };

export default async function AdvancedAcademyPage({ searchParams }: { searchParams: { module?: string } }) {
  const { member } = await streamVisitor();
  if (member) redirect(`/portal/academy/advanced${typeof searchParams.module === "string" ? `?module=${encodeURIComponent(searchParams.module)}` : ""}`);
  return <div className="academy-public"><AdvancedAcademy /></div>;
}
