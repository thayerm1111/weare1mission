import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { streamVisitor } from "@/app/stream/server";
import { ConeqtxShowcase } from "@/components/mission/ConeqtxShowcase";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Explore ConeqtX | One Mission",
  description: "Explore ConeqtX trading tools, live education, Academy learning, money tools and PRO travel benefits with One Mission.",
  alternates: { canonical: "/coneqtx" },
  openGraph: {
    title: "Explore ConeqtX with One Mission",
    description: "Trading tools. Live education. More possibilities. Discover the ConeqtX experience.",
    url: "/coneqtx",
    type: "website",
    images: [{ url: "/images/coneqtx/tap-to-trade-wide.png", width: 1672, height: 941, alt: "ConeqtX Tap to Trade product preview" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Explore ConeqtX with One Mission",
    description: "Discover trading tools, live education and the ConeqtX experience.",
    images: ["/images/coneqtx/tap-to-trade-wide.png"],
  },
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function ConeqtxPage({ searchParams }: { searchParams: SearchParams }) {
  const { member } = await streamVisitor();
  if (member) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
    }
    redirect("/portal/coneqtx" + (query.size ? "?" + query.toString() : ""));
  }
  const referral = Array.isArray(searchParams.ref) ? searchParams.ref[0] : searchParams.ref;
  return <div className="stream-content cq-content"><ConeqtxShowcase referral={referral} /></div>;
}
