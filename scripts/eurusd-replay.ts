import { readFileSync } from "node:fs";
import { fresh, step, valid, type Bar } from "../src/lib/eurusd/engine";
const bars: Bar[] = JSON.parse(readFileSync(process.argv[2],"utf8"));
if (!bars.length || bars.some((b,i)=>!valid(b) || i>0 && b[0]<=bars[i-1][0])) throw Error("Expect ordered EURUSD M5 UTC [epochSeconds,open,high,low,close] rows");
for (const cost of [1.2,2,3]) for (const part of ["development","december","all"]) {
  const s = fresh();
  for(let i=0;i<bars.length;i++){
    const t = bars[i][0];
    if(part!=="all" && (t>=Date.UTC(2026,11,1)/1000)!==(part==="december")) continue;
    step(s,bars.slice(Math.max(0,i-96),i+1),t+400,cost);
  }
  const pnls=s.trades.map(x=>x.pips);
  console.log(JSON.stringify({part,cost,n:s.count,wins:s.wins,open:!!s.position,net:s.net,totalR:s.totalR,ddR:s.drawdown,
    pf:pnls.filter(p=>p>0).reduce((a,b)=>a+b,0)/-pnls.filter(p=>p<0).reduce((a,b)=>a+b,0),
    days:new Set(s.trades.map(x=>Math.floor(x.at/86400))).size,losses:s.trades.filter(x=>x.pips<0).length,
    long:s.trades.filter(x=>x.side===1).reduce((a,x)=>a+x.r,0),short:s.trades.filter(x=>x.side===-1).reduce((a,x)=>a+x.r,0)}));
}
