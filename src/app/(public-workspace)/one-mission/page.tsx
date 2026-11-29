import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { MissionOverview } from "@/components/mission/MissionOverview";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Discover One Mission",
  description: "Watch Matthew Thayer's One Mission overview and explore the movement.",
  alternates: { canonical: "/one-mission" },
  openGraph: {
    title: "Discover One Mission",
    description: "The vision, the platform, the possibilities. Watch the overview with Matthew Thayer.",
    url: "/one-mission",
    type: "website",
    images: [{ url: "/images/one-mission/overview-poster.jpg", width: 1600, height: 900, alt: "Matthew Thayer presenting the One Mission overview" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Discover One Mission",
    description: "Watch the One Mission overview with Matthew Thayer.",
    images: ["/images/one-mission/overview-poster.jpg"],
  },
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function OneMissionPage({ searchParams }: { searchParams: SearchParams }) {
  const { member } = await streamVisitor();
  if (member) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
    }
    redirect("/portal/one-mission" + (query.size ? "?" + query.toString() : ""));
  }
  return <div className="stream-content om-mission-content"><MissionOverview /></div>;
}
