import "server-only";

// Next.js rejects importing this entry point into a browser component. Pure
// implementations remain separately importable by the Node test/worker runtime.
export { generatePossibleEntry } from "./generate";
export { strataPresentation } from "./presentation";
