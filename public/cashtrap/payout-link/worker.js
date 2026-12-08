importScripts('records.js');
const broker = 'https://marketdirectfx.com';
const scannerOrigins = new Set(['https://weare1mission.com','https://www.weare1mission.com']);
const scannerFrames = new Map();
function scannerSender(sender) {
  try {
    const page=new URL(sender.url);
    return sender.id===chrome.runtime.id && Number.isInteger(sender.tab?.id) && Number.isInteger(sender.frameId) && scannerOrigins.has(page.origin) && page.pathname.startsWith('/cashtrap/');
  } catch { return false; }
}
let broadcastTimer, pendingRead;
const brokerTabs = new Set();

function isSender(sender,origin) {
  try {return sender.id===chrome.runtime.id && sender.frameId===0 && Number.isInteger(sender.tab?.id) && new URL(sender.url).origin===origin;}
  catch {return false;}
}
async function readBrokerTab(id) {
  let timeout;
  try {
    const snapshot = await Promise.race([
      chrome.tabs.sendMessage(id,{op:'cashtrap-read-picker'},{frameId:0}),
      new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('timeout')),2200);})
    ]);
    return cashtrapRecords.clean(snapshot);
  } catch {
    return cashtrapRecords.unavailable('Reload the Market Direct tab and open its five-minute currency menu.');
  } finally { clearTimeout(timeout); }
}
async function read() {
  const tabs=await chrome.tabs.query({url:broker+'/*'});
  if (!tabs.length) return cashtrapRecords.unavailable('Open Market Direct in another tab in this browser profile.');
  // Prefer the most recently used complete picker if several broker tabs exist.
  tabs.sort((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0));
  const snapshots=await Promise.all(tabs.map(t=>{brokerTabs.add(t.id);return readBrokerTab(t.id);}));
  return snapshots.find(s=>s.status==='ready') || snapshots[0];
}
function broadcast() {
  clearTimeout(broadcastTimer);
  broadcastTimer=setTimeout(async ()=>{
    try {
      await Promise.allSettled([...scannerFrames.values()].map(({tab,frame})=>chrome.tabs.sendMessage(tab,{op:'cashtrap-refresh'},{frameId:frame}).catch(()=>scannerFrames.delete(tab+':'+frame))));
    } catch { /* Scanner may have closed since the picker changed. */ }
  },80);
}
chrome.tabs.onRemoved.addListener(id=>{for (const [key,frame] of scannerFrames) if (frame.tab===id) scannerFrames.delete(key); if(brokerTabs.delete(id)) broadcast();});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(brokerTabs.has(id) && change.status==='loading') broadcast();
});
chrome.runtime.onMessage.addListener((request,sender,reply)=>{
  if(request?.op==='cashtrap-picker-change' && isSender(sender,broker)) {
    brokerTabs.add(sender.tab.id);broadcast();return;
  }
  if(request?.op==='cashtrap-get-payouts' && scannerSender(sender)) {
    scannerFrames.set(sender.tab.id+':'+sender.frameId,{tab:sender.tab.id,frame:sender.frameId});
    if(!pendingRead) pendingRead=read().catch(()=>cashtrapRecords.unavailable('Broker asset menu unavailable.')).finally(()=>{pendingRead=null;});
    pendingRead.then(reply);
    return true;
  }
});
