import type { Metadata } from "next";
import { buildMetadata } from "@/lib/metadata";

const title = "Gold Academy | One Mission";
const image = "/images/og-academy-v1.png";
const preview = buildMetadata({
  title,
  description:
    "Learn to trade gold with eight guided lessons, interactive chart practice, and step-by-step feedback. Foundations, setups, and execution with One Mission.",
  path: "/academy",
  image,
});

// Both Academy routes share one public preview because guests opening the
// member URL are redirected to /academy before the page is rendered.
export const academyMetadata: Metadata = {
  ...preview,
  title: { absolute: title },
  openGraph: {
    ...preview.openGraph,
    images: [{
      url: image,
      width: 1731,
      height: 909,
      type: "image/png",
      alt: "One Mission Gold Academy. Learn to trade gold. Eight lessons to watch, practice, and learn.",
    }],
  },
};
