import { getAdvancedMedia } from "@/lib/training/advanced-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

type Context = { params: { moduleId: string; asset: string } };
async function serve(request: Request, { params }: Context) { return getAdvancedMedia(request, params.moduleId, params.asset); }
export { serve as GET, serve as HEAD };
