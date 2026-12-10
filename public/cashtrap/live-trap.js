// The server arms the setup. Only a fresh current quote can activate it.
export function liveTrap(record, tick, now) {
  const result = record?.result;
  if (!result) return null;
  const watches = [...(result.watch || [])];
  const candidates = [...(result.traps || [])];
  if (result.direction !== 'WAIT' && result.zone && Number.isFinite(result.entry)) {
    candidates.push({direction:result.direction,zone:result.zone,level:result.entry,
      score:result.score,confirmations:result.confirmations,setup:result.setup});
  }
  for (const c of candidates) {
    if (!watches.some(w => w.direction===c.direction && w.level===c.level)) {
      watches.push({...c,source:'Prepared trap',distance:0,distanceAtr:0,inside:false,touched:false,
        votes:c.score,missing:['Waiting for a live touch of the zone'],references:{band:c.level,rangeEdge:null}});
    }
  }
  const waiting = {...result,direction:'WAIT',live:false,watch:watches,timing:'watch'};
  const slot = record.barTime + 300;
  if (record.status!=='fresh' || now>=record.expiresAt || !tick || tick.status!=='live' ||
      tick.pair!==record.pair || tick.bar?.time!==slot || now<slot || now>=slot+300 ||
      !Number.isFinite(tick.timestamp) || now-tick.timestamp>5 || tick.timestamp>now+2 ||
      !Number.isFinite(tick.bar.close)) return {...waiting,timing:'quote'};
  const price=tick.bar.close;
  const hits=candidates.filter(c => Array.isArray(c.zone) && c.zone.length===2 &&
    c.zone.every(Number.isFinite) && c.zone[0]<=c.zone[1] && c.score>=4 &&
    price>=c.zone[0] && price<=c.zone[1]);
  const sides=new Set(hits.map(c=>c.direction));
  if (sides.size!==1) {
    const passed=result.direction!=='WAIT' || candidates.some(c => tick.bar.high>=c.zone[0] && tick.bar.low<=c.zone[1]);
    return {...waiting,timing:candidates.length && passed ? 'away' : 'watch'};
  }
  const hit=hits.sort((a,b)=>b.score-a.score)[0];
  return {...result,direction:hit.direction,lean:hit.direction,score:hit.score,
    entry:hit.level,zone:hit.zone,setup:hit.setup,confirmations:hit.confirmations,
    watch:[],live:true,timing:'touch',signalTime:slot};
}
