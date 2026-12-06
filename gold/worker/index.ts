import { createServer } from "node:http";
import { scanGoldPaper } from "../../src/lib/gold/scanner";

const interval = 30_000;
let stopping = false;
let lastSuccess: number | null = null;
const port = Number(process.env.PORT || 8080);
const server = createServer((req, res) => {
  if (req.url !== "/health") { res.writeHead(404); res.end(); return; }
  const healthy = lastSuccess !== null && Date.now() - lastSuccess < 120_000;
  res.writeHead(healthy ? 200 : 503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ service: "gold-paper-worker", mode: "paper", healthy, lastSuccess }));
});
server.listen(port, "0.0.0.0");
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => { stopping = true; });

async function run() {
  while (!stopping) {
    const started = Date.now();
    try {
      const result = await scanGoldPaper();
      lastSuccess = Date.now();
      console.log(JSON.stringify({ at: new Date().toISOString(), service: "gold-paper", ...result }));
    } catch (error) {
      console.error(JSON.stringify({ at: new Date().toISOString(), service: "gold-paper", error: error instanceof Error ? error.message.slice(0, 120) : "scan_failed" }));
    }
    const delay = Math.max(1_000, interval - (Date.now() - started));
    await new Promise(resolve => setTimeout(resolve, delay));
  }
  server.close();
}
run().catch(() => { process.exitCode = 1; server.close(); });
