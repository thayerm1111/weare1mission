import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { StreamWorkspace } from "@/components/stream/StreamWorkspace";

export const metadata: Metadata = { title: "One Mission Live", alternates: { canonical: "/stream" } };

export default async function MemberStreamPage() {
  const { member, hostId } = await streamVisitor();
  if (!member) redirect("/stream");
  return <div className="om-stream om-stream--member"><StreamWorkspace member host={Boolean(hostId)} /></div>;
}
