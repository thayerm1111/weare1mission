import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { ConeqtxShowcase } from "@/components/mission/ConeqtxShowcase";
import "@/app/stream/stream.css";

export const metadata: Metadata = {
  title: "Explore ConeqtX | One Mission",
  alternates: { canonical: "/coneqtx" },
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function MemberConeqtxPage({ searchParams }: { searchParams: SearchParams }) {
  const { member } = await streamVisitor();
  if (!member) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
    }
    redirect("/coneqtx" + (query.size ? "?" + query.toString() : ""));
  }
  const referral = Array.isArray(searchParams.ref) ? searchParams.ref[0] : searchParams.ref;
  return <div className="om-stream om-stream--member"><div className="stream-content cq-content"><ConeqtxShowcase member referral={referral} /></div></div>;
}
