import type { ManualAccess } from "@/lib/stream-manual-access";
import { relayOrigin } from "@/app/stream/server";
import { MemberWorkspacePreview } from "@/components/public-homepage/MemberWorkspacePreview";
import { MissionOverview } from "@/components/mission/MissionOverview";
import { StreamRoom } from "./StreamRoom";
import "@/app/stream/stream.css";

export function StreamWorkspace({ member, host, manualAccess }: { member: boolean; host: boolean; manualAccess: ManualAccess }) {
  return <>
    <div className="stream-content">
      <div className="stream-heading">
        <h1>One Mission <span>Live</span></h1>
        {!member && <p>Watch free. No sign-in required.</p>}
      </div>
      <StreamRoom relay={relayOrigin()} host={host} manualAccess={manualAccess} />
      <MissionOverview member={member} compact />
    </div>
    <MemberWorkspacePreview member={member} />
  </>;
}
