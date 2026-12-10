import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

type Row = Record<string, unknown>;
type Route = { GET(): Promise<Response>; POST(req: Request): Promise<Response> };

function fixture(denied = false) {
  const login = { user_id: "owner", broker: "tradelocker", environment: "live", status: "connected", id: "valid" };
  const account = { user_id: "owner", environment: "live", account_id: "100001", acc_num: "1", currency: "USD", connection_id: "valid" };
  const rows: Record<string, Row[]> = {
    flow_broker_connections: [login, { ...login, id: "expired", status: "error" }, { ...login, id: "foreign", user_id: "other" }],
    flow_broker_accounts: [account, { ...account }, { ...account, account_id: "2", environment: "demo" },
      { ...account, account_id: "3", user_id: "other" }, { ...account, account_id: "4", connection_id: "expired" },
      { ...account, account_id: "5", connection_id: "foreign" }],
    gold_live_links: [{ user_id: "other", account_id: "6" }],
  };
  const reads: string[] = [];
  const admin = {
    from(table: string) {
      let filtered = rows[table];
      let remove = false;
      return {
        select() { return this; },
        eq(key: string, value: unknown) {
          filtered = filtered.filter(r => r[key] === value);
          if (remove) rows[table] = rows[table].filter(r => !filtered.includes(r));
          return this;
        },
        get data() { return filtered; },
        maybeSingle() { return { data: filtered[0] }; },
        upsert(row: Row) {
          assert.equal(table, "gold_live_links");
          rows[table] = [...rows[table].filter(r => r.user_id !== row.user_id), row];
          return {};
        },
        delete() { assert.equal(table, "gold_live_links"); remove = true; return this; },
      };
    },
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const dependencies: Record<string, unknown> = {
    "../_shared": {
      goldJson: json, goldBody: (req: Request) => req.json(), goldUnavailable: () => json({}, 503),
      requireGoldMember: (req?: Request) => denied || (req && req.headers.get("origin") !== new URL(req.url).origin)
        ? { error: json({}, 403) } : { admin, user: { id: "owner" } },
    },
    "@/lib/floor/accountState": {
      accountFigures: (user: string, a: { id: string; environment: string }) => {
        reads.push([user, a.environment, a.id].join("/"));
        return Promise.resolve({ balance: 0, equity: null, state: "last_known", at: null, note: null, raw: "private" });
      },
    },
  };
  const source = ts.transpileModule(readFileSync("src/app/api/gold/broker/route.ts", "utf8"),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const route = {} as Route;
  vm.runInNewContext(`(function(require,exports){${source}\n})`)((key: string) => {
    if (!(key in dependencies)) throw new Error("Unexpected dependency " + key);
    return dependencies[key];
  }, route);
  const post = (body: Row, origin = "https://weare1mission.com") => route.POST(new Request("https://weare1mission.com/api/gold/broker",
    { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return { rows, reads, get: route.GET, post };
}

test("Gold reads only the member's explicitly attached live account, with scoped detach", async () => {
  const f = fixture();
  const before = await (await f.get()).json();
  assert.equal(before.selected, null);
  assert.deepEqual(before.accounts.map((a: Row) => a.id), ["100001"]);
  assert.deepEqual(f.reads, []);
  assert.equal((await f.post({ action: "attach", accountId: "100001" })).status, 200);
  const after = await (await f.get()).json();
  assert.deepEqual(f.reads, ["owner/live/100001"]);
  assert.equal(after.selected, "100001");
  assert.deepEqual(after.figures, { balance: 0, equity: null, state: "last_known", at: null, note: null, reading: false });
  f.rows.flow_broker_connections[0].status = "revoked";
  const revoked = await (await f.get()).json();
  assert.equal(revoked.reconnect, true);
  assert.equal(revoked.figures, null);
  assert.equal(f.reads.length, 1);
  assert.equal((await f.post({ action: "detach" })).status, 200);
  assert.deepEqual(f.rows.gold_live_links, [{ user_id: "other", account_id: "6" }]);
});

test("Gold rejects demo, unowned, unavailable, cross-origin, credential and order requests", async () => {
  const f = fixture();
  for (const accountId of ["2", "3", "4", "5", "6"]) assert.equal((await f.post({ action: "attach", accountId })).status, 404);
  const attach = { action: "attach", accountId: "100001" };
  assert.equal((await f.post(attach, "https://example.org")).status, 403);
  for (const body of [{ ...attach, password: "unused" }, { ...attach, user_id: "other" }, { action: "execute" }])
    assert.equal((await f.post(body)).status, 400);
  assert.equal((await fixture(true).get()).status, 403);
  assert.equal((await fixture(true).post(attach)).status, 403);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.rows.gold_live_links, [{ user_id: "other", account_id: "6" }]);
});
