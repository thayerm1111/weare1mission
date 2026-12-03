import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { TutorialGallery } from "@/components/tutorials/TutorialGallery";
import { guideFromQuery } from "@/lib/training/guides";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Tutorials",
  description: "Watch all six One Mission walkthroughs for free, with English captions and chapter controls.",
  alternates: { canonical: "/tutorials" },
};

export default async function PublicTutorialsPage({ searchParams }: { searchParams: { guide?: string | string[] } }) {
  const { member } = await streamVisitor();
  const guide = guideFromQuery(searchParams.guide);
  if (member) redirect(`/portal/tutorials${guide ? `?guide=${guide}` : ""}`);
  return <div className="om-public-tutorials"><TutorialGallery initialGuide={guide} /></div>;
}
