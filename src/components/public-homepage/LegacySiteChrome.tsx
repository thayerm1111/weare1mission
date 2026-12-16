"use client";

import { usePathname, useSelectedLayoutSegment } from "next/navigation";
import type { ReactNode } from "react";

/** These public routes own their chrome. Other routes keep the existing shell. */
export function LegacySiteChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const segment = useSelectedLayoutSegment();
  return pathname === "/" || pathname === "/login" || segment === "login" || pathname === "/stream" || pathname === "/stream/embed" || pathname === "/academy" || pathname.startsWith("/academy/") || pathname === "/tutorials" || pathname === "/one-mission" || pathname === "/coneqtx" ? null : children;
}
