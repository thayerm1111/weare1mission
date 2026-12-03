import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { TradingAcademy } from "@/components/academy/TradingAcademy";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Trading Academy | One Mission",
  description: "Eight guided gold trading lessons, from market structure and price action to TradingView and TradeLocker. Watch the One Mission Trading Academy.",
  alternates: { canonical: "/academy" },
};

export default async function PublicAcademyPage({ searchParams }: { searchParams: { lesson?: string | string[] } }) {
  const { member } = await streamVisitor();
  const lesson = typeof searchParams.lesson === "string" ? `?lesson=${encodeURIComponent(searchParams.lesson)}` : "";
  if (member) redirect(`/portal/academy${lesson}`);
  return <div className="academy-public"><TradingAcademy /></div>;
}
