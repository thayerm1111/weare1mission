import test from "node:test";
import assert from "node:assert/strict";
import {
  createGoldMacroReader, latestDxy, latestRealYield,
  latestTreasuryRealYield, treasuryRealYieldUrls,
} from "../src/lib/gold/macro";

const MINUTE = 60_000;
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-06T14:00:00Z"); // Sunday: Friday/daily observations remain valid.
const YIELD_AT = Date.parse("2026-12-03T00:00:00Z");

function yahoo(at = Date.parse("2026-12-04T21:00:00Z"), overrides: Record<string, unknown> = {}) {
  return { chart: { result: [{ meta: {
    symbol: "DX-Y.NYB", instrumentType: "INDEX", currency: "USD",
    regularMarketPrice: 103.42, regularMarketTime: at / 1_000, ...overrides,
  } }], error: null } };
}

function csv(date = "2026-12-03", value: number | string = 2.95) {
  return `observation_date,DFII10\n${date},${value}\n`;
}

function treasuryEntry(date: string | null, value: number | string | null) {
  const dateTag = date === null ? "" : `<d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE>`;
  const valueTag = value === null ? '<d:TC_10YEAR m:type="Edm.Double" m:null="true" />' :
    `<d:TC_10YEAR m:type="Edm.Double">${value}</d:TC_10YEAR>`;
  return `<entry><updated>2026-12-04T20:44:46Z</updated><content type="application/xml"><m:properties>${dateTag}${valueTag}</m:properties></content></entry>`;
}

function xml(...entries: string[]) {
  return '<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom" ' +
    'xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" ' +
    'xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">' + entries.join("") + "</feed>";
}

type Provider = "dxy" | "treasury" | "fred";
type Route = (url: URL, at: number) => Response | Promise<Response>;

function harness(start = NOW) {
  const clock = { now: start };
  const calls: { provider: Provider; url: URL; at: number }[] = [];
  const routes: Record<Provider, Route> = {
    dxy: (_url, at) => Response.json(yahoo(at - 60 * MINUTE)),
    treasury: () => new Response(xml(treasuryEntry("2026-12-03", 2.95))),
    fred: () => new Response(csv()),
  };
  const fetcher: typeof fetch = async input => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const provider: Provider = url.hostname.endsWith(".finance.yahoo.com") ? "dxy" :
      url.hostname === "home.treasury.gov" ? "treasury" : "fred";
    assert.ok(provider !== "fred" || url.hostname === "fred.stlouisfed.org", `Unexpected network destination: ${url.origin}`);
    calls.push({ provider, url, at: clock.now });
    return routes[provider](url, clock.now);
  };
  return {
    clock, calls, routes,
    count: (provider: Provider) => calls.filter(call => call.provider === provider).length,
    read: createGoldMacroReader({ fetcher, now: () => clock.now }),
  };
}

const unavailable = () => new Response("Upstream unavailable", { status: 503 });

test("DXY uses the exact Yahoo index and retains its Friday timestamp over the weekend", () => {
  const at = Date.parse("2026-12-04T21:00:00Z");
  assert.deepEqual(latestDxy(yahoo(at), NOW), { value: 103.42, at });
  assert.equal(latestDxy({ chart: { result: null, error: { code: "Not Found" } } }, NOW), null);
  assert.equal(latestDxy(null, NOW), null);
});

test("DXY rejects other instruments, coercible missing fields, future quotes, and the four-day boundary", () => {
  const invalid = [
    { symbol: "DXY" }, { symbol: "DX-Y.NYB ", instrumentType: "INDEX" },
    { symbol: "UUP", instrumentType: "ETF" }, { instrumentType: "EQUITY" },
    { regularMarketPrice: null }, { regularMarketPrice: "" }, { regularMarketPrice: "103.42" },
    { regularMarketPrice: 0 }, { regularMarketPrice: Infinity },
    { regularMarketTime: null }, { regularMarketTime: "" },
    { regularMarketTime: (NOW + 1_000) / 1_000 }, { regularMarketTime: (NOW - 4 * DAY) / 1_000 },
  ];
  for (const meta of invalid) assert.equal(latestDxy(yahoo(undefined, meta), NOW), null, JSON.stringify(meta));
  const at = NOW - 4 * DAY + 1_000;
  assert.deepEqual(latestDxy(yahoo(at), NOW), { value: 103.42, at });
});

