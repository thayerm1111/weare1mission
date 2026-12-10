"use client";

import Link from "next/link";
import { Activity } from "lucide-react";
import { useNitrousStatus } from "./useNitrousStatus";
import "./nitrous.css";

/** No launcher or upsell. Keep a route to outstanding positions and recurring billing. */
export function NitrousAccountSummary() {
  const { data } = useNitrousStatus(60_000);
  const exposure = data?.accounts.some(account => account.positions.length > 0 || account.automationEnabled);
  const subscription = data?.addon?.subscription;
  const billing = subscription && ["trialing", "active", "past_due", "unpaid"].includes(subscription.status);
  if (!exposure && !billing) return null;
  return <Link href="/portal/nitrous" className="nitrous-summary nitrous-summary-compact">
    <Activity size={17} aria-hidden="true" />
    <span><strong>Nitrous is paused</strong><small>{exposure ? "Manage existing positions and billing" : "Manage subscription"}</small></span>
  </Link>;
}
