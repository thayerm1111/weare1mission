const titles={UP:'Buy / UP',DOWN:'Sell / DOWN'};
const precision=(pair,n)=>pair.endsWith('/JPY')?3:n>=100?3:n>10?4:n<.01?7:5;
export const formatPrice=(n,pair)=>Number.isFinite(n)?n.toFixed(precision(pair,n)):'—';
const pipSize=pair=>pair.endsWith('/JPY')?.01:.0001;
export const formatMove=(move,pair)=>{const pips=move/pipSize(pair);return (pips>=0?'+':'')+pips.toFixed(1)+' pips';};
function zoneDistance(w,price){return Math.max(0,w.zone[0]-price,price-w.zone[1]);}
function positionText(w,price,pair,live){
  if(!Number.isFinite(price))return '';
  const dist=zoneDistance(w,price);
  if(!dist)return live?'Price is in the zone':'Closed in the zone';
  return (dist/pipSize(pair)).toFixed(1)+' pips '+(price<w.zone[0]?'below':'above')+' the zone';
}
export function rowWatches(watches,pair){
  if(!watches?.length)return '';
  return '<span class="rowwatch">Watch '+watches.map(w=>'<span class="'+w.direction.toLowerCase()+'">'+w.direction+' <b>'+formatPrice(w.level,pair)+'</b></span>').join('')+'</span>';
}
export function watchNarrative(watches,pair){
  return watches.map(w=>'Watch '+w.direction+' at '+formatPrice(w.level,pair)).join(', ');
}
export function paintWatchPlans(watches,pair,price,live){
  const box=document.getElementById('watchPlans');
  box.hidden=!watches.length;
  if(!watches.length){document.getElementById('watchCards').replaceChildren();return;}
  const cards=watches.map(w=>{
    const panel=document.createElement('div');
    panel.className='watchcard '+w.direction.toLowerCase();
    const add=(cls,txt,tag='span')=>{const el=document.createElement(tag);el.className=cls;el.textContent=txt;panel.append(el);return el;};
    add('watchlabel',titles[w.direction]+' watch');
    add('watchprice',w.zone.map(v=>formatPrice(v,pair)).join(' – '));
    add('watchdetail',w.source+' · '+positionText(w,price,pair,live)).dataset.watchDirection=w.direction;
    const blockers=w.missing.map(s=>s.replace(/^Need a closed-candle reaction at the /,'5m close must react at the ').replace(/^Range flow must confirm the (lower|upper) edge$/,(_,edge)=>'Confirm the '+edge+' range edge').replace(/^Need (\d+) more (UP|DOWN) confirmations? \((\d)\/6\)$/,(_,n,side,v)=>v+'/6 '+side+' votes, '+n+' more needed'));
    add('watchmissing',blockers.join(' · '));
    return panel;
  });
  document.getElementById('watchCards').replaceChildren(...cards);
}
export function moveWatchPrices(watches,pair,price,live){
  for(const w of watches){
    const el=document.querySelector('[data-watch-direction="'+w.direction+'"]');
    const value=w.source+' · '+positionText(w,price,pair,live);
    if(el&&el.textContent!==value)el.textContent=value;
  }
}