test("FRED reads its actual CSV shape, skips missing publications, and permits genuine zero/negative real yields", () => {
  assert.deepEqual(latestRealYield("observation_date,DFII10\n2026-12-02,2.91\n2026-12-03,2.95\n2026-12-04,.\n", NOW),
    { value: 2.95, at: YIELD_AT });
  assert.deepEqual(latestRealYield("DATE,DFII10\n2026-12-03,0\n", NOW), { value: 0, at: YIELD_AT });
  assert.deepEqual(latestRealYield(csv("2026-12-03", -0.25), NOW), { value: -0.25, at: YIELD_AT });
});

test("FRED rejects blank/null values, wrong series, invalid dates, future dates, and ten-day-old observations", () => {
  for (const raw of [csv("2026-12-03", ""), csv("2026-12-03", " "), csv("2026-12-03", "null"),
    "observation_date,DGS10\n2026-12-03,4.25", "<html>Access denied</html>",
    csv("2026-11-31"), csv("2026-12-07"), csv("2026-11-01")]) {
    assert.equal(latestRealYield(raw, NOW), null, raw);
  }
  assert.equal(latestRealYield(csv(), YIELD_AT + 10 * DAY), null);
  assert.deepEqual(latestRealYield(csv(), YIELD_AT + 10 * DAY - 1), { value: 2.95, at: YIELD_AT });
});

test("Treasury parses official namespaced entries and chooses the newest valid observation", () => {
  const raw = xml(treasuryEntry("2026-12-03", 2.95), treasuryEntry("2026-12-02", 2.91), treasuryEntry("2026-12-04", null));
  assert.deepEqual(latestTreasuryRealYield(raw, NOW), { value: 2.95, at: YIELD_AT });
  assert.deepEqual(latestTreasuryRealYield(xml(treasuryEntry("2026-12-03", 0)), NOW), { value: 0, at: YIELD_AT });
});

test("Treasury never joins dates and rates from different entries or converts null/empty fields into zero", () => {
  const invalid = [
    xml(treasuryEntry("2026-12-03", null), treasuryEntry(null, 2.95)),
    xml(treasuryEntry("2026-12-03", "")), xml(treasuryEntry("2026-12-03", " ")),
    xml(treasuryEntry("2026-12-03", "null")), xml(treasuryEntry("2026-11-31", 2.95)),
    xml(treasuryEntry("2026-12-07", 2.95)), xml(treasuryEntry("2026-11-01", 2.95)),
    xml(treasuryEntry("2026-12-03", 2.95).replaceAll("TC_10YEAR", "TC_5YEAR")),
  ];
  for (const raw of invalid) assert.equal(latestTreasuryRealYield(raw, NOW), null, raw);
  assert.equal(latestTreasuryRealYield(xml(treasuryEntry("2026-12-03", 2.95)), YIELD_AT + 10 * DAY), null);
});

test("Treasury monthly URLs handle year rollover and unequal month lengths", () => {
  for (const [at, months] of [
    ["2027-01-01T00:00:00Z", ["202701", "202612"]],
    ["2027-03-31T23:59:59Z", ["202703", "202702"]],
  ] as const) {
    const urls = treasuryRealYieldUrls(Date.parse(at)).map(value => new URL(value));
    assert.deepEqual(urls.map(url => url.searchParams.get("field_tdr_date_value_month")), [...months]);
    for (const url of urls) {
      assert.equal(url.origin, "https://home.treasury.gov");
      assert.equal(url.searchParams.get("data"), "daily_treasury_real_yield_curve");
    }
  }
});

