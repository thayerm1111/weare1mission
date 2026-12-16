import { relayOrigin } from "@/app/stream/server";
import { MemberWorkspacePreview } from "@/components/public-homepage/MemberWorkspacePreview";
import { MissionOverview } from "@/components/mission/MissionOverview";
import { StreamRoom } from "./StreamRoom";
import "@/app/stream/stream.css";

export function StreamWorkspace({ member, host, canSendManual }: { member: boolean; host: boolean; canSendManual: boolean }) {
  return <>
    <div className="stream-content">
      <div className="stream-heading">
        <h1>One Mission <span>Live</span></h1>
      </div>
      <StreamRoom relay={relayOrigin()} host={host} canSendManual={canSendManual} />
      <MissionOverview member={member} compact />
    </div>
    <MemberWorkspacePreview member={member} />
  </>;
}
