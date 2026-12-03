import type { Metadata } from "next";
import { createHash } from "node:crypto";
import { AdvancedAcademy } from "@/components/academy/AdvancedAcademy";
import { getProfile } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Advanced Gold Academy | One Mission" }, robots: { index: false, follow: false } };

export default async function AdvancedAcademyPage() {
  const profile = await getProfile();
  const viewerCode = profile ? createHash("sha256").update(`one-mission-academy:${profile.id}`).digest("hex").slice(0, 10).toUpperCase() : undefined;
  return <AdvancedAcademy viewerCode={viewerCode} />;
}
