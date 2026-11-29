import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { MissionOverview } from "@/components/mission/MissionOverview";

export const metadata: Metadata = {
  title: "Discover One Mission",
  alternates: { canonical: "/one-mission" },
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function MemberOneMissionPage({ searchParams }: { searchParams: SearchParams }) {
  const { member } = await streamVisitor();
  if (!member) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
    }
    redirect("/one-mission" + (query.size ? "?" + query.toString() : ""));
  }
  return <div className="om-stream om-stream--member"><div className="stream-content om-mission-content"><MissionOverview member /></div></div>;
}
