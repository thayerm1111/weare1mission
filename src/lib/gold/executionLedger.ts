/**
 * Server-only review adapter. Never import from a browser, public handler or unattended job.
 * Use the authenticated server client for identity, a separate service client for RPCs.
 * There is deliberately no task runner or default release. Future consent UI must be
 * same-origin, CSRF protected and show the exact immutable approved revision and limits.
 */
import type { GoldAdmin } from "./store";
import type { GoldLedger } from "./protectedExecution";

type Identity = {auth:{getUser():Promise<{data:{user:{id:string}|null};error:unknown}>}};
type Grant = NonNullable<Awaited<ReturnType<GoldLedger["permission"]>>>;
async function owner(auth: Identity) {
  const {data,error}=await auth.auth.getUser();
  if (error || !data.user?.id) throw new Error("authenticated_owner_required");
  return data.user.id;
}

/** Requires an explicit decision for a pre-existing, independently reviewed revision.
 * Selecting an account never calls this. Revocation does not release existing exposure.
 */
export async function goldConsentDecision(auth: Identity, admin: GoldAdmin, revision:number,
  decision:"revoke"|"confirm_demo"|"confirm_real_money") {
  if (!Number.isSafeInteger(revision) || revision<1 ||
      !["revoke","confirm_demo","confirm_real_money"].includes(decision)) return false;
  const {data,error}=await admin.rpc("gold_review_consent",{
    p_owner:await owner(auth),p_revision:revision,p_action:decision,
  });
  return !error && data===true;
}

/** One instance per attempt. Identity is checked again before committing the transaction.
 * Durable reservations remain locked after restarts, disconnection and unconfirmed writes.
 */
export async function authenticatedGoldLedger(auth: Identity, admin: GoldAdmin): Promise<GoldLedger> {
  const id=await owner(auth);
  let grant: Grant|null=null, signalJson="", reservedKey="", started=false, claimed=false;
  return {
    async permission(account,signal) {
      if (started || account.memberId!==id) return null;
      started=true;
      const {data,error}=await admin.rpc("gold_review_permission",{p_owner:id,p_account:account,p_signal:signal});
      if (error || data?.account?.memberId!==id || data?.version!==signal.version || data?.enabled!==true) return null;
      signalJson=JSON.stringify(signal);
      grant=Object.freeze({...data,account:Object.freeze({...data.account})}) as Grant;
      return grant;
    },
    async claim(intent) {
      if (!grant || claimed || intent.account.memberId!==id || intent.revision!==grant.revision ||
          JSON.stringify(intent.signal)!==signalJson) return false;
      claimed=true;
      if (await owner(auth)!==id) return false;
      const {data,error}=await admin.rpc("gold_review_claim",{p_owner:id,p_intent:intent,p_permission:grant});
      if (error || data!==true) return false;
      reservedKey=intent.key;
      return true;
    },
    async record(result) {
      if (!reservedKey || result.key!==reservedKey) throw new Error("unclaimed_intent");
      // Preserve attribution after logout. Recording never increases exposure.
      const {data,error}=await admin.rpc("gold_review_record",{p_owner:id,p_result:result});
      if (error || data!==true) throw new Error("unconfirmed_journal_write");
      reservedKey="";
    },
  };
}
