"use client";

import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { activeKey, type NavKey } from "@/lib/floor/nav";
import { ProductIcon } from "./ProductIcon";
import { notifyDockNavigation, startDockGesture } from "./dock-gesture";

const APPS = [
  { key: "floor" as const, label: "OM OS", dockLabel: "OM OS", href: "/portal/trading", hard: false },
  { key: "atlas" as const, label: "Atlas Command Center", dockLabel: "Atlas", href: "/command-center", hard: true },
  { key: "genx" as const, label: "GENX", dockLabel: "GENX", href: "/portal/genx", hard: false },
  { key: "strata" as const, label: "STRATA", dockLabel: "STRATA", href: "/portal/strata", hard: false },
  { key: "plays" as const, label: "OM AI Plays", dockLabel: "OM AI Plays", href: "/portal/signals", hard: false },
  { key: "pulse" as const, label: "Pulse", dockLabel: "Pulse", href: "/portal/trading?view=pulse", hard: false },
  { key: "flow" as const, label: "FLOW", dockLabel: "FLOW", href: "/portal/trading?view=flow", hard: false },
  { key: "nitrous" as const, label: "Nitrous · Slow Drip", dockLabel: "Nitrous", href: "/portal/nitrous", hard: false },
  { key: "gold" as const, label: "Gold Automation", dockLabel: "Gold", href: "/portal/gold", hard: false },
  { key: "cashtrap" as const, label: "Cashtrap", dockLabel: "Cashtrap", href: "/portal/cashtrap", hard: false },
];

/** One persistent launcher on every screen, with the same destinations on desktop and phone. */
export function AppDock({ guest = false }: { guest?: boolean } = {}) {
  const dock = useRef<HTMLElement>(null);
  const router = useRouter();
  const path = usePathname() || "";
  const params = useSearchParams();
  const view = params.get("view");
  const here = activeKey(path, view);
  const query = params.toString();
  useEffect(() => { notifyDockNavigation(); }, [path, query]);
  useEffect(() => {
    const menu = dock.current;
    if (!menu || typeof menu.querySelector !== "function") return;
    const revealCurrent = () => {
      const scrollable = menu.scrollWidth > menu.clientWidth + 1;
      menu.toggleAttribute("data-scrollable", scrollable);
      const current = menu.querySelector<HTMLElement>('[aria-current="page"]');
      if (!current || !scrollable) return;
      const link = current.getBoundingClientRect(), bounds = menu.getBoundingClientRect();
      if (link.left < bounds.left + 6) menu.scrollLeft += link.left - bounds.left - 6;
      else if (link.right > bounds.right - 6) menu.scrollLeft += link.right - bounds.right + 6;
    };
    revealCurrent();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", revealCurrent);
      return () => window.removeEventListener("resize", revealCurrent);
    }
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [here]);
  const returnToTop = (event: ReactMouseEvent<HTMLAnchorElement>, key: NavKey, href: string) => {
    // A re-tap scrolls only the actual destination. Saved signals and engine subpages still return home.
    const current = path + (query ? `?${query}` : "");
    if (window.location.hash || here !== key || current !== href || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  return <nav ref={dock} className="om-os-dock" aria-label="One Mission apps" onPointerDown={event => {
    // A clipped launcher uses native horizontal scrolling; a fully visible launcher supports scrub-to-open.
    if (event.currentTarget.scrollWidth <= event.currentTarget.clientWidth + 1) startDockGesture(event.nativeEvent, router);
  }}>
    {APPS.map((app) => {
      const href = guest ? "/login?redirect=" + encodeURIComponent(app.href) : app.href;
      const content = <><ProductIcon kind={app.key} /><span className="om-os-app-title">{app.key === "plays" ? <><span className="om-os-title-full">{app.dockLabel}</span><span className="om-os-title-short">AI Plays</span></> : app.key === "nitrous" ? <>Nitrous<span className="om-dock-live-word"> live</span></> : app.dockLabel}</span></>;
      const props = {
        className: "om-os-app", "data-app": app.key, "aria-label": guest ? `Sign in to use ${app.dockLabel}` : app.key === "nitrous" ? undefined : app.label,
        "aria-current": here === app.key ? "page" as const : undefined,
        onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => returnToTop(event, app.key, href),
      };
      return app.hard
        ? <a key={app.key} href={href} {...props}>{content}</a>
        : <Link key={app.key} prefetch={guest ? false : undefined} href={href} {...props}>{content}</Link>;
    })}
  </nav>;
}