test("successful DXY and real-yield reads refresh independently after five and fifteen minutes", async () => {
  const h = harness();
  const first = await h.read();
  assert.equal(first.available, true);
  assert.equal(first.dollarIndex, 103.42);
  assert.equal(first.realYield10y, 2.95);
  assert.equal(first.realYieldAt, YIELD_AT);
  assert.equal(first.dollarIndexFeed?.status, "observed");
  assert.equal(first.realYieldFeed?.status, "observed");
  assert.equal(first.dollarIndexFeed?.checkedAt, NOW);
  assert.equal(first.realYieldFeed?.checkedAt, NOW);
  assert.ok(first.dollarIndexFeed?.source);
  assert.ok(first.realYieldFeed?.source);
  assert.equal(new URL(first.realYieldFeed!.sourceUrl).hostname, "home.treasury.gov");
  h.clock.now = NOW + 5 * MINUTE - 1;
  await h.read();
  assert.deepEqual([h.count("dxy"), h.count("treasury"), h.count("fred")], [1, 1, 1]);
  h.clock.now++;
  await h.read();
  assert.deepEqual([h.count("dxy"), h.count("treasury"), h.count("fred")], [2, 1, 1]);
  h.clock.now = NOW + 15 * MINUTE;
  await h.read();
  assert.deepEqual([h.count("dxy"), h.count("treasury"), h.count("fred")], [3, 2, 2]);
});

test("a failed DXY source recovers after one minute without refetching a successful real yield", async () => {
  const h = harness();
  h.routes.dxy = unavailable;
  const first = await h.read();
  assert.equal(first.available, true);
  assert.equal(first.dollarIndex, null);
  assert.equal(first.dollarIndexFeed?.status, "unavailable");
  assert.ok(first.dollarIndexFeed?.error);
  assert.equal(first.realYield10y, 2.95);
  h.clock.now += MINUTE - 1;
  await h.read();
  assert.equal(h.count("dxy"), 1);
  h.clock.now++;
  h.routes.dxy = (_url, at) => Response.json(yahoo(at - MINUTE));
  const recovered = await h.read();
  assert.equal(recovered.dollarIndex, 103.42);
  assert.equal(recovered.dollarIndexFeed?.status, "observed");
  assert.ok(recovered.dollarIndexFeed?.error == null);
  assert.equal(recovered.dollarIndexFeed?.checkedAt, h.clock.now);
  assert.equal(recovered.realYieldFeed?.checkedAt, NOW);
  assert.deepEqual([h.count("dxy"), h.count("treasury"), h.count("fred")], [2, 1, 1]);
});

test("failed real-yield sources recover independently while DXY remains cached", async () => {
  const h = harness();
  h.routes.treasury = unavailable;
  h.routes.fred = async () => { throw new Error("Source connection failed"); };
  const first = await h.read();
  assert.equal(first.available, true);
  assert.equal(first.realYield10y, null);
  assert.equal(first.realYieldFeed?.status, "unavailable");
  assert.ok(first.realYieldFeed?.error);
  assert.equal(h.count("treasury"), 2, "current and previous months were attempted");
  h.clock.now += MINUTE - 1;
  await h.read();
  assert.equal(h.count("fred"), 1);
  h.clock.now++;
  h.routes.fred = () => new Response(csv());
  const recovered = await h.read();
  assert.equal(recovered.realYield10y, 2.95);
  assert.equal(recovered.realYieldAt, YIELD_AT);
  assert.equal(recovered.realYieldFeed?.status, "observed");
  assert.ok(recovered.realYieldFeed?.error == null);
  assert.equal(new URL(recovered.realYieldFeed!.sourceUrl).hostname, "fred.stlouisfed.org");
  assert.equal(h.count("dxy"), 1);
  assert.equal(h.count("treasury"), 3, "successful FRED fallback avoids a previous-month request");
});

test("refresh failures preserve original observations until each field expires", async () => {
  const h = harness();
  const dxyAt = Date.parse("2026-12-04T20:00:00Z");
  h.routes.dxy = () => Response.json(yahoo(dxyAt));
  await h.read();
  h.routes.dxy = h.routes.treasury = h.routes.fred = unavailable;
  h.clock.now += 15 * MINUTE;
  const retained = await h.read();
  assert.equal(retained.dollarIndex, 103.42);
  assert.equal(retained.dollarIndexAt, dxyAt);
  assert.equal(retained.realYield10y, 2.95);
  assert.equal(retained.realYieldAt, YIELD_AT);
  assert.equal(retained.dollarIndexFeed?.status, "cached");
  assert.equal(retained.realYieldFeed?.status, "cached");
  assert.equal(retained.realYieldFeed?.checkedAt, h.clock.now);
  assert.ok(retained.realYieldFeed?.error);
  h.clock.now = dxyAt + 4 * DAY;
  const oneExpired = await h.read();
  assert.equal(oneExpired.dollarIndex, null);
  assert.equal(oneExpired.dollarIndexFeed?.status, "unavailable");
  assert.equal(oneExpired.realYield10y, 2.95);
  assert.equal(oneExpired.available, true);
  h.clock.now = YIELD_AT + 10 * DAY;
  const bothExpired = await h.read();
  assert.equal(bothExpired.realYield10y, null);
  assert.equal(bothExpired.realYieldAt, null);
  assert.equal(bothExpired.realYieldFeed?.status, "unavailable");
  assert.equal(bothExpired.available, false);
});

