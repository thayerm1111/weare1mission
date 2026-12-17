import { relayOrigin } from "@/app/stream/server";
import { EmbeddedBroadcast } from "@/components/stream/StreamAdmission";
import { streamMetadata } from "@/lib/stream-metadata";
import "../stream.css";

export const metadata = { ...streamMetadata, robots: { index: false, follow: false } };

// Require admission but never mount account, chat or trading controls in external frames.
export default function StreamEmbedPage() {
  return <div className="om-stream stream-embed"><EmbeddedBroadcast relay={relayOrigin()} /></div>;
}
