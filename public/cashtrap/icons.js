const paths={
  book:'<path d="M4 5.5c3-1.2 5.5-.7 8 1 2.5-1.7 5-2.2 8-1V19c-3-1.3-5.5-.8-8 1-2.5-1.8-5-2.3-8-1z"/><path d="M12 6.5V20"/>',
  radio:'<circle cx="12" cy="12" r="2"/><path d="M8 8a5.6 5.6 0 0 0 0 8m8-8a5.6 5.6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>',
  chevron:'<path d="m7 10 5 5 5-5"/>', step:'<path d="m5 5 10 7-10 7zM18 5v14"/>',
  scan:'<path d="M8 3H4v4m12-4h4v4M4 16v4h4m8 0h4v-4M3 12h18"/>',
  target:'<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  trend:'<path d="m3 17 6-7 4 3 8-9m-6 0h6v6"/>', layers:'<path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  expand:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  clock:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  minus:'<path d="M5 12h14"/>',plus:'<path d="M5 12h14m-7-7v14"/>',
  focus:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/><circle cx="12" cy="12" r="2"/>',
  checks:'<path d="m3 6 1.5 1.5L8 4m3 2h10M3 12l1.5 1.5L8 10m3 2h10M3 18l1.5 1.5L8 16m3 2h10"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7v.2"/>',
  list:'<path d="M4 18v-3m5 3V9m5 9V5m5 13v-7"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  star:'<path d="m12 3 2.9 5.9 6.5 1-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5-4.7-4.6 6.5-1z"/>',
  sort:'<path d="M4 6h15M4 12h10M4 18h5m7-3 3 4 3-4m-3 4v-9"/>',
  up:'<path d="M5 18 18 5m-9 0h9v9"/>',down:'<path d="m5 6 13 13m-9 0h9v-9"/>',
  wait:'<path d="M8 5v14m8-14v14"/>', close:'<path d="m6 6 12 12M18 6 6 18"/>',
  check:'<path d="m4 12 5 5 11-11"/>', bars:'<path d="M4 13v7m5-11v11m5-15v15m5-18v18"/>',
  area:'<path d="m2 16 5-4 4 2 5-8 6 3M2 20h20"/>', waves:'<path d="M2 9c4-8 6 8 10 0s6 8 10 0M2 16c4-8 6 8 10 0s6 8 10 0"/>',
  activity:'<path d="M2 12h5l3-8 4 16 3-8h5"/>', sliders:'<path d="M4 7h5m4 0h7M4 17h9m4 0h3"/><circle cx="11" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  replay:'<path d="M4 8a8 8 0 1 1-1 7m1-12v5h5"/><path d="m10 9 5 3-5 3z"/>'
};
export function icon(name){return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">'+(paths[name]||'')+'</svg>';}
export function wireIcons(root=document){for(const el of root.querySelectorAll('[data-i]'))el.innerHTML=icon(el.dataset.i);}
