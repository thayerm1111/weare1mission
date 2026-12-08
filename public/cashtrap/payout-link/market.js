(() => {
  const menuSelector = '.asset-menu';
  const expirySelector = 'app-order-option app-form-field.time-select app-select app-html-input.order-input .inp';
  const menuHint = 'Keep Options → Currencies open in Market Direct with an empty search.';
  let settleUntil = 0, notification = 0;
  let observedMenu = null, observedExpiry = null;

  function notify() {
    clearTimeout(notification);
    notification = setTimeout(() => {
      chrome.runtime.sendMessage({op:'cashtrap-picker-change'}).catch(() => {});
    },320);
  }
  function changed() { settleUntil = Date.now()+240;notify(); }
  function shown(node) {
    return !!node && !node.closest('[hidden],[aria-hidden="true"]') && node.getClientRects().length>0 &&
      (!node.checkVisibility || node.checkVisibility({visibilityProperty:true,opacityProperty:true}));
  }
  function findMenu() {
    const visible=[...document.querySelectorAll(menuSelector)].filter(shown);
    return visible.length===1 ? visible[0] : null;
  }
  function findExpiry() {
    const visible=[...document.querySelectorAll(expirySelector)].filter(shown);
    return visible.length===1 ? visible[0] : null;
  }
  function observeControls() {
    const nextMenu=findMenu(), nextExpiry=findExpiry();
    if (nextMenu===observedMenu && nextExpiry===observedExpiry) return;
    observedMenu?.removeEventListener('input',changed,true);
    inside.disconnect();observedMenu=nextMenu;observedExpiry=nextExpiry;
    if (observedMenu) {
      inside.observe(observedMenu,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','hidden','style','aria-hidden','aria-busy','aria-selected']});
      observedMenu.addEventListener('input',changed,true);
    }
    if (observedExpiry) inside.observe(observedExpiry,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','hidden','style','aria-hidden']});
    changed();
  }
  const inside = new MutationObserver(changed);
  // This observer only detects picker/expiry mounting and removal. Data reads are scoped below.
  const outside = new MutationObserver(records => {
    for (const record of records) {
      for (const node of [...record.addedNodes,...record.removedNodes]) {
        if (node.nodeType!==1) continue;
        const relevant=menuSelector+', '+expirySelector;
        if (node===observedMenu || node===observedExpiry || node.matches(relevant) || node.querySelector(relevant)) {
          observeControls();return;
        }
      }
    }
  });
  outside.observe(document.documentElement,{childList:true,subtree:true});
  observeControls();
  function read() {
    observeControls();
    const menu = observedMenu;
    if (!menu) return cashtrapRecords.unavailable(menuHint);
    if (!observedExpiry || observedExpiry.innerText.trim()!=='5min') return cashtrapRecords.unavailable('Select a five-minute expiry in Market Direct.');
    const options=[...menu.querySelectorAll('button.solid')].filter(shown);
    const tabs=[...menu.querySelectorAll('.tab-button.active')].filter(shown);
    const search=menu.querySelector('input[placeholder="Search"]');
    if (!options.some(x=>x.innerText.trim()==='Options') || tabs.length!==1 || tabs[0].innerText.trim()!=='Currencies' ||
        !shown(search) || search.value!=='') return cashtrapRecords.unavailable(menuHint);
    const table=menu.querySelector('.assets-main .app-data');
    if (!shown(table) || Date.now()<settleUntil || table.closest('[aria-busy="true"]') || table.querySelector('[aria-busy="true"]')) {
      return cashtrapRecords.unavailable('Waiting for the complete currency list.');
    }
    const rows=[...table.querySelectorAll('app-asset-item')];
    // Off-screen scroll rows are included. Hidden/filter-only duplicates cannot verify a complete list.
    if (rows.some(row=>!shown(row))) return cashtrapRecords.unavailable('Waiting for the full currency list to render.');
    return cashtrapRecords.parseRows(rows.map(row=>({text:row.innerText,suspended:row.classList.contains('suspended')})));
  }
  chrome.runtime.onMessage.addListener((request,sender,reply)=>{
    if (sender.id===chrome.runtime.id && request?.op==='cashtrap-read-picker') {
      try { reply(read()); }
      catch { reply(cashtrapRecords.unavailable('Could not read the broker currency menu.')); }
    }
  });
  window.addEventListener('pageshow',notify);
  window.addEventListener('pagehide',()=>{
    chrome.runtime.sendMessage({op:'cashtrap-picker-change'}).catch(()=>{});
  });
})();
