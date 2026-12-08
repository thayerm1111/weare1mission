import type { Metadata } from "next";
import { buildMetadata } from "@/lib/metadata";

const title = "Cashtrap | Live now on One Mission";
const card = buildMetadata({
  title,
  description: "See which forex pairs are setting up right now. Open Cashtrap for ranked signals, live candles, and the next price level to watch.",
  path: "/portal/cashtrap",
  image: "/images/cashtrap-link-preview.jpg",
});

export const cashtrapMetadata: Metadata = {
  ...card,
  title: { absolute: title },
};
