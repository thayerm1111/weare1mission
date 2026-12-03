import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { TradingAcademy } from "@/components/academy/TradingAcademy";
import { academyMetadata } from "@/lib/academy-metadata";
import { academyCurriculum, academyPracticeChecks } from "@/lib/training/academy-content";

export const dynamic = "force-dynamic";
export const metadata = academyMetadata;

export default async function PublicAcademyPage({ searchParams }: { searchParams: { lesson?: string | string[] } }) {
  const { member } = await streamVisitor();
  const lesson = typeof searchParams.lesson === "string" ? `?lesson=${encodeURIComponent(searchParams.lesson)}` : "";
  if (member) redirect(`/portal/academy${lesson}`);
  return <div className="academy-public"><TradingAcademy lessons={academyCurriculum} practiceChecks={academyPracticeChecks} /></div>;
}
