"use client";

import { useEffect, useRef } from "react";

export function CashtrapFrame() {
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const shell = frame.closest(".om-app") ?? document.body;
    let dock: HTMLElement | null = null, header: HTMLElement | null = null;
    const viewport = window.visualViewport;
    let pending = 0;
    const measure = () => {
      pending = 0;
      const bottom = viewport ? viewport.height + viewport.offsetTop : window.innerHeight;
      const dockTop = dock?.getClientRects().length ? dock.getBoundingClientRect().top : bottom;
      const top = Math.max(viewport?.offsetTop ?? 0, frame.getBoundingClientRect().top);
      const available = Math.floor(Math.min(bottom, dockTop) - top - 8);
      // In short landscape windows the portal header can scroll away to give the tool more room.
      frame.style.height = Math.max(120, available) + "px";
    };
    const schedule = () => { if (!pending) pending = window.requestAnimationFrame(measure); };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const observeShell = () => {
      const nextDock = shell.querySelector<HTMLElement>("nav.om-os-dock");
      const nextHeader = shell.querySelector<HTMLElement>(".om-nav-wrap");
      if (dock !== nextDock) {
        if (dock) observer?.unobserve(dock);
        dock = nextDock;
        if (dock) observer?.observe(dock);
      }
      if (header !== nextHeader) {
        if (header) observer?.unobserve(header);
        header = nextHeader;
        if (header) observer?.observe(header);
      }
      schedule();
    };
    const mounts = new MutationObserver(observeShell);
    mounts.observe(shell, { childList: true });
    observeShell();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { passive: true });
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    return () => {
      mounts.disconnect();
      observer?.disconnect();
      window.cancelAnimationFrame(pending);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
    };
  }, []);

  return <iframe ref={ref} className="om-cashtrap-workspace" title="Cashtrap five-minute forex scanner" src="/cashtrap/index.html" allowFullScreen />;
}
