import { CashtrapFrame } from "@/components/om/CashtrapFrame";
import { PortalNotConfigured } from "@/components/portal/PortalNotConfigured";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import "./cashtrap.css";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Cashtrap | One Mission" } };

export default function CashtrapPage() {
  if (!isSupabaseConfigured) return <PortalNotConfigured />;
  return <CashtrapFrame />;
}
