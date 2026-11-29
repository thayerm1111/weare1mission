"use client";

import { Activity, BookOpen, ChartCandlestick, ChevronDown, Gauge, Layers3, Link2, LockKeyhole, Orbit, Sparkles } from "lucide-react";
import Link from "next/link";
import { NAV } from "@/lib/floor/nav";
import { guides } from "@/lib/training/guides";
import { ProductPreview } from "./HomepagePreviews";
import "./member-workspace-preview.css";

const tools = {
  atlas: { name: "Atlas", description: "Gold analysis and voice guidance", icon: Orbit },
  genx: { name: "GenX", description: "Gold and forex setups", icon: Layers3 },
  plays: { name: "OM AI Plays", description: "Multi-timeframe signal generation", icon: Sparkles },
  strata: { name: "Strata", description: "Price action and retest levels", icon: ChartCandlestick },
  pulse: { name: "Market Pulse", description: "Market scans and ranked pairs", icon: Activity },
  flow: { name: "FLOW", description: "Connected accounts and execution", icon: Link2 },
  nitrous: { name: "Nitrous", description: "Gold automation and open positions", icon: Gauge },
} as const;

function isPreviewTool(key: string): key is keyof typeof tools {
  return Object.prototype.hasOwnProperty.call(tools, key);
}

export function MemberWorkspacePreview({ member = false }: { member?: boolean }) {
  const memberLink = (href: string) => member ? href : "/login?redirect=" + encodeURIComponent(href);
  return (
    <section className="om-member-preview" id="member-workspace" aria-labelledby="om-member-heading">
      <div className="om-member-intro">
        <div>
          <h2 id="om-member-heading">Inside OM OS</h2>
          <p>{member ? "Open a trading tool or watch a walkthrough." : "Select a tool to preview it. Members can watch tutorials, generate signals and trade."}</p>
        </div>
        {!member && <a className="om-member-join" href="/signup">Get member access</a>}
      </div>
      <Link className="om-member-lessons" href={memberLink("/portal/tutorials")}>
        <img src={guides.atlas.poster} width="220" height="124" loading="lazy" alt="" />
        <span className="om-member-copy">
          <strong><BookOpen size={18} aria-hidden="true" /> Tutorial videos</strong>
          <span>Getting started, Atlas, GenX, Strata, OM AI Plays and Nitrous</span>
        </span>
        {!member && <LockKeyhole aria-label="Members only" size={17} className="om-member-lock" />}
      </Link>
      <ul className="om-member-tools" aria-label="OM OS trading tools">
        {NAV.map(({ key, href }) => {
          if (!isPreviewTool(key)) return null;
          const { name, description, icon: Icon } = tools[key];
          const heading = <>
            <Icon size={23} aria-hidden="true" className="om-member-icon" />
            <span className="om-member-copy"><strong>{name}</strong><span>{description}</span></span>
          </>;
          if (member) return <li key={key}>{key === "atlas"
            ? <a className="om-member-tool" href={href}>{heading}</a>
            : <Link className="om-member-tool" href={href}>{heading}</Link>}</li>;
          const sample = key === "pulse" || key === "flow";
          return <li key={key}>
            <details className="om-tool-preview">
              <summary className="om-member-tool">{heading}<ChevronDown size={17} aria-hidden="true" className="om-expand-icon" /></summary>
              <div className="om-expanded-preview">
                {sample ? <div className="om-sample-workspace" aria-label={name + " sample preview"}>
                  <ProductPreview product={key} onSelectProduct={() => {}} />
                </div> : <img src={guides[key].poster} width="1280" height="720" loading="lazy" alt={name + " workspace preview"} />}
                <a className="om-preview-signin" href={memberLink(href)}><LockKeyhole size={15} aria-hidden="true" /> Sign in to use {name}</a>
              </div>
            </details>
          </li>;
        })}
      </ul>
    </section>
  );
}
