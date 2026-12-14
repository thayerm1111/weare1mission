import { test } from "node:test";
import assert from "node:assert/strict";
import { fulfillCreditPack } from "../src/lib/fulfillCreditPack";

const session = { id:"cs_verified", client_reference_id:"member", mode:"payment", status:"complete", currency:"usd",
  payment_status:"paid", amount_total:3999, metadata:{ user_id:"member", pack:"trader", credits:"200" } };
type Args = Parameters<typeof fulfillCreditPack>;
const checkout = (patch: Record<string,unknown> = {}) => ({ ...session,...patch } as unknown as Args[1]);
test("paid pack and concurrent return share a session key", async () => {
  const seen = new Set<string>();
  const db = { rpc: async (name:string, args:Record<string,string>) => {
    assert.equal(name,"fulfill_credit_pack");
    assert.equal(args.p_session, session.id);
    const duplicate = seen.has(args.p_session);
    seen.add(args.p_session);
    return { data: duplicate ? "duplicate" : "credited" };
  }} as unknown as Args[0];
  assert.deepEqual(await Promise.all([fulfillCreditPack(db,checkout(),"evt"),fulfillCreditPack(db,checkout(),null)]),["credited","duplicate"]);
});
test("unpaid or mismatched Stripe sessions cannot grant credits", async () => {
  let writes = 0;
  const db = { rpc: () => { writes++; return {data:"credited"}; } } as unknown as Args[0];
  assert.equal(await fulfillCreditPack(db,checkout({payment_status:"unpaid"}),null),"pending");
  for (const patch of [{amount_total:1},{currency:"eur"},{client_reference_id:"other"},{mode:"setup"},{status:"open"},
    {metadata:{...session.metadata,credits:"500"}}]) await assert.rejects(fulfillCreditPack(db,checkout(patch),null));
  assert.equal(writes,0);
});
test("grant errors are retryable", async () => {
  const db = { rpc: () => ({error:true}) } as unknown as Args[0];
  await assert.rejects(fulfillCreditPack(db,checkout(),"evt"),/grant_failed/);
});