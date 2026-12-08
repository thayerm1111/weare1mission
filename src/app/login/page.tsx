import type { Metadata, Viewport } from "next";
import { LoginExperience } from "./LoginExperience";
import { buildMetadata } from "@/lib/metadata";
import { cashtrapMetadata } from "@/lib/cashtrap/metadata";

const loginMetadata: Metadata = {
  ...buildMetadata({
    title: "Log in — One Mission",
    description: "Sign in to your One Mission trading workspace. Your intelligence, tools and connected accounts, together.",
    path: "/login",
    image: "/images/homepage/hero-poster.jpg",
  }),
  title: { absolute: "Log in — One Mission" },
  icons: { icon: { url: "/images/homepage/favicon.svg", type: "image/svg+xml" } },
};

export const viewport: Viewport = { themeColor: "#08090b" };

type Props = { searchParams: { redirect?: string | string[] } };

export function generateMetadata({ searchParams }: Props): Metadata {
  return searchParams.redirect === "/portal/cashtrap" ? cashtrapMetadata : loginMetadata;
}

export default function LoginPage({ searchParams }: Props) {
  return <LoginExperience redirect={searchParams.redirect} />;
}
