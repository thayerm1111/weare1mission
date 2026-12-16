import { streamMetadata } from "@/lib/stream-metadata";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { StreamWorkspace } from "@/components/stream/StreamWorkspace";

export const metadata = streamMetadata;

export default async function MemberStreamPage() {
  const { manualAccess, member, hostId } = await streamVisitor();
  if (!member) redirect("/stream?watch=1");
  return <div className="om-stream om-stream--member"><StreamWorkspace manualAccess={manualAccess} member host={Boolean(hostId)} /></div>;
}
