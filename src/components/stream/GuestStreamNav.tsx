"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Compass, Globe, GraduationCap, LineChart, PlayCircle, Radio, UserRound } from "lucide-react";
import { AppDock } from "@/components/om/AppDock";
import "../om/os.css";
import "../om/os-dock.css";
import "../om/os-themes.css";
import "./guest-stream-nav.css";

export function GuestStreamNav() {
  const path = usePathname();
  const inTutorials = path === "/tutorials";
  const inStream = path === "/stream";
  const inAcademy = path === "/academy" || path.startsWith("/academy/");
  const inMission = path === "/one-mission" || path === "/coneqtx";
  return <header className="om-look-graphite guest-stream-header">
    <div className="om-app om-os guest-stream-nav">
      <div className="guest-stream-frame">
        <div className="guest-stream-bar">
          <Link href="/" className="guest-stream-brand" aria-label="One Mission home">
            <svg viewBox="0 0 58 28" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="14" r="9.6" /><path d="M22.5 24 30.5 5.2c.5-1.2 2.2-1.2 2.7 0l5 12.3c.5 1.2 2.2 1.2 2.7 0l5-12.3c.5-1.2 2.2-1.2 2.7 0L56.8 24" />
            </svg><span>OM OS</span>
          </Link>
          <div className="guest-stream-actions">
            <button type="button" data-no-i18n translate="no" aria-label="English / Español"
              onClick={() => window.dispatchEvent(new Event("om-lang-toggle"))}>
              <Globe size={16} aria-hidden="true" />EN / ES
            </button>
            <Link href={"/login?redirect=" + encodeURIComponent(path || "/stream")} className="guest-stream-signin"><UserRound size={16} aria-hidden="true" />{inStream ? "Member sign in" : "Sign in"}</Link>
          </div>
        </div>
        <nav className="om-workspace-links" aria-label="Workspace sections">
          <Link href="/login?redirect=%2Fportal%2Ftrading" prefetch={false} title="Sign in to use the trading desk"><LineChart size={16} aria-hidden="true" />Trading desk</Link>
          <Link href="/tutorials" aria-current={inTutorials ? "page" : undefined}><PlayCircle size={16} aria-hidden="true" />Tutorials</Link>
          <Link href="/stream" prefetch={false} aria-current={inStream ? "page" : undefined}><Radio size={16} aria-hidden="true" />Stream</Link>
          <Link href="/academy" aria-current={inAcademy ? "page" : undefined}><GraduationCap size={16} aria-hidden="true" />Academy</Link>
          <Link href="/one-mission" aria-current={inMission ? "page" : undefined}><Compass size={16} aria-hidden="true" />One Mission</Link>
        </nav>
      </div>
    </div>
  </header>;
}

export function GuestStreamDock() {
  return <div className="om-look-graphite guest-stream-dock-frame">
    <div className="om-app om-os guest-stream-dock"><Suspense fallback={null}><AppDock guest /></Suspense></div>
  </div>;
}
