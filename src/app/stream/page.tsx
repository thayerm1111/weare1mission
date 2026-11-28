import type { Metadata } from "next";
import Link from "next/link";
import { MemberWorkspacePreview } from "@/components/public-homepage/MemberWorkspacePreview";
import { StreamRoom } from "@/components/stream/StreamRoom";
import { relayOrigin, streamVisitor } from "./server";
import "./stream.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "One Mission Live",
  description: "Watch the One Mission trading desk live. Free to watch, no membership required.",
  alternates: { canonical: "/stream" },
};

export default async function StreamPage() {
  const { member, hostId } = await streamVisitor();
  return (
    <div className="om-stream">
      <header className="stream-nav"><nav aria-label="Stream navigation">
        <Link href="/" className="stream-wordmark"><img src="/images/homepage/favicon.svg" width="30" height="30" alt="" />ONE MISSION</Link>
        <Link className="stream-back" href={member ? "/portal/trading" : "/login?redirect=%2Fstream"}>{member ? "Open OM OS" : "Member sign in"}</Link>
      </nav></header>
      <div className="stream-content">
        <div className="stream-heading">
          <h1>One Mission <span>Live</span></h1>
          <p>Watch the trading desk live with Matthew Thayer.</p>
        </div>
        <StreamRoom relay={relayOrigin()} host={Boolean(hostId)} />
      </div>
      <MemberWorkspacePreview member={member} />
    </div>
  );
}
