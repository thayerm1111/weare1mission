import { streamMetadata } from "@/lib/stream-metadata";
import { redirect } from "next/navigation";
import { StreamWorkspace } from "@/components/stream/StreamWorkspace";
import { streamVisitor } from "@/app/stream/server";

export const dynamic = "force-dynamic";
export const metadata = streamMetadata;

export default async function StreamPage({ searchParams }: { searchParams: { watch?: string | string[] } }) {
  // Shared watch links always work, even with stale session cookies. A normal
  // visit can still use the member workspace and verified host controls.
  if (searchParams.watch === "1") return <StreamWorkspace manualAccess="none" member={false} host={false} />;
  const { manualAccess, member } = await streamVisitor();
  if (member) redirect("/portal/stream");
  return <StreamWorkspace manualAccess={manualAccess} member={false} host={false} />;
}
