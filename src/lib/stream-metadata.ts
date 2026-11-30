import type { Metadata } from "next";
import { buildMetadata } from "@/lib/metadata";

const title = "One Mission Live | Live Trading";

// Both stream routes share one public preview because guests opening the
// member URL are redirected to /stream before the page is rendered.
export const streamMetadata: Metadata = {
  ...buildMetadata({
    title,
    description:
      "Watch live trading, follow the market analysis, and learn alongside the One Mission community. Free to watch.",
    path: "/stream",
    image: "/images/og-stream-v1.png",
  }),
  title: { absolute: title },
};
