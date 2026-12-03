"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** These public routes own their chrome. Other routes keep the existing shell. */
export function LegacySiteChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return pathname === "/" || pathname === "/login" || pathname === "/stream" || pathname === "/academy" || pathname.startsWith("/academy/") || pathname === "/tutorials" || pathname === "/one-mission" || pathname === "/coneqtx" ? null : children;
}
