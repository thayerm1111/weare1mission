import type { ReactNode } from "react";
import { GuestStreamDock, GuestStreamNav } from "@/components/stream/GuestStreamNav";
import "@/app/stream/stream.css";

export default function PublicWorkspaceLayout({ children }: { children: ReactNode }) {
  return (
    <div className="om-stream">
      <GuestStreamNav />
      {children}
      <GuestStreamDock />
    </div>
  );
}
