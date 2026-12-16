import { streamMetadata } from "@/lib/stream-metadata";
import { redirect } from "next/navigation";
import { StreamWorkspace } from "@/components/stream/StreamWorkspace";
import { streamVisitor } from "@/app/stream/server";

export const dynamic = "force-dynamic";
export const metadata = streamMetadata;

export default async function StreamPage() {
  const { canSendManual, member } = await streamVisitor();
  if (member) redirect("/portal/stream");
  return <StreamWorkspace canSendManual={canSendManual} member={false} host={false} />;
}
