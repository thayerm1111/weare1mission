import test from "node:test";
import assert from "node:assert/strict";
import { COST, fresh, step, valid, type Bar } from "../src/lib/eurusd/engine";
const start = Date.UTC(2026,11,14,1)/1000;
const b:Bar[] = Array.from({length:97},(_,i)=>{
  const c=1.1+i*0.00002;
  return [start+i*300,c+(i===95?1:-1)*0.00003,c+0.00015,c-0.00015,c];
});
const t=b[96][0], mid=b[96][4];
const flat=(n:number):Bar=>[t+300*n,mid,mid+0.0001,mid-0.0001,mid];
test("closed bar only, delayed fill, one position, ambiguous candle stops before profit",()=>{
  const s=fresh();
  step(s,b,t+299);assert.equal(s.last,0);
  step(s,b,t+400);assert.equal(s.pending?.at,t+600);
  step(s,[flat(1)],t+700);assert.equal(s.starts,0);
  step(s,[flat(2)],t+1000);assert.equal(s.starts,1);
  assert.ok(s.position);
  const both:Bar=[t+900,mid,mid+0.01,mid-0.01,mid];
  step(s,[both],t+1300);step(s,[both],t+1300);
  assert.equal(s.count,1);assert.equal(s.trades[0].reason,"Stop");
  assert.equal(s.losses,1);assert.ok(Math.abs(s.net-(-9-COST))<1e-6);
  assert.equal(s.drawdown,1);
});
test("feed validation and limits block new trades without replaying stale signals",()=>{
  for(const mutate of [{enabled:false},{starts:4},{losses:2},{cooldown:t+300}]){
    const s={...fresh(),day:Math.floor(t/86400),...mutate};
    step(s,b,t+400);assert.equal(s.pending,null);
  }
  assert.equal(valid([t,1.1,1.09,1.08,1.08]),false);
  const s=fresh();step(s,b,t+600);assert.equal(s.pending,null);
  const g=fresh();step(g,b.slice(1),t+400);assert.equal(g.pending,null);
});
test("a price gap skips the fill and missing data freezes an existing paper position",()=>{
  const s=fresh();step(s,b,t+400);step(s,[flat(1)],t+700);
  const g=structuredClone(s);
  step(s,[[t+600,mid+0.01,mid+0.02,mid,mid]],t+1000);
  assert.equal(s.starts,0);assert.equal(s.pending,null);
  step(g,[flat(2)],t+1000);step(g,[flat(4)],t+1600);
  assert.equal(g.frozen,true);assert.equal(g.enabled,false);assert.equal(g.count,0);
});
test("pausing entries does not abandon an open simulation",()=>{
  const s=fresh();step(s,b,t+400);step(s,[flat(1)],t+700);step(s,[flat(2)],t+1000);
  s.enabled=false;
  step(s,[[t+900,mid,mid+0.01,mid,mid]],t+1300);
  assert.equal(s.wins,1);assert.equal(s.position,null);
  assert.ok(Math.abs(s.net-(18-COST))<1e-6);
});
