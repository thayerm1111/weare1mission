import { streamMetadata } from "@/lib/stream-metadata";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { StreamWorkspace } from "@/components/stream/StreamWorkspace";

export const metadata = streamMetadata;

export default async function MemberStreamPage() {
  const { canSendManual, member, hostId } = await streamVisitor();
  if (!member) redirect("/stream");
  return <div className="om-stream om-stream--member"><StreamWorkspace canSendManual={canSendManual} member host={Boolean(hostId)} /></div>;
}
