import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { TutorialGallery } from "@/components/tutorials/TutorialGallery";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Tutorials",
  description: "Watch all six One Mission walkthroughs for free, with English captions and chapter controls.",
  alternates: { canonical: "/tutorials" },
};

export default async function PublicTutorialsPage() {
  const { member } = await streamVisitor();
  if (member) redirect("/portal/tutorials");
  return <div className="om-public-tutorials"><TutorialGallery /></div>;
}
