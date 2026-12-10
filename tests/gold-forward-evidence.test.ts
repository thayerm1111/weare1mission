import test from "node:test";
import assert from "node:assert/strict";
import { forwardEvidence } from "../src/lib/gold/forwardEvidence";
import { createPaperState, setPaperRunning, type GoldPaperTrade } from "../src/lib/gold/paper";

const now = Date.UTC(2026,11,10);
function journal(...values:number[]) {
  const state = setPaperRunning(createPaperState(now),true,now);
  for (const [i,pnl] of values.entries()) {
    const openedAt = now + i*86400000;
    const t: GoldPaperTrade = {
      openedAt, closedAt: openedAt+1000, planId:"test-"+i, id:"paper:test-"+i,
      strategy:"liquidity_sweep", side:"buy", entry:3000, referenceEntry:2999.75,
      sl:2990, tp1:3010, tp2:3020, tp3:3030, quantityLots:.05, units:5,
      entryCostUsd:1.25, riskUsd:50, pnl, netR:pnl/50, costUsd:3,
      exit:3000+pnl/5, outcome:pnl>0?"target":"stop", ambiguousEntryBar:i===1,
    };
    state.consumedPlanIds.push(t.planId);
    state.trades.push(t);
    state.updatedAt = t.closedAt;
    state.equity += pnl;
  }
  return state;
}

test("forward evidence uses separate closed equity peaks, net gains and recorded costs",()=>{
  const s = journal(100,-50,-50,100);
  const before = JSON.stringify(s);
  const e = forwardEvidence(s)!;
  assert.equal(e.count,4);
  assert.equal(e.days,4);
  assert.equal(e.ambiguous,1);
  assert.equal(e.wins,2);
  assert.equal(e.netUsd,100);
  assert.equal(e.profitFactor,2);
  assert.equal(e.meanR,.5);
  assert.equal(e.doubleCostNetUsd,88);
  assert.equal(e.maxDrawdownPct,100/10100*100);
  assert.equal(JSON.stringify(s),before);
});

test("empty, open and no-loss samples do not generate phantom returns or infinite factors",()=>{
  const s = journal(100);
  const win = forwardEvidence(s)!;
  assert.equal(win.profitFactor,null);
  assert.equal(win.maxDrawdownPct,0);
  assert.equal(forwardEvidence(journal(-50))?.profitFactor,0);
  const empty = journal();
  empty.position = s.trades[0];
  empty.consumedPlanIds.push(empty.position.planId);
  const e = forwardEvidence(empty)!;
  assert.equal(e.open,"buy");
  assert.equal(e.count,0);
  assert.equal(e.netUsd,null);
  assert.equal(e.meanR,null);
  assert.equal(e.maxDrawdownPct,null);
  assert.equal(e.doubleCostNetUsd,null);
});

test("forward evidence withholds partial, out-of-order, duplicate and unreconciled results",()=>{
  const s = journal(100,-50,100);
  assert.equal(forwardEvidence(null),null);
  assert.equal(forwardEvidence({...s,trades:s.trades.slice(1)}),null);
  assert.equal(forwardEvidence({...s,trades:[...s.trades].reverse()}),null);
  assert.equal(forwardEvidence({...s,trades:[s.trades[0],s.trades[1],s.trades[0]]}),null);
  assert.equal(forwardEvidence({...s,equity:9999}),null);
  assert.equal(forwardEvidence({...s,mode:"live"}),null);
  s.trades[1].outcome="end_of_data";
  assert.equal(forwardEvidence(s),null);
});
