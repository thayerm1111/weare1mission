import {trapIcon} from './trap.js';

const C = {
  grid: 'rgba(159,178,204,.095)', axis: 'rgba(159,178,204,.16)',
  tick: '#8291a5', text: '#c7d0dd', up: '#54e3b0', down: '#ff7e87',
  band: '#af9bff', mid: '#8f85ce', ema: '#e5bb71',
  rsi: '#b19af5', k: '#75b9e8', d: '#eab878', dmi: '#6dd4c2', dmiBuy: '#6de3a5', dmiSell: '#ff8595',
};
const MONO = 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace';
const SANS = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
const numeric = x => typeof x === 'number' && Number.isFinite(x);
const safeRange = (low, high) => Math.max(high - low, Math.abs(high) * .00001, .000001);

function clock(time) {
  return new Date(time * 1000).toISOString().slice(11, 16);
}

function dateClock(time) {
  const date = new Date(time * 1000);
  return date.toLocaleDateString('en-GB', {day:'2-digit', month:'short', timeZone:'UTC'}) + ' ' + clock(time);
}

function precision(pair, price) {
  if (pair.endsWith('JPY')) return 3;
  if (price >= 5000) return 2;
  if (price >= 10) return 4;
  if (price > 0 && price < .1) return Math.min(8, 5 + Math.floor(-Math.log10(price)));
  return 5;
}

function stepFor(span, count) {
  const raw = span / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  return base * ([1, 2, 2.5, 5, 10].find(x => x >= raw / base) || 10);
}

