import { PACKS } from "@/lib/creditConfig";

/** Browser-safe labels and the read-only billing summary shown by Approvals. */
export type PackKey = "starter" | "trader" | "pro" | "autorefill";

export type MemberBilling = {
  packs: Record<PackKey, number>;
  creditsBought: number;
  lastPurchaseAt: string | null;
  sub: { plan: string; label: string; status: string; active: boolean; periodEnd: string | null; cancelAtPeriodEnd: boolean } | null;
  autoRefill: { enabled: boolean; credits: number | null; last4: string | null } | null;
};

export const PACK_LABELS: Record<PackKey, string> = {
  starter: `${PACKS.find((p) => p.id === "starter")?.label ?? "Starter"} (${PACKS.find((p) => p.id === "starter")?.credits ?? 50})`,
  trader: `${PACKS.find((p) => p.id === "trader")?.label ?? "Trader"} (${PACKS.find((p) => p.id === "trader")?.credits ?? 200})`,
  pro: `${PACKS.find((p) => p.id === "pro")?.label ?? "Pro"} (${PACKS.find((p) => p.id === "pro")?.credits ?? 500})`,
  autorefill: "Auto-refill top-up",
};
