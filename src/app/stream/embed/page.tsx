import { relayOrigin } from "@/app/stream/server";
import { EmbeddedBroadcast } from "@/components/stream/BroadcastPlayer";
import { streamMetadata } from "@/lib/stream-metadata";
import "../stream.css";

export const metadata = { ...streamMetadata, robots: { index: false, follow: false } };

// Do not look up a visitor or mount any account, chat or trading controls here.
export default function StreamEmbedPage() {
  return <div className="om-stream stream-embed"><EmbeddedBroadcast relay={relayOrigin()} /></div>;
}
