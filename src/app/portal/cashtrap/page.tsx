import { CashtrapFrame } from "@/components/om/CashtrapFrame";
import { PortalNotConfigured } from "@/components/portal/PortalNotConfigured";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { cashtrapMetadata } from "@/lib/cashtrap/metadata";
import "./cashtrap.css";

export const dynamic = "force-dynamic";
export const metadata = cashtrapMetadata;

export default function CashtrapPage() {
  if (!isSupabaseConfigured) return <PortalNotConfigured />;
  return <CashtrapFrame />;
}
