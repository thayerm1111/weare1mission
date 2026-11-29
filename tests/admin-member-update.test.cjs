const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const ACTOR = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const ORIGIN = "https://weare1mission.com";
const MEMBER_COLUMNS = "id, email, full_name, role, tier, status, is_creator, created_at, conectiv_username, conectiv_id, access_expires_at";
const persistedMember = {
  id: MEMBER, email: "member@example.org", full_name: "Member Example", role: "member", tier: "core",
  status: "active", is_creator: false, created_at: "2026-01-01T00:00:00.000Z",
  conectiv_username: "member", conectiv_id: "123", access_expires_at: null,
};

function load(relativePath, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const exported = {};
  new Function("require", "exports", outputText)(name => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
    return dependencies[name];
  }, exported);
  return exported;
}

const access = load("src/lib/access.ts");

function endpoint(options = {}) {
  const writes = [];
  const authCalls = [];
  const actorReads = [];
  function profileQuery(table) {
      assert.equal(table, "profiles");
      return {
        select(columns) {
          assert.equal(columns, "role");
          return { eq(key, id) {
            assert.equal(key, "id"); assert.equal(id, ACTOR);
            actorReads.push(id);
            return { async maybeSingle() {
              if (options.actorThrow) throw new Error("private authorization transport detail");
              return {
                data: options.actorMissing ? null : { role: options.role ?? "admin" },
                error: options.actorError ? { message: "private authorization provider detail" } : null,
              };
            } };
          } };
        },
        update(patch) {
          const write = { patch };
          writes.push(write);
          return { eq(key, id) {
            assert.equal(key, "id"); write.id = id;
            return { select(columns) {
              write.columns = columns;
              return { async maybeSingle() {
                if (options.writeThrow) throw new Error("private mutation transport detail");
                return {
                  data: options.missingMember ? null : options.returnedMember ?? { ...persistedMember, ...patch },
                  error: options.writeError ? { message: "private mutation provider detail" } : null,
                };
              } };
            } };
          } };
        },
      };
  }
  // The privileged client may authorize the actor, but all writes must retain the caller's identity.
  const admin = { from(table) { return { select: profileQuery(table).select }; } };
  const handlers = load("src/app/api/admin/update-member/route.ts", {
    "@/lib/access": access,
    "@/lib/supabase/server": { createClient() {
      if (options.clientThrow) throw new Error("private client configuration detail");
      if (options.noClient) return null;
      return { from(table) { return { update: profileQuery(table).update }; }, auth: { async getUser(token) {
        authCalls.push(token);
        if (options.authThrow) throw new Error("private authentication transport detail");
        return {
          data: { user: options.signedOut ? null : { id: ACTOR, user_metadata: { role: "admin" } } },
          error: options.authError ? { message: "private authentication provider detail" } : null,
        };
      } } };
    } },
    "@/lib/supabase/admin": { createAdminClient() {
      if (options.adminThrow) throw new Error("private service key configuration detail");
      return options.noAdmin ? null : admin;
    } },
  });
  function request(body = { id: MEMBER, patch: { status: "active" } }, settings = {}) {
    const headers = { "content-type": "application/json" };
    if (settings.origin !== null) headers.origin = settings.origin ?? ORIGIN;
    if (settings.authorization) headers.authorization = settings.authorization;
    return new Request(ORIGIN + "/api/admin/update-member", {
      method: "POST", headers, body: settings.rawBody ?? JSON.stringify(body),
    });
  }
  return { post: handlers.POST, request, writes, authCalls, actorReads };
}

async function expectFailure(harness, status, request = harness.request()) {
  const response = await harness.post(request);
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(typeof body.error, "string");
  assert.equal(typeof body.detail, "string");
  assert.doesNotMatch(JSON.stringify(body), /private|service key/);
  return body;
}

test("member updates require a verified sign-in and current admin profile, not user metadata", async () => {
  for (const [options, status] of [
    [{ signedOut: true }, 401], [{ authError: true }, 401], [{ role: "member" }, 403], [{ actorMissing: true }, 403],
  ]) {
    const h = endpoint(options);
    await expectFailure(h, status);
    assert.deepEqual(h.writes, []);
  }
});

test("configuration, authorization reads and transport failures fail closed with safe details", async () => {
  for (const option of ["noClient", "noAdmin", "clientThrow", "adminThrow", "authThrow", "actorError", "actorThrow"]) {
    const h = endpoint({ [option]: true });
    await expectFailure(h, 503);
    assert.deepEqual(h.writes, []);
  }
});

test("cross-origin and ambient-cookie writes without an origin are rejected before authentication", async () => {
  for (const settings of [
    { origin: "https://untrusted.example" }, { origin: "https://elsewhere.weare1mission.com" },
    { origin: "null", authorization: "Bearer token" }, { origin: null },
    { origin: "capacitor://localhost" }, { origin: "https://localhost" }, { origin: "http://localhost" },
    { origin: "https://untrusted.example", authorization: "Bearer token" },
  ]) {
    const h = endpoint();
    await expectFailure(h, 403, h.request(undefined, settings));
    assert.deepEqual(h.authCalls, []);
    assert.deepEqual(h.writes, []);
  }
  const malformed = endpoint();
  await expectFailure(malformed, 401, malformed.request(undefined, { authorization: "Basic not-a-bearer" }));
  assert.deepEqual(malformed.writes, []);
});

