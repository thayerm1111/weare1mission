import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {liveTrap} from '../public/cashtrap/live-trap.js';
const source=readFileSync(new URL('../src/lib/cashtrap/strategy/engine.js',import.meta.url),'utf8');
const {analyze}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const slot=1796873700;
const zone=[106.210,106.228];
const candidate={direction:'DOWN',level:106.219,zone,score:4,confirmations:[],setup:'momentum'};
const record={pair:'AUD/JPY',status:'fresh',barTime:slot-300,expiresAt:slot+300,
  result:{direction:'WAIT',traps:[candidate],watch:[],series:{}}};
const tick=(price,extra={})=>({pair:'AUD/JPY',status:'live',timestamp:slot+10,
  bar:{time:slot,open:106.2,high:106.24,low:106.17,close:price},...extra});
test('signals on the first live zone touch, before the five-minute close',()=>{
  for(const price of [zone[0],106.219,zone[1]]){
    const result=liveTrap(record,tick(price),slot+10);
    assert.equal(result.direction,'DOWN');assert.equal(result.live,true);
    assert.equal(result.signalTime,slot);assert.equal(result.score,4);
  }
});
test('the screenshot price is WAIT even though the current wick touched the trap',()=>{
  const result=liveTrap(record,tick(106.182),slot+10);
  assert.equal(result.direction,'WAIT');assert.equal(result.timing,'away');
  const confirmed={...record,result:{...record.result,...candidate,entry:candidate.level,traps:[]}};
  assert.equal(liveTrap(confirmed,tick(106.182),slot+10).direction,'WAIT');
  assert.equal(liveTrap(confirmed,tick(106.219),slot+10).direction,'DOWN');
});
test('stale, wrong-pair, old-slot, future, expired and missing quotes cannot trigger',()=>{
  for(const input of [null,tick(106.219,{pair:'USD/JPY'}),tick(106.219,{status:'stale'}),
    tick(106.219,{timestamp:slot+4}),tick(106.219,{timestamp:slot+13}),
    tick(106.219,{bar:{time:slot-300,close:106.219}})])
    assert.equal(liveTrap(record,input,slot+10).direction,'WAIT');
  assert.equal(liveTrap(record,tick(106.219),slot+300).direction,'WAIT');
  assert.equal(liveTrap({...record,status:'stale'},tick(106.219),slot+10).direction,'WAIT');
});
test('an unqualified zone touch and opposing overlapping setups do not trigger',()=>{
  assert.equal(liveTrap({...record,result:{...record.result,traps:[{...candidate,score:3}]}},tick(106.219),slot+10).direction,'WAIT');
  assert.equal(liveTrap({...record,result:{...record.result,traps:[candidate,{...candidate,direction:'UP'}]}},tick(106.219),slot+10).direction,'WAIT');
});
test('server arms a countertrend band trap before a reversal candle exists',()=>{
  // Accelerating rising closes leave all three oscillators at their upper extreme.
  const bars=Array.from({length:288},(_,i)=>{
    const close=100+i*.005+i*i*.00005;
    return {time:slot-(288-i)*300,open:close-.005,high:close+.002,low:close-.008,close};
  });
  const result=analyze(bars);
  assert.equal(result.direction,'WAIT');
  const armed=result.traps.find(c=>c.direction==='DOWN');
  assert.ok(armed,'sell trap is armed while price is still rising');
  assert.ok(armed.score>=4);
  const row={...record,result};
  assert.equal(liveTrap(row,tick(armed.level),slot+10).direction,'DOWN');
});
