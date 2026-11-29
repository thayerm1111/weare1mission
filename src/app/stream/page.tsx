import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { GuestStreamNav, GuestStreamDock } from "@/components/stream/GuestStreamNav";
import { StreamWorkspace } from "@/components/stream/StreamWorkspace";
import { streamVisitor } from "./server";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "One Mission Live",
  description: "Watch the One Mission trading desk live. Free to watch, no membership required.",
  alternates: { canonical: "/stream" },
};

export default async function StreamPage() {
  const { member } = await streamVisitor();
  if (member) redirect("/portal/stream");
  return (
    <div className="om-stream">
      <GuestStreamNav />
      <StreamWorkspace member={false} host={false} />
      <GuestStreamDock />
    </div>
  );
}