test("native origins and requests without an origin verify their explicit bearer credential", async () => {
  for (const origin of ["capacitor://localhost", "https://localhost", "http://localhost", null]) {
    const h = endpoint();
    const response = await h.post(h.request(undefined, { origin, authorization: "Bearer test-access-token" }));
    assert.equal(response.status, 200);
    assert.deepEqual(h.authCalls, ["test-access-token"]);
    assert.deepEqual(h.actorReads, [ACTOR]);
    assert.equal(h.writes.length, 1);
  }
  const h = endpoint({ authError: true });
  await expectFailure(h, 401, h.request(undefined, { origin: "capacitor://localhost", authorization: "Bearer invalid" }));
  assert.deepEqual(h.writes, []);
});

test("malformed bodies, unapproved fields and invalid values never reach the update", async () => {
  const invalidPatches = [
    {}, null, [], "active", { role: "admin" }, { credits: 100 }, { email: "new@example.org" },
    { status: "pending" }, { status: null }, { status: "ACTIVE" }, { tier: "owner" }, { tier: null },
    { is_creator: "true" }, { is_creator: 1 }, { access_expires_at: 123 },
    { status: "active", unexpected: true }, JSON.parse('{"__proto__":{"role":"admin"}}'),
  ];
  for (const patch of invalidPatches) {
    const h = endpoint();
    await expectFailure(h, 400, h.request({ id: MEMBER, patch }));
    assert.deepEqual(h.writes, []);
  }
  for (const body of [null, [], {}, { id: MEMBER }, { id: "not-a-uuid", patch: { status: "active" } },
    { id: MEMBER, patch: { status: "active" }, role: "admin" }]) {
    const h = endpoint();
    await expectFailure(h, 400, h.request(body));
    assert.deepEqual(h.writes, []);
  }
  const malformed = endpoint();
  await expectFailure(malformed, 400, malformed.request(undefined, { rawBody: "{" }));
  assert.deepEqual(malformed.writes, []);
});

test("expiration validation rejects loose dates, impossible calendar days and missing timezones", async () => {
  for (const access_expires_at of [
    "tomorrow", "2026-12-01", "2026-12-01T12:00:00", "2026-02-29T12:00:00Z", "2026-04-31T12:00:00Z",
    "2026-00-01T12:00:00Z", "2026-13-01T12:00:00Z", "2026-12-00T12:00:00Z", "2026-12-01T24:00:00Z",
    "2026-12-01T12:60:00Z", "2026-12-01T12:00:00+25:00", "0000-01-01T00:00:00Z",
  ]) {
    const h = endpoint();
    await expectFailure(h, 400, h.request({ id: MEMBER, patch: { access_expires_at } }));
    assert.deepEqual(h.writes, []);
  }
});

test("current membership controls can update only the chosen member and return the persisted row", async () => {
  const patches = [
    { status: "active", access_expires_at: null }, { status: "suspended" },
    ...access.TIERS.map(tier => ({ tier })), { is_creator: true }, { is_creator: false },
    { access_expires_at: "2028-02-29T12:00:00.000Z" }, { access_expires_at: "2026-12-01T12:00:00+05:30" },
  ];
  for (const patch of patches) {
    const h = endpoint();
    const response = await h.post(h.request({ id: MEMBER, patch }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.deepEqual(result.member, { ...persistedMember, ...patch });
    assert.deepEqual(h.writes, [{ id: MEMBER, patch, columns: MEMBER_COLUMNS }]);
    assert.deepEqual(h.authCalls, [undefined]);
  }
  const actual = { ...persistedMember, full_name: "Database value", access_expires_at: "2027-01-01T00:00:00+00:00" };
  const h = endpoint({ returnedMember: actual });
  assert.deepEqual((await (await h.post(h.request())).json()).member, actual);
});

test("database errors, thrown mutations and zero returned rows are never reported as success", async () => {
  for (const [options, status] of [
    [{ writeError: true }, 503], [{ writeThrow: true }, 503], [{ missingMember: true }, 404],
    [{ returnedMember: { ...persistedMember, id: ACTOR } }, 503],
  ]) {
    const h = endpoint(options);
    await expectFailure(h, status);
    assert.equal(h.writes.length, 1);
  }
});

test("trigger no-ops are rejected and equivalent saved expiration timestamps are accepted", async () => {
  for (const patch of [{ status: "suspended" }, { tier: "elite" }, { is_creator: true },
    { access_expires_at: "2027-01-01T00:00:00.000Z" }]) {
    const h = endpoint({ returnedMember: persistedMember });
    const result = await expectFailure(h, 409, h.request({ id: MEMBER, patch }));
    assert.equal(result.error, "update_not_applied");
    assert.equal(h.writes.length, 1);
  }
  const patch = { status: "active", access_expires_at: "2027-01-01T00:00:00.000Z" };
  const saved = { ...persistedMember, access_expires_at: "2027-01-01T00:00:00+00:00" };
  const h = endpoint({ returnedMember: saved });
  const response = await h.post(h.request({ id: MEMBER, patch }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).member, saved);
});