test("real-yield selection prefers the newest observation and Treasury on a date tie", async () => {
  for (const [treasuryDate, fredDate, expected, hostname] of [
    ["2026-12-03", "2026-12-04", 3.01, "fred.stlouisfed.org"],
    ["2026-12-04", "2026-12-03", 2.95, "home.treasury.gov"],
    ["2026-12-04", "2026-12-04", 2.95, "home.treasury.gov"],
  ] as const) {
    const h = harness();
    h.routes.treasury = () => new Response(xml(treasuryEntry(treasuryDate, 2.95)));
    h.routes.fred = () => new Response(csv(fredDate, 3.01));
    const result = await h.read();
    assert.equal(result.realYield10y, expected);
    assert.equal(result.realYieldAt, Date.parse("2026-12-04T00:00:00Z"));
    assert.equal(new URL(result.realYieldFeed!.sourceUrl).hostname, hostname);
    assert.equal(h.count("treasury"), 1);
  }
});

test("an empty January feed falls back to December without fabricating a January observation", async () => {
  const h = harness(Date.parse("2027-01-03T12:00:00Z"));
  h.routes.fred = unavailable;
  h.routes.treasury = url => new Response(url.searchParams.get("field_tdr_date_value_month") === "202612" ?
    xml(treasuryEntry("2026-12-30", 2.88)) : xml());
  const result = await h.read();
  assert.equal(result.realYield10y, 2.88);
  assert.equal(result.realYieldAt, Date.parse("2026-12-30T00:00:00Z"));
  assert.equal(result.realYieldFeed?.status, "observed");
  assert.equal(new URL(result.realYieldFeed!.sourceUrl).hostname, "home.treasury.gov");
  assert.deepEqual(h.calls.filter(call => call.provider === "treasury").map(call => call.url.searchParams.get("field_tdr_date_value_month")),
    ["202701", "202612"]);
});

test("an older fallback or a future observation cannot replace a newer retained value", async () => {
  const h = harness();
  const dxyAt = Date.parse("2026-12-04T21:00:00Z");
  h.routes.dxy = () => Response.json(yahoo(dxyAt));
  h.routes.treasury = () => new Response(xml(treasuryEntry("2026-12-04", 3.01)));
  const first = await h.read();
  h.clock.now += 15 * MINUTE;
  h.routes.dxy = () => Response.json(yahoo(dxyAt - 60 * MINUTE, { regularMarketPrice: 102 }));
  h.routes.treasury = () => new Response(xml(treasuryEntry("2026-11-30", 2.78)));
  h.routes.fred = () => new Response(csv("2026-12-07", 3.5));
  const second = await h.read();
  assert.equal(second.dollarIndex, first.dollarIndex);
  assert.equal(second.dollarIndexAt, first.dollarIndexAt);
  assert.equal(second.realYield10y, first.realYield10y);
  assert.equal(second.realYieldAt, first.realYieldAt);
  assert.equal(second.realYieldFeed?.sourceUrl, first.realYieldFeed?.sourceUrl);
});

test("concurrent readers share one refresh while Treasury and FRED start in parallel", async () => {
  const h = harness();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  for (const provider of ["dxy", "treasury", "fred"] as const) {
    const respond = h.routes[provider];
    h.routes[provider] = async (url, at) => { await gate; return respond(url, at); };
  }
  const pending = [h.read(), h.read(), h.read()];
  await new Promise<void>(resolve => setImmediate(resolve));
  try {
    assert.deepEqual([h.count("dxy"), h.count("treasury"), h.count("fred")], [1, 1, 1]);
  } finally { release(); }
  const results = await Promise.all(pending);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[1], results[2]);
  assert.equal(results[0].realYield10y, 2.95);
});
