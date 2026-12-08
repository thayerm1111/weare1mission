(() => {
  const origin=location.origin;
  let inflight=false, queued=false, lastRequest=0, timer=0;
  async function refresh() {
    if(document.visibilityState==='hidden') return;
    if(inflight) {queued=true;return;}
    if(Date.now()-lastRequest<350) {
      clearTimeout(timer);timer=setTimeout(refresh,360);return;
    }
    inflight=true;lastRequest=Date.now();
    let snapshot;
    try {snapshot=cashtrapRecords.clean(await chrome.runtime.sendMessage({op:'cashtrap-get-payouts'}));}
    catch {snapshot=cashtrapRecords.unavailable('Reload Cashtrap to reconnect the payout link.');}
    window.postMessage({type:'cashtrap:market-direct',version:1,...snapshot},origin);
    inflight=false;
    if(queued) {queued=false;refresh();}
  }
  window.addEventListener('message',e=>{
    if(e.source===window && e.origin===origin && e.data?.type==='cashtrap:market-direct:request' && e.data.version===1) refresh();
  });
  chrome.runtime.onMessage.addListener((req,sender)=>{
    if(sender.id===chrome.runtime.id && req?.op==='cashtrap-refresh') refresh();
  });
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('pageshow',refresh);
  setInterval(refresh,8000);
  refresh();
})();
