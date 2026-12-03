import { getLearningProgress, postLearningProgress } from "@/lib/training/advanced-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() { return getLearningProgress(); }
export async function POST(request: Request) { return postLearningProgress(request); }
