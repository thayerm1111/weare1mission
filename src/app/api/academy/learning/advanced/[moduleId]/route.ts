import { getAdvancedModule, postAdvancedModule } from "@/lib/training/advanced-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

type Context = { params: { moduleId: string } };
export async function GET(_request: Request, { params }: Context) { return getAdvancedModule(params.moduleId); }
export async function POST(request: Request, { params }: Context) { return postAdvancedModule(request, params.moduleId); }
