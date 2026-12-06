import { GoldWorkspace } from "@/components/om/gold/GoldWorkspace";
import { PortalNotConfigured } from "@/components/portal/PortalNotConfigured";
import { isSupabaseConfigured } from "@/lib/supabase/config";

export const metadata = { title: { absolute: "Gold Automation | One Mission" } };
export const dynamic = "force-dynamic";

/** Portal layout and every data route independently enforce active-member access. */
export default function GoldPage() {
  if (!isSupabaseConfigured) return <PortalNotConfigured />;
  return <GoldWorkspace />;
}
