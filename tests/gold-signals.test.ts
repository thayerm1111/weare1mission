import test from "node:test";
import assert from "node:assert/strict";
import type { GoldPlan,GoldSnapshot } from "../src/lib/gold/types";
import {createPaperState,setPaperRunning
  } from "../src/lib/gold/paper";

const M5=300_000,T=Date.UTC(2026,11,7,12);
function plan(changes:Partial<GoldPlan>={}):GoldPlan {
  return {id:"test:buy:1",strategy:"liquidity_sweep",side:"buy",symbol:"XAUUSD",mode:"paper",
    signalAt:T,expiresAt:T+M5,entry:3000,sl:2995,tp1:3005,tp2:3010,tp3:3015,riskPerUnit:5,
    rewardRisk:2,targetBasis:"Test opposite liquidity",referenceLevel:2996,invalidation:"Below swept low",...changes};
}
function snapshot(now=T+1_000,p=plan(),changes:Partial<GoldSnapshot>={}):GoldSnapshot {
  return {mode:"paper",symbol:"XAUUSD",asOf:now,status:"ready",health:{fresh:true,blockers:[],warnings:[]},
    news:{status:"clear",checkedAt:now,source:"test",events:[],blockingEvents:[],reason:"clear"},
    session:{marketOpen:true},candidates:[{strategy:p.strategy,label:"Test",status:"ready",side:p.side,rules:[],reasons:[],plan:p}],
    ...changes} as GoldSnapshot;
}
const running=()=>setPaperRunning(createPaperState(T-M5),true,T);

import { signalTarget, stepSignal, postSignal, signalMessage } from "../src/lib/gold/signals";
import { verifyGoldChat } from "../src/lib/gold/telegram-chat";
const update={now:T+1000,snapshot:snapshot(),bars:[],quote:{price:3000,at:T+1000}};
const target={token:"123:x",chat:"-10012345"};

test("only new forward paper openings qualify once, never stale or unverified plans",()=>{
  const {state,plan:p}=stepSignal(running(),update);
  assert.equal(p?.id,plan().id);
  assert.equal(stepSignal(state,update).plan,null);
  assert.equal(stepSignal(null,update).plan,null);
  assert.throws(()=>stepSignal({},update));
  assert.equal(stepSignal(running(),{...update,quote:null}).plan,null);
  assert.equal(stepSignal(running(),{...update,quote:{...update.quote,price:3002}}).plan,null);
  assert.equal(stepSignal(running(),{...update,snapshot:snapshot(T,plan(),{status:"blocked"})}).plan,null);
  assert.equal(stepSignal(running(),{...update,now:T+300000}).plan,null);
});

test("alert has separate profile, paper basis, full geometry and entry expiry",()=>{
  for(const profile of ["original","aggressive"] as const){
    const text=signalMessage(profile,plan(),3000.25);
    for(const expected of [profile.toUpperCase(),"PAPER","XAUUSD  BUY","3000.25","2995.00","3005.00","3010.00","3015.00","12:05 UTC","No broker order"])assert.ok(text.includes(expected));
  }
});

test("no implicit default destination, no stale permission or cross-bot routing",()=>{
  assert.equal(signalTarget(null,"123:x"),null);
  const config={enabled:true,bot_id:123,channel_id:target.chat};
  assert.deepEqual(signalTarget(config,"123:x"),target);
  assert.equal(signalTarget(config,"456:y"),null);
  assert.equal(signalTarget({...config,enabled:false},"123:x"),null);
  assert.equal(signalTarget({...config,channel_id:"@moved"},"123:x"),null);
});

test("read-only verification binds verified chat ID and requires post permission",async()=>{
  let allowed=false;
  const verify:typeof fetch=async url=>{
    const method=String(url).split("/").at(-1);
    assert.ok(["getMe","getChat","getChatMember"].includes(method!));
    return Response.json({ok:true,result:method==="getMe"?{is_bot:true,id:123}:method==="getChat"?
      {id:-10012345,type:"channel",title:"Gold"}:{status:"administrator",can_post_messages:allowed}});
  };
  await assert.rejects(verifyGoldChat("123:x","bad URL",verify));
  await assert.rejects(verifyGoldChat("123:x","@validname",verify));
  allowed=true;
  assert.deepEqual(await verifyGoldChat("123:x","@validname",verify),{channel_title:"Gold",channel_id:target.chat,bot_id:123});
});

test("Telegram receipts require an acknowledged message, expired quotes never send, ambiguous timeouts never retry",async()=>{
  const {state}=stepSignal(running(),update);
  let calls=0;
  const post:typeof fetch=async (url,init)=>{
    calls++;assert.ok(String(url).endsWith("/sendMessage"));
    assert.equal(JSON.parse(String(init?.body)).chat_id,target.chat);
    return Response.json({ok:true,result:{message_id:21}});
  };
  const deliver=(send:typeof fetch,now=update.now)=>postSignal(target,"original",plan(),state,update.quote,send,now);
  assert.equal((await deliver(post,T+300000)).delivery,"expired");
  assert.equal((await deliver(post,T+20000)).delivery,"expired");
  assert.equal(calls,0);
  assert.deepEqual(await deliver(post),{delivery:"sent",telegram_message_id:21});
  assert.equal((await deliver(async()=>Response.json({ok:false},{status:403}))).delivery,"failed");
  assert.equal((await deliver(async()=>{calls++;throw new Error("timeout")})).delivery,"unknown");
  assert.equal(calls,2);
});
