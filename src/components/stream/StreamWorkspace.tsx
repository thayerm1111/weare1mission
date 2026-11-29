import { relayOrigin } from "@/app/stream/server";
import { MemberWorkspacePreview } from "@/components/public-homepage/MemberWorkspacePreview";
import { StreamRoom } from "./StreamRoom";
import "@/app/stream/stream.css";

export function StreamWorkspace({ member, host }: { member: boolean; host: boolean }) {
  return <>
    <div className="stream-content">
      <div className="stream-heading">
        <h1>One Mission <span>Live</span></h1>
        <p>Watch the trading desk live with Matthew Thayer.</p>
      </div>
      <StreamRoom relay={relayOrigin()} host={host} />
    </div>
    <MemberWorkspacePreview member={member} />
  </>;
}