export function createChart(element, {onHover, onViewport} = {}) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block;touch-action:none;cursor:crosshair;outline-offset:-3px;';
  canvas.tabIndex = 0;
  canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label','Five-minute forex candlesticks and synchronized indicators. Drag or use the arrow keys to pan, use plus or minus to zoom, and press End to return to the latest candles.');
  const trap=document.createElement('span');
  trap.setAttribute('role','img');
  trap.style.cssText='display:none;position:absolute;pointer-events:none;box-sizing:border-box;width:27px;height:23px;align-items:center;justify-content:center;border:1px solid;border-radius:5px;transform:translate(-50%,-50%);';
  const trapGlyph=document.createElement('span'), trapText=document.createElement('span');
  trapGlyph.style.cssText='display:block;width:24px;height:21px;';
  trapText.style.cssText='position:absolute;top:50%;transform:translateY(-50%);white-space:nowrap;background:#101622e8;padding:2px 4px;border-radius:3px;font:600 9px '+MONO+';';
  trap.append(trapGlyph,trapText);
  element.append(canvas,trap);
  const ctx = canvas.getContext('2d');
  let bars = [], closedBars = [], series = {}, analysis = {}, pair = '';
  let live = null, liveTimer = 0, liveExpiryTimer = 0;
  let width = 0, height = 0, ratio = 1, frame = 0;
  let start = 0, count = 60, follow = true, framed = false;
  let priceZoom = 1, priceCenter = .5, axisDrag = null;
  let hover = null, lastHover = -1, lastHoverBar = null, drag = null, pinch = null, viewportKey = '';
  const pointers = new Map();
  const overlays = {bb:true, ema:true, zone:true};
  const lastIndex = () => bars.length - 1;
  const usualTail = () => width < 500 ? 2.5 : 4.5;
  const minCount = () => Math.min(3,Math.max(1,bars.length));
  const maxCount = () => Math.max(1,Math.min(300,bars.length));
  const defaultCount = () => clamp(Math.min(90,Math.round((width || 750)/11))-usualTail(),minCount(),maxCount());
  const maxStart = () => Math.max(0,bars.length-count);
  // Preserve the full-size terminal's right gutter, tapering to a quarter slot at close zoom.
  const slots = () => count+Math.min(300-count,.25+(usualTail()-.25)*clamp((count-7)/14,0,1));
  const mainHeight = () => Math.round((height-25)*(height<410 ? .52 : .565));
  const axisWidth = () => width < 440 ? 56 : 69;
  const plotWidth = () => Math.max(1,width-axisWidth());
  const spacing = () => plotWidth() / slots();
  const xAt = i => (i - start + .5) * spacing();
  const followedStart = () => { start = maxStart(); follow = true; };

  function requestDraw() {
    if (!frame) frame = requestAnimationFrame(() => {frame = 0; draw();});
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    const nextW = Math.round(r.width), nextH = Math.round(r.height);
    const nextRatio = clamp(window.devicePixelRatio || 1, 1, 3);
    if (width === nextW && height === nextH && ratio === nextRatio) return;
    const oldW = width;
    width = nextW; height = nextH; ratio = nextRatio;
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    if (!oldW && bars.length && !framed) count=defaultCount();
    if (follow) followedStart();
    requestDraw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(element);

  function line(x1, y1, x2, y2, color, w=1, dash=[]) {
    ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash);
    ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.setLineDash([]);
  }

  function label(str, x, y, color=C.tick, opts={}) {
    ctx.fillStyle=color;ctx.textAlign=opts.align || 'left';
    ctx.font=(opts.bold ? '600 ' : '')+(opts.size || 11)+'px '+(opts.font || MONO);
    ctx.textBaseline='middle';ctx.fillText(str,x,y);
  }

  function clip(x, y, w, h, drawPart) {
    ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();drawPart();ctx.restore();
  }

  function path(values, first, last, yAt, color, weight=1.3, dash=[]) {
    if (!values?.length) return;
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.setLineDash(dash);
    let pen = false;
    for (let i=first;i<=last;i++) {
      if (!numeric(values[i])) {pen=false;continue;}
      if (pen) ctx.lineTo(xAt(i), yAt(values[i]));
      else {ctx.moveTo(xAt(i),yAt(values[i]));pen=true;}
    }
    ctx.stroke();ctx.setLineDash([]);
  }

  function bandFill(first, last, yAt) {
    const {upper = [], lower = []} = series;
    let begin = null;
    for (let i=first;i<=last+1;i++) {
      if (i<=last && numeric(upper[i]) && numeric(lower[i])) {
        if (begin === null) begin = i;
      } else if (begin !== null) {
        ctx.beginPath();
        for (let j=begin;j<i;j++) {
          if (j===begin) ctx.moveTo(xAt(j),yAt(upper[j]));
          else ctx.lineTo(xAt(j),yAt(upper[j]));
        }
        for (let j=i-1;j>=begin;j--) ctx.lineTo(xAt(j),yAt(lower[j]));
        ctx.closePath();ctx.fillStyle='rgba(151,135,232,.068)';ctx.fill();
        begin=null;
      }
    }
  }

  function placeStart(proposed) {
    start=clamp(proposed,0,maxStart());
    follow=maxStart()-start<=Math.min(.1,1/spacing());
    if (follow) start=maxStart();
  }

  function zoomAt(factor, x, keepLatest=false) {
    if (!bars.length || !numeric(factor) || factor<=0) return;
    const frac=clamp(x/plotWidth(),0,1), anchor=start+slots()*frac;
    count=clamp(count/factor,minCount(),maxCount());
    if (keepLatest && follow) followedStart();
    else placeStart(anchor-slots()*frac);
    requestDraw();
  }

  function zoom(factor) { zoomAt(factor,plotWidth()/2,true); }

  function pan(amount) {
    if (!numeric(amount)) return;
    placeStart(start+amount);requestDraw();
  }

  function reset() {
    count=defaultCount();priceZoom=1;priceCenter=.5;axisDrag=null;
    followedStart();requestDraw();
  }

  function priceDomain(first, last, closeUp) {
    let low=Infinity, high=-Infinity;
    for (let i=first;i<=last;i++) {
      const b=bars[i];low=Math.min(low,b.low);high=Math.max(high,b.high);
      if (closeUp) continue;
      if (overlays.bb && numeric(series.lower?.[i])) low=Math.min(low,series.lower[i]);
      if (overlays.bb && numeric(series.upper?.[i])) high=Math.max(high,series.upper[i]);
      if (overlays.ema && numeric(series.ema?.[i])) {
        low=Math.min(low,series.ema[i]);high=Math.max(high,series.ema[i]);
      }
    }
    if (!closeUp && overlays.zone && last===lastIndex() && Array.isArray(analysis.zone) && analysis.zone.every(numeric)) {
      low=Math.min(low,...analysis.zone);high=Math.max(high,...analysis.zone);
    }
    const range=closeUp && high>low ? high-low : safeRange(low,high);
    const pad=range*.12, span=high-low+2*pad;
    const center=low-pad+span*priceCenter;
    const half=Math.max(span/(2*priceZoom),Math.max(1,Math.abs(center))*Number.EPSILON*64);
    return [center-half,center+half];
  }

  function drawWatchZones(items, yPrice, pw, mainH, digits) {
    const edge=xAt(closedBars.length-1)+spacing()/2;
    if (edge<0 || edge>=pw) return;
    // These are conditional levels observed on the latest close. Draw only forward from that bar.
    const markers=[];
    for (const item of items) {
      if (!item || !['UP','DOWN'].includes(item.direction) || !numeric(item.level) || item.level<=0 ||
          !Array.isArray(item.zone) || item.zone.length!==2 || !item.zone.every(numeric) ||
          item.zone[0]>item.level || item.zone[1]<item.level ||
          markers.some(m=>m.direction===item.direction)) continue;
      const rgb=item.direction==='UP'?'95,214,184':'239,137,158';
      const levelY=yPrice(item.level), top=clamp(yPrice(item.zone[1]),0,mainH), bottom=clamp(yPrice(item.zone[0]),0,mainH);
      if (top<bottom) {
        ctx.fillStyle='rgba('+rgb+',.11)';
        ctx.fillRect(edge,top,pw-edge,bottom-top);
      }
      const offscreen=levelY<0?'above':levelY>mainH?'below':'';
      if (!offscreen) line(edge,levelY,pw,levelY,'rgba('+rgb+',.85)',1.25,[5,4]);
      markers.push({direction:item.direction, price:item.level, y:clamp(levelY,9,mainH-9), rgb, offscreen});
    }
    if (pw<133 || mainH<45) return;
    markers.sort((a,b)=>a.y-b.y);
    for (const [i,m] of markers.entries()) {
      const previous=i?markers[i-1].labelY:0;
      m.labelY=clamp(Math.max(m.y,previous+(i?20:0)),10,mainH-10-20*(markers.length-i-1));
    }
    for (const m of markers) {
      const text='WATCH '+m.direction+'  '+m.price.toFixed(digits)+(m.offscreen?' · '+m.offscreen+' view':'');
      const size=width<500?10:11;
      ctx.font='600 '+size+'px '+MONO;
      const w=ctx.measureText(text).width+12;
      if (w>pw-10) continue;
      const x=clamp(edge-w-11,3,pw-w-3), y=m.labelY;
      ctx.fillStyle='rgba(15,21,32,.94)';ctx.fillRect(x,y-8,w,16);
      ctx.fillStyle='rgba('+m.rgb+',.77)';ctx.fillRect(x,y-6,2,12);
      label(text,x+6,y,'rgb('+m.rgb+')',{size,bold:true});
      if (edge>=x+w) line(x+w,y,edge,m.y,'rgba('+m.rgb+',.55)',1,[2,3]);
      if (m.offscreen) {
        const tip=m.offscreen==='above'?2:mainH-2;
        const foot=tip+(m.offscreen==='above'?4:-4);
        line(edge-3,foot,edge,tip,'rgba('+m.rgb+',.9)');
        line(edge,tip,edge+3,foot,'rgba('+m.rgb+',.9)');
      }
    }
  }

  function drawDmiMarks(first, last, index, yAt, pw, graphTop, graphH) {
    const marks=series.dmiMarks;
    if (!Array.isArray(marks)) return null;
    const end=Math.min(last,closedBars.length-1,marks.length-1);
    const inspect=hover && hover.y>=graphTop && hover.y<=graphTop+graphH && index>=first && index<=end;
    const focus=inspect?marks[index]:null;
    const focusX=focus?xAt(index):null;
    const size=graphH>=28?12:10, pad=size/2+1, gap=size+2;
    const lastLabel={UP:Infinity,DOWN:Infinity};
    // A dot retains every turn at its sampled DMI value. At dense zoom, prioritize
    // the inspected event and the latest readable letter in each high/low lane.
    for (let i=end;i>=first;i--) {
      const side=marks[i], value=series.dmi?.[i];
      if ((side!=='UP' && side!=='DOWN') || !numeric(value) || marks[i-1]===side) continue;
      const x=xAt(i);
      if (x<0 || x>pw) continue;
      const buy=side==='UP', color=buy?C.dmiBuy:C.dmiSell;
      ctx.fillStyle=color;
      ctx.fillRect(x-1.25,yAt(value)-1.25,2.5,2.5);
      if (graphH<size*2 || x<pad || x>pw-pad) continue;
      const selected=inspect && i===index;
      if (!selected && (lastLabel[side]-x<gap || (side===focus && Math.abs(focusX-x)<gap))) continue;
      lastLabel[side]=x;
      const y=clamp(yAt(buy?8:92),graphTop+pad,graphTop+graphH-pad);
      const letter=buy?'B':'S';
      ctx.font='600 '+size+'px '+MONO;ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.lineWidth=3;ctx.strokeStyle='#101622';ctx.strokeText(letter,x,y);
      label(letter,x,y,color,{align:'center',size,bold:true});
    }
    if (inspect && (focus==='UP' || focus==='DOWN') && numeric(series.dmi?.[index])) {
      const description=focus==='UP'?'B · Buy turn from the lower extreme':'S · Sell turn from the upper extreme';
      canvas.title='DMI stochastic · '+description+' · '+dateClock(closedBars[index].time+300)+' UTC close · '+series.dmi[index].toFixed(1);
      return focus;
    }
    return null;
  }

  function drawEntryTrap(yPrice, pw, mainH, digits) {
    const side=analysis.direction;
    if (side!=='UP' && side!=='DOWN') return;
    // Anchor to the candle used by the signal engine, including while a later bar is forming.
    const index=analysis.live?lastIndex():closedBars.length-1, bar=analysis.live?bars[index]:closedBars[index], candleX=xAt(index);
    if (!bar || candleX<0 || candleX>pw || pw<30 || mainH<48) return;
    const x=clamp(candleX,14,pw-14);
    const up=side==='UP';
    const wickY=yPrice(analysis.live?analysis.entry:up?bar.low:bar.high);
    if (wickY<0 || wickY>mainH) return;
    const offset=up?19:-19;
    const preferred=wickY+offset;
    const y=clamp(preferred>=13 && preferred<=mainH-13?preferred:wickY-offset,13,mainH-13);
    const color=up?'#80bcff':'#ff8395';
    line(candleX,wickY,x,y+(wickY<y?-11:11),color,1.15);
    if (trap.dataset.side!==side) {
      trap.dataset.side=side;
      trapGlyph.innerHTML=trapIcon(side);
      const svg=trapGlyph.firstElementChild;
      svg.setAttribute('width','24');svg.setAttribute('height','21');svg.setAttribute('aria-hidden','true');
      trap.style.color=color;trap.style.borderColor=up?'#528ccc':'#c76177';
      trap.style.backgroundColor=up?'#182e49':'#3b202d';
    }
    trap.style.left=x+'px';trap.style.top=y+'px';trap.style.display='flex';
    // Place the caption beside the wick marker where it fits within the candle pane.
    const momentum=analysis.setup==='momentum';
    const name=side+' TRAP', fullName=name+' · Momentum reversal';
    const toLeft=x>=pw-x, room=(toLeft?x:pw-x)-18;
    ctx.save();ctx.font='600 9px '+MONO;
    const expanded=momentum && ctx.measureText(fullName).width+8<=Math.min(room,pw*.48);
    const visibleName=expanded?fullName:name, textWidth=ctx.measureText(visibleName).width+8;
    ctx.restore();
    const showText=pw>175 && room>=textWidth;
    trapText.textContent=visibleName;
    trapText.style.right=toLeft?'29px':'auto';
    trapText.style.left=toLeft?'auto':'29px';
    trapText.style.display=showText?'block':'none';
    const caption=(analysis.live?'Live zone touch · ':'Confirmed ')+side+' trap'+(momentum?' · Momentum reversal':'')+' · '+dateClock(bar.time+(analysis.live?0:300))+(analysis.live?' UTC forming':' UTC close')+(numeric(analysis.entry)?' · entry '+analysis.entry.toFixed(digits):'');
    trap.setAttribute('aria-label',caption);
    if (hover && Math.abs(hover.y-y)<=13) {
      const along=(toLeft?-1:1)*(hover.x-x);
      if (Math.abs(along)<=15 || (showText && along>=15 && along<=16+textWidth)) canvas.title=caption;
    }
  }

  function draw() {
    trap.style.display='none';canvas.title='';
    if (live && Date.now()>=live.expiry) clearLive();
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.clearRect(0,0,width,height);
    if (!bars.length) {
      if (viewportKey!=='empty') {viewportKey='empty';onViewport?.({from:null,to:null,atLatest:true,count:0,canZoomIn:false,canZoomOut:false});}
      return;
    }
    if (width<30 || height<70) return;
    const pw=plotWidth(), axisH=25, contentH=height-axisH;
    const mainH=mainHeight();
    const paneH=(contentH-mainH)/3;
    const visibleFirst=clamp(Math.ceil(start-.5),0,lastIndex());
    const axisBar=clamp(Math.ceil(start+slots()-.5)-1,visibleFirst,lastIndex());
    // Neighboring samples complete lines at the crop edge; they must never stretch a close-up.
    const first=clamp(Math.floor(start)-1,0,lastIndex());
    const last=clamp(Math.ceil(start+slots()),0,lastIndex());
    const closeUp=count<=18;
    const [low,high]=priceDomain(closeUp?visibleFirst:first,closeUp?axisBar:last,closeUp);
    const yPrice=p=>(high-p)/(high-low)*mainH;
    const step=stepFor(high-low,Math.max(3,Math.round(mainH/48)));
    const power=Math.floor(Math.log10(step)), quarter=Math.abs(step/10**power-2.5)<.001;
    const digits=Math.max(precision(pair,bars[axisBar].close),Math.min(10,(quarter?1:0)-power));
    const point=hover && hover.x>=0 && hover.x<=pw && hover.y>=0 && hover.y<contentH ? hover : null;
    const rawIndex=point ? Math.floor(start+point.x/spacing()) : -1;
    const hoverIndex=point && rawIndex>=0 && rawIndex<=lastIndex() ? rawIndex : -1;
    const hovered=hoverIndex<0 ? null : bars[hoverIndex];
    if (lastHover !== hoverIndex || lastHoverBar !== hovered) {
      lastHover=hoverIndex;lastHoverBar=hovered;onHover?.(hovered);
    }
    const inspected=hoverIndex>=0 ? hoverIndex : axisBar;
    const refIndex=Math.min(inspected,closedBars.length-1);
    const closedValues=live && inspected===lastIndex();
    const canZoomIn=count>minCount()+1e-6, canZoomOut=count<maxCount()-1e-6;
    const key=[pair,bars[visibleFirst].time,bars[axisBar].time,follow,canZoomIn,canZoomOut].join('/');
    if (key!==viewportKey) {
      viewportKey=key;
      onViewport?.({from:bars[visibleFirst].time,to:bars[axisBar].time,atLatest:follow,count:axisBar-visibleFirst+1,canZoomIn,canZoomOut});
    }

    // One time grid flows through every pane.
    const options=[1,2,3,6,12,24,48,72,144,288];
    const minGap=width<520 ? 64 : 84;
    const tickStride=options.find(n=>spacing()*n>=minGap)||288;
    const gridInterval=tickStride*300;
    let priorBucket=null,lastTickX=-Infinity;
    for(let i=first;i<=last;i++) {
      const bucket=Math.floor(bars[i].time/gridInterval), x=xAt(i);
      const hit=i>0 ? bucket!==Math.floor(bars[i-1].time/gridInterval) : bars[i].time%gridInterval===0;
      if (hit && bucket!==priorBucket && x>0 && x<pw && x-lastTickX>=minGap*.75) {
        line(x,0,x,contentH,C.grid);
        if(x>20 && x<pw-18) label(clock(bars[i].time),x,contentH+13,C.tick,{align:'center',size:10});
        lastTickX=x;
      }
      priorBucket=bucket;
    }
    label('UTC',width-axisWidth()/2,contentH+13,C.tick,{align:'center',size:10});

    for(let tick=Math.ceil(low/step);tick<=Math.floor(high/step);tick++) {
      const v=tick*step;
      const y=yPrice(v);
      if (y<8 || y>mainH-7) continue;
      line(0,y,pw,y,C.grid);label(v.toFixed(digits),pw+7,y,C.tick,{size:width<440?10:11});
    }
    const current=bars[axisBar], currentY=yPrice(current.close);
    const bull=current.close>=current.open, priceColor=bull?C.up:C.down;
    clip(0,0,pw,mainH,()=>{
      if(overlays.bb) {
        bandFill(first,last,yPrice);
        path(series.upper,first,last,yPrice,C.band,1.15);
        path(series.lower,first,last,yPrice,C.band,1.15);
        path(series.mid,first,last,yPrice,'rgba(161,148,209,.46)',1,[3,4]);
      }
      if(overlays.ema) path(series.ema,first,last,yPrice,C.ema,1.35,[5,4]);
      const zone=analysis.zone;
      if(overlays.zone && Array.isArray(zone) && zone.every(numeric) && axisBar===lastIndex()) {
        const bearish=(analysis.direction==='WAIT'?analysis.lean:analysis.direction)==='DOWN';
        const color=bearish?'248,133,148':'97,209,177';
        const top=yPrice(Math.max(...zone)), bottom=yPrice(Math.min(...zone));
        const left=Math.max(0,xAt(lastIndex()-4)-spacing()/2);
        ctx.fillStyle='rgba('+color+',.14)';
        ctx.fillRect(left,top,pw-left,Math.max(1,bottom-top));
        line(left,top,pw,top,'rgba('+color+',.63)',1,[3,3]);
        line(left,bottom,pw,bottom,'rgba('+color+',.63)',1,[3,3]);
      }
      const slotWidth=spacing();
      const bodyWidth=Math.max(1,Math.min(slotWidth*.63,16+3.8*Math.sqrt(Math.max(0,slotWidth-24))));
      const wickWidth=clamp(Math.sqrt(bodyWidth)*.55,1,4);
      for (let i=first;i<=last;i++) {
        const b=bars[i], x=xAt(i), c=b.close>=b.open?C.up:C.down;
        line(x,yPrice(b.high),x,yPrice(b.low),c,wickWidth);
        const yOpen=yPrice(b.open),yClose=yPrice(b.close);
        ctx.fillStyle=c;ctx.fillRect(x-bodyWidth/2,Math.min(yOpen,yClose),bodyWidth,Math.max(1.3,Math.abs(yOpen-yClose)));
      }
      line(0,currentY,pw,currentY,bull?'rgba(86,219,176,.48)':'rgba(250,128,144,.48)',1,[3,4]);
      if (overlays.zone && axisBar===lastIndex() && analysis.direction==='WAIT' && Array.isArray(analysis.watch)) {
        drawWatchZones(analysis.watch,yPrice,pw,mainH,digits);
      }
    });
    drawEntryTrap(yPrice,pw,mainH,digits);
    line(pw+.5,0,pw+.5,contentH,C.axis);
    const liveMarker=live && axisBar===lastIndex();
    const tagHeight=liveMarker ? 31 : 18;
    const tagY=clamp(currentY,tagHeight/2+1,mainH-tagHeight/2-1);
    ctx.fillStyle=priceColor;ctx.fillRect(pw,tagY-tagHeight/2,axisWidth(),tagHeight);
    label(current.close.toFixed(digits),pw+6,tagY-(liveMarker?6:0),'#10191d',{size:width<440?10:11,bold:true});
    if (liveMarker) {
      const seconds=Math.max(0,Math.ceil((live.countdownEnd-Date.now())/1000));
      const timerText=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
      label(timerText,pw+6,tagY+7,'#22343b',{size:10,bold:true});
    }

    const paneSpecs=[
      {title:'RSI',setting:'4',value:'rsi',other:'rsiSignal',color:C.rsi,threshold:80},
      {title:'STOCHASTIC',setting:'5, 1, 1',value:'k',color:C.k,threshold:80},
      {title:'DMI STOCH',setting:'10, 3, 3',value:'dmi',color:C.dmi,threshold:90}
    ];
    paneSpecs.forEach((spec,n)=>{
      const top=mainH+n*paneH;
      line(0,top+.5,width,top+.5,C.axis);
      const graphTop=top+17, graphH=Math.max(10,paneH-22);
      const yAt=v=>graphTop+(100-clamp(v,0,100))/100*graphH;
      const highY=yAt(spec.threshold), lowY=yAt(100-spec.threshold);
      ctx.fillStyle='rgba(144,156,204,.027)';ctx.fillRect(0,highY,pw,lowY-highY);
      line(0,highY,pw,highY,'rgba(160,169,197,.25)',1,[4,5]);
      line(0,lowY,pw,lowY,'rgba(160,169,197,.25)',1,[4,5]);
      label(String(spec.threshold),pw+7,highY,C.tick,{size:10});label(String(100-spec.threshold),pw+7,lowY,C.tick,{size:10});
      let inspectedTurn=null;
      clip(0,graphTop,pw,graphH,()=>{
        if(spec.other) path(series[spec.other],first,last,yAt,C.d,1.05);
        path(series[spec.value],first,last,yAt,spec.color,1.55);
        if(spec.value==='dmi') inspectedTurn=drawDmiMarks(first,last,hoverIndex,yAt,pw,graphTop,graphH);
      });
      let x=12;
      ctx.fillStyle=spec.color;ctx.fillRect(x,top+8,8,2);x+=14;
      label(spec.title,x,top+10,C.text,{size:10,bold:true,font:SANS});
      x+=ctx.measureText(spec.title).width+7;
      if(spec.setting) {
        label(spec.setting,x,top+10,C.tick,{size:10});
        x+=ctx.measureText(spec.setting).width+9;
      }
      const val=series[spec.value]?.[refIndex];
      if(numeric(val)) {
        const txt=val.toFixed(1);
        label(txt,x,top+10,spec.color,{size:10,bold:true});
        x+=ctx.measureText(txt).width+7;
        const other=spec.other && series[spec.other]?.[refIndex];
        if(numeric(other)) {
          const otherValue=other.toFixed(1);
          label(otherValue,x,top+10,C.d,{size:10});x+=ctx.measureText(otherValue).width+7;
        }
        if (closedValues) {
          label('closed',x,top+10,C.tick,{size:10});x+=ctx.measureText('closed').width+7;
        }
      }
      if (spec.value==='dmi' && Array.isArray(series.dmiMarks)) {
        if (inspectedTurn && pw-x>53) {
          const buy=inspectedTurn==='UP';
          label(buy?'B · buy':'S · sell',pw-7,top+10,buy?C.dmiBuy:C.dmiSell,{align:'right',size:10,bold:true});
        } else if (pw-x>92) {
          label('B buy',pw-48,top+10,C.dmiBuy,{align:'right',size:10});
          label('S sell',pw-7,top+10,C.dmiSell,{align:'right',size:10});
        }
      }
    });
    line(0,contentH+.5,width,contentH+.5,C.axis);

    if(hoverIndex>=0) {
      const x=xAt(hoverIndex);
      line(x,0,x,contentH,'rgba(205,218,236,.61)',1,[3,3]);
      line(0,point.y,pw,point.y,'rgba(205,218,236,.43)',1,[3,3]);
      const stamp=dateClock(bars[hoverIndex].time);
      ctx.font='11px '+MONO;
      const boxWidth=ctx.measureText(stamp).width+14;
      const left=clamp(x-boxWidth/2,0,Math.max(0,pw-boxWidth));
      ctx.fillStyle='#364558';ctx.fillRect(left,contentH+2,boxWidth,21);
      label(stamp,left+7,contentH+13,'#e5edf5',{size:11});
      if(point.y<mainH) {
        const val=(high-point.y/mainH*(high-low)).toFixed(digits);
        const py=clamp(point.y,10,mainH-10);
        ctx.fillStyle='#39495b';ctx.fillRect(pw,py-9,axisWidth(),18);
        label(val,pw+6,py,'#edf4fa',{size:width<440?10:11});
      }
    }
  }

  function clearLive() {
    clearTimeout(liveExpiryTimer);clearInterval(liveTimer);
    liveTimer=0;liveExpiryTimer=0;
    if (!live) return;
    live=null;bars=closedBars;
    start=follow?maxStart():clamp(start,0,maxStart());
    requestDraw();
  }

  function countdownSeconds(value) {
    if (typeof value==='string' && /^\d{2}:[0-5]\d$/.test(value)) {
      const [minutes,seconds]=value.split(':').map(Number);
      value=60*minutes+seconds;
    }
    return Number.isInteger(value) && value>=0 && value<=300 ? value : null;
  }

  function setLive(next) {
    if (next && next.pair!==pair) return;
    if (!next || next.mode!=='live' || !closedBars.length) {clearLive();return;}
    const b=next.bar, now=Date.now(), observed=Math.floor(next.liveTime);
    if (!b || !Number.isInteger(b.time) || b.time%300!==0 || b.time!==closedBars.at(-1).time+300 ||
        ![b.open,b.high,b.low,b.close].every(v=>numeric(v) && v>0) ||
        b.low>Math.min(b.open,b.close) || b.high<Math.max(b.open,b.close) ||
        !Number.isFinite(observed) || observed<b.time || observed>=b.time+300 ||
        observed*1000>now+2000 || b.time*1000>now || (b.time+300)*1000<=now ||
        now-observed*1000>=90000) {
      // A late/invalid response cannot overwrite or cancel a newer real observation.
      if (live && now>=live.expiry) clearLive();
      return;
    }
    if (live && b.time===live.bar.time && observed<live.observed) return;
    const previous=live?.bar;
    const changed=!previous || ['time','open','high','low','close'].some(key=>previous[key]!==b[key]);
    const bar=changed?{time:b.time,open:b.open,high:b.high,low:b.low,close:b.close,forming:true}:previous;
    const marketClose=(b.time+300)*1000;
    const seconds=countdownSeconds(next.countdown);
    // Display the actual candle's remaining time if an old or mismatched counter arrives.
    const boundarySeconds=Math.ceil((marketClose-now)/1000);
    const countdownEnd=seconds!==null && Math.abs(seconds-boundarySeconds)<=1
      ? Math.min(marketClose,now+seconds*1000) : marketClose;
    const expiry=Math.min(marketClose,(observed+90)*1000);
    const previousExpiry=live?.expiry;
    live={bar,observed,countdownEnd,expiry};
    if (changed) {
      bars=closedBars.concat(bar);
      if(follow) followedStart();
    }
    if (!liveTimer) liveTimer=setInterval(requestDraw,1000);
    if (expiry!==previousExpiry) {
      clearTimeout(liveExpiryTimer);
      liveExpiryTimer=setTimeout(clearLive,Math.max(0,expiry-Date.now()));
    }
    requestDraw();
  }

  function pointOf(e) {
    const rect=canvas.getBoundingClientRect();
    return {x:e.clientX-rect.left, y:e.clientY-rect.top};
  }
  function twoPointers() {
    const [a,b]=[...pointers.values()];
    return {distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)), center:(a.x+b.x)/2};
  }
  function down(e) {
    if(e.button!==0) return;
    const p=pointOf(e);
    if (axisDrag) return;
    canvas.setPointerCapture(e.pointerId);
    if (!pointers.size && bars.length && p.x>=plotWidth() && p.y>=0 && p.y<mainHeight()) {
      const fraction=p.y/mainHeight();
      axisDrag={id:e.pointerId,y:p.y,height:mainHeight(),zoom:priceZoom,fraction,anchor:priceCenter+(.5-fraction)/priceZoom};
      canvas.style.cursor='ns-resize';hover=null;requestDraw();return;
    }
    pointers.set(e.pointerId,p);
    if(pointers.size===1) {
      drag={x:p.x,start,moved:false};hover=p;
    } else if(pointers.size===2) {
      const t=twoPointers();pinch={...t,count,anchor:start+t.center/spacing()};drag=null;hover=null;
    }
    requestDraw();
  }
  function move(e) {
    const p=pointOf(e);
    if (axisDrag) {
      if (e.pointerId!==axisDrag.id) return;
      priceZoom=clamp(axisDrag.zoom*Math.exp((axisDrag.y-p.y)*3/axisDrag.height),.2,24);
      priceCenter=axisDrag.anchor-(.5-axisDrag.fraction)/priceZoom;
      requestDraw();return;
    }
    if (!pointers.size) canvas.style.cursor=p.x>=plotWidth() && p.y>=0 && p.y<mainHeight()?'ns-resize':'crosshair';
    if(pointers.has(e.pointerId)) pointers.set(e.pointerId,p);
    if(pinch && pointers.size===2) {
      const t=twoPointers();
      count=clamp(pinch.count*pinch.distance/t.distance,minCount(),maxCount());
      placeStart(pinch.anchor-t.center/spacing());hover=null;
    } else if(drag && pointers.has(e.pointerId)) {
      if(Math.abs(p.x-drag.x)>3) drag.moved=true;
      if(drag.moved) {
        placeStart(drag.start-(p.x-drag.x)/spacing());hover=null;canvas.style.cursor='grabbing';
      } else hover=p;
    } else if(e.pointerType!=='touch') hover=p;
    requestDraw();
  }
  function up(e) {
    if (axisDrag?.id===e.pointerId) {axisDrag=null;canvas.style.cursor='crosshair';requestDraw();return;}
    if(!pointers.has(e.pointerId)) return;
    const moved=drag?.moved || pinch;
    pointers.delete(e.pointerId);pinch=null;drag=null;canvas.style.cursor='crosshair';
    if(pointers.size===1) {
      const [p]=pointers.values();drag={x:p.x,start,moved:false};
    } else if(!moved && e.type!=='pointercancel') hover=pointOf(e);
    else hover=null;
    requestDraw();
  }
  function leave() {if(!pointers.size){hover=null;requestDraw();}}
  function wheel(e) {
    if (!bars.length) return;
    e.preventDefault();
    const unit=e.deltaMode===1?16:e.deltaMode===2?height:1;
    if(e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY)) pan((e.deltaX||e.deltaY)*unit/spacing());
    else zoomAt(Math.exp(-clamp(e.deltaY*unit,-160,160)*.0025),pointOf(e).x);
  }
  function keydown(e) {
    const actions={
      ArrowLeft:()=>pan(-Math.min(5,Math.max(1,Math.floor(count/4)))), ArrowRight:()=>pan(Math.min(5,Math.max(1,Math.floor(count/4)))),
      '+':()=>zoom(1.25), '=':()=>zoom(1.25), '-':()=>zoom(.8),
      End:reset, Home:()=>pan(-bars.length),
      Escape:()=>{hover=null;requestDraw();}
    };
    if(actions[e.key]){e.preventDefault();actions[e.key]();}
  }
  const listeners={pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,pointerleave:leave,lostpointercapture:up,dblclick:reset,wheel,keydown};
  for(const [name,fn] of Object.entries(listeners)) canvas.addEventListener(name,fn,name==='wheel'?{passive:false}:undefined);
  resize();
  return {
    setData(next) {
      const nextBars=next.bars||[], anchor=bars[Math.max(0,Math.floor(start))]?.time;
      const changed=pair!==next.pair || !closedBars.length || !nextBars.length;
      closedBars=nextBars;
      if (live && (changed || Date.now()>=live.expiry || nextBars.at(-1)?.time+300!==live.bar.time)) clearLive();
      bars=live ? closedBars.concat(live.bar) : closedBars;
      pair=next.pair||'';analysis=next.analysis||{};series=analysis.series||{};
      if(changed) {
        hover=null;lastHover=-1;lastHoverBar=null;onHover?.(null);priceZoom=1;priceCenter=.5;axisDrag=null;
        if (bars.length) {count=framed?clamp(count,minCount(),maxCount()):defaultCount();framed=true;}
        followedStart();
      } else {
        count=clamp(count,minCount(),maxCount());
        if(follow) followedStart();
        else {
          const anchorIndex=bars.findIndex(bar=>bar.time===anchor);
          start=clamp(anchorIndex<0?start:anchorIndex+(start%1),0,maxStart());
        }
      }
      canvas.setAttribute('aria-label',pair+' five-minute candlesticks with RSI, stochastic and DMI stochastic. B marks a closed-bar DMI buy turn, S marks a sell turn. Drag or use arrow keys to pan. Wheel or use plus and minus to zoom. Drag the right price axis vertically to scale candle height. End returns to the latest candle.');
      requestDraw();
    },
    zoom,
    shift:pan,reset,setLive,
    setOverlays(next){Object.assign(overlays,next);requestDraw();},
    destroy(){
      clearTimeout(liveExpiryTimer);clearInterval(liveTimer);observer.disconnect();cancelAnimationFrame(frame);
      for(const [name,fn] of Object.entries(listeners)) canvas.removeEventListener(name,fn);
      canvas.remove();trap.remove();
    }
  };
}
