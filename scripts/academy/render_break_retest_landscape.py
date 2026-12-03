#!/usr/bin/env python3
"""Render the Academy break/retest lesson as original landscape chart animation.

The existing lesson's AI narration, chapter boundaries, caption cues and duration
are preserved. All OHLC values below are constructed teaching examples, never a
historical market replay, real platform capture, executable order, or live quote.

Requires the existing system Pillow and ffmpeg; no project dependency changes.
Example:
  python scripts/academy/render_break_retest_landscape.py \
    --source /path/to/04-break-and-retest.mp4 \
    --captions /path/to/04-break-and-retest.vtt \
    --output /path/to/academy-04-break-and-retest-landscape-v2.mp4
Use --samples-only first to inspect one frame from every chapter.
"""
import argparse
import bisect
import json
import math
import re
import subprocess
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
W, H, FPS = 1920, 1080, 24
BG = (8, 14, 25)
PANEL = (14, 24, 41)
GRID = (33, 47, 66)
INK = (235, 243, 255)
MUTED = (147, 165, 189)
BLUE = (143, 220, 255)
VIOLET = (183, 170, 255)
UP = (121, 221, 200)
DOWN = (241, 164, 177)
FONT_DIR = Path('/usr/share/fonts/truetype/open-sans')

# Each tuple is open, high, low, close. The 2,653 confirmation closes above
# the preceding retest candle's 2,651.60 high, exactly as the narration says.
BEFORE = [
    (2640, 2642, 2639.5, 2641.6), (2641.6, 2644.2, 2641, 2643.6),
    (2643.6, 2645.1, 2642.7, 2644.4), (2644.4, 2644.9, 2642.5, 2643.2),
    (2643.2, 2647.4, 2643, 2646.5), (2646.5, 2648.9, 2645.6, 2648.2),
    (2648.2, 2650.5, 2647.8, 2649.7), (2649.7, 2650.4, 2647.2, 2648.1),
    (2648.1, 2649.2, 2647.3, 2648.8),
]
BREAK = [(2648.8, 2654.7, 2648.7, 2654)]
RETURN = [(2654, 2654.5, 2650.8, 2651.1), (2651.1, 2651.6, 2649.8, 2650.5)]
CONFIRM = [(2650.5, 2653.4, 2650.3, 2653)]
SETUP = BEFORE + BREAK + RETURN + CONFIRM
TARGET_PATH = [(2653,2655.4,2652.1,2654.7),(2654.7,2657.3,2654.1,2656.8),
               (2656.8,2660.1,2656.3,2659.2),(2659.2,2663.6,2658.8,2663)]
STOP_PATH = [(2653,2653.8,2651.1,2651.6),(2651.6,2652.1,2649.8,2650.2),
             (2650.2,2650.7,2648.4,2649),(2649,2649.7,2647.6,2648)]


@lru_cache(maxsize=80)
def font(size, bold=False):
    return ImageFont.truetype(str(FONT_DIR / ('OpenSans-Semibold.ttf' if bold else 'OpenSans-Regular.ttf')), size)


def clamp(v, low=0, high=1):
    return max(low, min(high, v))


def ease(v):
    v=clamp(v)
    return v*v*(3-2*v)


def mix(a,b,v):
    return tuple(round(a[i]+(b[i]-a[i])*clamp(v)) for i in range(3))


def txt(draw, xy, value, size=28, color=INK, bold=False, anchor=None):
    draw.text(xy, str(value), font=font(size,bold), fill=color, anchor=anchor, stroke_width=0)


def rr(draw, box, fill=PANEL, radius=20, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def dashed(draw, a, b, fill=BLUE, width=2, dash=10, gap=8):
    x1,y1=a;x2,y2=b
    length=math.hypot(x2-x1,y2-y1)
    if length<1:return
    ux,uy=(x2-x1)/length,(y2-y1)/length
    start=0
    while start<length:
        end=min(length,start+dash)
        draw.line([(x1+ux*start,y1+uy*start),(x1+ux*end,y1+uy*end)],fill=fill,width=width)
        start+=dash+gap


def pill(draw,x,y,value,color=BLUE,size=22,pad=16,fill=None):
    f=font(size,True)
    box=f.getbbox(value)
    tw=draw.textlength(value,font=f)
    width=int(tw+pad*2);height=size+22
    rr(draw,(x,y,x+width,y+height),fill or mix(PANEL,color,.10),10,mix(PANEL,color,.26))
    txt(draw,(x+pad,y+8),value,size,color,True)
    return width


def wrapped(draw,value,max_width,size=28,bold=False):
    lines=[];current=''
    for word in value.split():
        trial=(current+' '+word).strip()
        if current and draw.textlength(trial,font=font(size,bold))>max_width:
            lines.append(current);current=word
        else:current=trial
    if current:lines.append(current)
    return lines


def paragraph(draw,x,y,value,max_width=340,size=28,color=MUTED,bold=False,spacing=12):
    lines=wrapped(draw,value,max_width,size,bold)
    for i,s in enumerate(lines):txt(draw,(x,y+i*(size+spacing)),s,size,color,bold)
    return y+len(lines)*(size+spacing)


def chart(draw, box, title='XAUUSD · 5-minute teaching example', bounds=(2638,2668), slots=16):
    x,y,w,h=box
    rr(draw,(x,y,x+w,y+h),PANEL,22,GRID)
    txt(draw,(x+24,y+18),title,23,MUTED,True)
    px,py,pw,ph=x+30,y+64,w-112,h-102
    lo,hi=bounds
    def cy(p):return py+(hi-p)/(hi-lo)*ph
    def cx(i):return px+26+i*(pw-52)/(slots-1)
    step=5 if hi-lo>20 else 4
    for p in range(math.ceil(lo/step)*step,math.floor(hi/step)*step+1,step):
        yy=cy(p)
        draw.line((px,yy,px+pw,yy),fill=GRID,width=1)
        txt(draw,(x+w-20,yy-13),f'{p:,.0f}',21,MUTED,anchor='ra')
    return {'x':px,'y':py,'w':pw,'h':ph,'cy':cy,'cx':cx,'box':box,'slots':slots}


def zone(draw, p, label=True):
    y1,y2=p['cy'](2651),p['cy'](2650)
    rr(draw,(p['x'],y1,p['x']+p['w'],y2),mix(PANEL,BLUE,.13),5)
    dashed(draw,(p['x'],y1),(p['x']+p['w'],y1),mix(PANEL,BLUE,.65),2)
    if label:pill(draw,p['x']+12,y1-42,'Resistance  2,650–2,651',BLUE,21)


def candle(draw,p,i,values,amount=1,dim=False,highlight=False):
    if amount<=0:return
    o,h,l,c=values
    amount=ease(amount)
    h=o+(h-o)*amount;l=o+(l-o)*amount;c=o+(c-o)*amount
    color=UP if c>=o else DOWN
    if dim:color=mix(PANEL,color,.62)
    x=p['cx'](i);y1,y2=p['cy'](max(o,c)),p['cy'](min(o,c))
    width=min(42,(p['w']-52)/(p['slots']-1)*.55)
    if highlight:
        rr(draw,(x-width*.88,p['cy'](h)-15,x+width*.88,p['cy'](l)+15),mix(PANEL,BLUE,.08),10,mix(PANEL,BLUE,.3))
    draw.line((x,p['cy'](h),x,p['cy'](l)),fill=color,width=3)
    rr(draw,(x-width/2,y1,x+width/2,max(y2,y1+4)),color,4)


def bars(draw,p,values,count=None,dim_until=-1,highlight=-1):
    count=len(values) if count is None else count
    for i,v in enumerate(values):candle(draw,p,i,v,clamp(count-i),i<=dim_until,i==highlight)


def level(draw,p,price,label,color,start=None,label_x=None):
    yy=p['cy'](price)
    dashed(draw,(p['x'] if start is None else start,yy),(p['x']+p['w'],yy),color,2)
    x=p['x']+p['w']-310 if label_x is None else label_x
    pill(draw,x,yy-40,label,color,21)


def dot(draw,x,y,color=BLUE,r=7):
    draw.ellipse((x-r,y-r,x+r,y+r),fill=color)


def stage_bar(draw, completed=0, focus=0):
    labels=['CLOSE BEYOND','RETEST THE ZONE','CONFIRM THE RESPONSE']
    for i,label in enumerate(labels):
        x=76+i*426;y=197
        col=UP if i<completed else (BLUE if i==focus else MUTED)
        rr(draw,(x,y,x+404,y+52),mix(BG,col,.075),13,mix(BG,col,.35 if i<completed or i==focus else .13))
        txt(draw,(x+19,y+12),f'{i+1:02d}',20,col,True)
        txt(draw,(x+65,y+12),label,21,col,True)
        if i<completed:
            draw.line([(x+370,y+27),(x+376,y+33),(x+389,y+19)],fill=UP,width=3)


def sidebar(draw,title,large,body,accent=BLUE,note=None):
    x=1428
    txt(draw,(x,289),title,21,accent,True)
    end=paragraph(draw,x,340,large,352,42,INK,True,9)
    draw.line((x,end+18,1840,end+18),fill=GRID,width=2)
    end=paragraph(draw,x,end+48,body,355,26,MUTED,False,12)
    if note:
        rr(draw,(x,733,1842,838),mix(PANEL,accent,.08),16,mix(PANEL,accent,.23))
        paragraph(draw,x+22,751,note,366,23,accent,True,9)


def parse_vtt(path):
    cues=[]
    def seconds(v):
        h,m,s=map(float,v.split(':'));return h*3600+m*60+s
    for block in re.split(r'\n\s*\n',path.read_text().strip()):
        lines=block.splitlines()
        for i,line in enumerate(lines):
            if '-->' not in line:continue
            a,b=line.split('-->')
            cues.append((seconds(a.strip()),seconds(b.strip().split()[0]),' '.join(lines[i+1:])))
            break
    return cues


def backdrop():
    image=Image.new('RGB',(W,H),BG)
    draw=ImageDraw.Draw(image)
    # Subtle restrained blue illumination, rendered once rather than per frame.
    for y in range(0,H,4):
        for x in range(0,W,4):
            intensity=.20*math.exp(-(((x-420)/930)**2+((y-120)/610)**2))
            draw.rectangle((x,y,x+3,y+3),fill=mix(BG,(47,74,115),intensity))
    rr(draw,(73,36,126,89),(211,229,245),13)
    txt(draw,(99,44),'1M',24,BG,True,'ma')
    txt(draw,(145,46),'ONE MISSION  /  ACADEMY',22,MUTED,True)
    pill(draw,1280,40,'XAUUSD  ·  HYPOTHETICAL',BLUE,20)
    txt(draw,(1843,43),'04 / 08',28,MUTED,True,'ra')
    draw.line((76,104,1843,104),fill=GRID,width=1)
    return image


def render_frame(time,meta,cues,bg):
    image=bg.copy();draw=ImageDraw.Draw(image)
    starts=[x['start'] for x in meta['chapters']]
    scene=max(0,bisect.bisect_right(starts,time)-1)
    local=time-starts[scene]
    headings=['Choose the setup before the move.','Let the break complete.',
              'Test the old resistance.','Put numbers on the idea.',
              'Keep the losing version.','Replay it without hindsight.']
    txt(draw,(75,126),headings[scene],44,INK,True)
    if scene==0:completed,focus=0,0
    elif scene==1:completed,focus=(1,1) if time>=43.835 else (0,0)
    elif scene==2:
        completed=3 if time>=95.31 else (2 if time>=85.435 else 1)
        focus=1 if time<85.435 else 2
    elif scene==5:
        practice_count=9 if time<205.43 else min(13,9+(time-205.43)*.8)
        completed=3 if practice_count>=13 else (2 if practice_count>=12 else (1 if practice_count>=10 else 0))
        focus=min(completed,2)
    else:completed,focus=3,2
    stage_bar(draw,completed,focus)
    if scene==0:
        p=chart(draw,(75,274,1298,584),bounds=(2638,2658))
        zone(draw,p)
        bars(draw,p,BEFORE,min(9,4+local*.7))
        if local>8:
            txt(draw,(p['cx'](10),470),'NEXT CANDLES',21,MUTED,True)
            txt(draw,(p['cx'](10),505),'HIDDEN',34,BLUE,True)
        sidebar(draw,'PLAN FIRST','What must happen?','A completed close.\nA return to the zone.\nA defined bullish response.',note='The conditions come before the outcome.')
    elif scene==1:
        p=chart(draw,(75,274,1298,584),bounds=(2638,2658))
        zone(draw,p);bars(draw,p,BEFORE+BREAK,9+clamp((time-39.86)/3.975),highlight=9)
        if time>=43.835:
            pill(draw,p['cx'](9)-95,p['cy'](2654)-67,'CLOSE  2,654',UP)
        if 49.56<=time<55.31:
            sidebar(draw,'THE CHOSEN RULE','A wick is not a close.','If the candle finished back inside the zone, this stage would remain incomplete.',VIOLET,'The rule is a completed close above the zone.')
        else:
            sidebar(draw,'STAGE 01 COMPLETE' if time>=43.835 else 'WATCH THE CANDLE','Now we wait.','The break has appeared. The retest and confirmation have not.',BLUE,'No retest means no entry under this plan.')
        if time>=58.81:
            x,y=p['cx'](10),p['cy'](2654)
            for j in range(3):
                dashed(draw,(x+j*62,y-j*40),(x+(j+1)*62,y-(j+1)*40),VIOLET,3,9,9)
            pill(draw,p['cx'](10)-45,p['cy'](2646),'NO RETEST · NO ENTRY',VIOLET,20)
    elif scene==2:
        p=chart(draw,(75,274,1298,584),bounds=(2638,2658))
        zone(draw,p)
        return_count=10+2*clamp((time-78.735)/6.7)
        count=return_count if time<85.435 else 12+clamp((time-85.435)/9.875)
        bars(draw,p,SETUP,count,dim_until=8,highlight=12 if time>=85.435 else 11)
        if time>=83:
            yy=p['cy'](2649.8);xx=p['cx'](11)
            dot(draw,xx,yy,VIOLET);draw.line((xx,yy+10,xx,yy+55),fill=VIOLET,width=2)
            pill(draw,xx-95,yy+58,'LOW  2,649.80',VIOLET,20)
        if time>=88:
            yy=p['cy'](2651.6)
            dashed(draw,(p['cx'](11)+8,yy),(p['cx'](14),yy),BLUE,2,6,6)
        if time>=95.31:
            pill(draw,p['cx'](12)-105,p['cy'](2653.4)-64,'CLOSE  2,653',UP,21)
            sidebar(draw,'ALL THREE CONDITIONS','Conditions met.','The completed close is above the zone and above the previous candle’s high.',UP,'A valid trigger does not make the outcome certain.')
        else:
            sidebar(draw,'WATCH THE RETURN','Wait for the response.','The retest reaches 2,649.80. The response still needs to complete the defined candle-close rule.',VIOLET,'A forming candle has not confirmed the setup.')
        if 105.31<=time<112.06:
            pill(draw,p['x']+24,p['cy'](2642),'BELOW THE ZONE?  REASSESS.',DOWN,20)
    elif scene==3:
        p=chart(draw,(75,274,1298,584),bounds=(2638,2668))
        zone(draw,p,label=False)
        x0=p['cx'](12)+30;x1=p['x']+p['w']-5
        if time>=126.035:
            rr(draw,(x0,p['cy'](2663),x1,p['cy'](2653)),mix(PANEL,UP,.11),6)
        if time>=121.76:
            rr(draw,(x0,p['cy'](2653),x1,p['cy'](2648)),mix(PANEL,DOWN,.14),6)
        bars(draw,p,SETUP,dim_until=8,highlight=12)
        level(draw,p,2653,'ENTRY  2,653',BLUE)
        if time>=121.76:level(draw,p,2648,'STOP  2,648',DOWN)
        if time>=126.035:
            yy=p['cy'](2664)
            rr(draw,(p['x'],yy-13,p['x']+p['w'],yy+1),mix(PANEL,VIOLET,.08),4)
            level(draw,p,2663,'TARGET  2,663',UP)
        txt(draw,(1430,287),'PLANNED PRICE DISTANCE',21,BLUE,True)
        y=337
        for number,label,color,at in [('$5','risk per ounce',DOWN,121.76),('$10','potential reward per ounce',UP,126.035),('2R','planned target before costs',BLUE,133.835)]:
            if time>=at:
                txt(draw,(1428,y),number,66,color,True)
                txt(draw,(1429,y+86),label,24,MUTED)
            y+=157
        pill(draw,1428,811,'DISTANCE ≠ WIN PROBABILITY',VIOLET,18)
    elif scene==4:
        left=chart(draw,(75,275,860,584),'PATH A · TARGET REACHED',(2638,2668),17)
        right=chart(draw,(984,275,860,584),'PATH B · STOP REACHED',(2638,2668),17)
        for p,tail,n in [(left,TARGET_PATH,13+4*clamp((time-160.774)/3.168)),(right,STOP_PATH,13+4*clamp((time-163.942)/4.134))]:
            zone(draw,p,label=False)
            bars(draw,p,SETUP+tail,n,dim_until=12)
            for price,label,col in [(2663,'2,663',UP),(2653,'2,653',BLUE),(2648,'2,648',DOWN)]:
                level(draw,p,price,label,col,label_x=p['x']+15)
        txt(draw,(76,879),'Identical information at entry. Equal respect for both outcomes.',23,MUTED)
        if time>=178.008:txt(draw,(1843,879),'Execution can differ from the planned stop.',22,DOWN,anchor='ra')
    else:
        p=chart(draw,(75,274,1298,584),'PRACTICE · FUTURE CANDLES HIDDEN',(2638,2668))
        zone(draw,p,label=False)
        count=9 if time<205.43 else min(13,9+(time-205.43)*.8)
        bars(draw,p,SETUP,count,highlight=12 if count>=13 else -1)
        if time>=210.364:
            for price,label,col in [(2663,'TARGET  2,663',UP),(2653,'ENTRY  2,653',BLUE),(2648,'STOP  2,648',DOWN)]:
                level(draw,p,price,label,col)
        txt(draw,(1428,289),'YOUR TURN',21,VIOLET,True)
        paragraph(draw,1428,337,'Make the decision before the reveal.',360,40,INK,True,10)
        steps=[('01','Write the three rules.'),('02','Mark the planned levels.'),('03','Reveal, then review.')]
        for i,(number,label) in enumerate(steps):
            y=520+i*82
            pill(draw,1428,y,number,VIOLET,20)
            paragraph(draw,1508,y+7,label,320,24,INK,False,8)
        if time>=212.244:
            pill(draw,p['x']+25,p['cy'](2640),'SAVE WINS, LOSSES AND SKIPS',VIOLET,20)
        if time>=224.222:
            rr(draw,(1428,785,1842,858),mix(PANEL,BLUE,.08),14,GRID)
            txt(draw,(1448,801),'NEXT  /  LIQUIDITY SWEEPS',22,BLUE,True)
    # Retain the original timed narration captions while laying them out in
    # larger, complete visual lines. Never substitute an invented voice track.
    cue_index=bisect.bisect_right([c[0] for c in cues],time)-1
    caption=cues[cue_index][2] if cue_index>=0 and time<cues[cue_index][1] else ''
    if caption:
        lines=wrapped(draw,caption,1740,32,True)
        cy=940 if len(lines)<=1 else 917
        for i,value in enumerate(lines[:2]):txt(draw,(960,cy+i*45),value,32,INK,True,'ma')
    draw.line((76,1020,1843,1020),fill=GRID,width=3)
    draw.line((76,1020,76+1767*clamp(time/meta['duration']),1020),fill=BLUE,width=4)
    txt(draw,(76,1040),'HYPOTHETICAL EXAMPLE · AI NARRATION',18,MUTED,True)
    txt(draw,(1843,1038),f'{scene+1:02d} / 06    {int(time)//60}:{int(time)%60:02d}',20,MUTED,True,'ra')
    return image


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,required=True)
    parser.add_argument('--captions',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--samples-only',action='store_true')
    args=parser.parse_args()
    meta=next(m for m in json.loads((ROOT/'src/lib/training/academy-media.json').read_text()) if m['lessonId']=='break-and-retest')
    cues=parse_vtt(args.captions)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    sample_dir=args.output.parent/'break-retest-v2-samples'
    sample_dir.mkdir(exist_ok=True)
    bg=backdrop()
    times=[min(c['start']+12,meta['duration']-1) for c in meta['chapters']]
    times += [94.8,97.0,140.0,170.0,230.0]
    for i,time in enumerate(times):
        render_frame(time,meta,cues,bg).save(sample_dir/f'{i+1:02d}-{time:.3f}.png')
    sheet=Image.new('RGB',(1920,1620),BG)
    for i,time in enumerate(times[:6]):
        thumb=render_frame(time,meta,cues,bg).resize((960,540),Image.Resampling.LANCZOS)
        sheet.paste(thumb,(i%2*960,i//2*540))
    sheet.save(sample_dir/'chapters-contact.jpg',quality=95)
    print(json.dumps({'samples':str(sample_dir),'duration':meta['duration'],'chapterStarts':[x['start'] for x in meta['chapters']]}),flush=True)
    if args.samples_only:return
    frames=round(meta['duration']*FPS)
    command=['ffmpeg','-hide_banner','-loglevel','warning','-y','-f','rawvideo','-pixel_format','rgb24',
             '-video_size',f'{W}x{H}','-framerate',str(FPS),'-i','pipe:0','-i',str(args.source),
             '-map','0:v:0','-map','1:a:0','-map','1:s:0?','-map_metadata','1','-map_chapters','1',
             '-c:v','libx264','-preset','fast','-crf','21','-maxrate','950k','-bufsize','1800k',
             '-pix_fmt','yuv420p','-threads','4','-c:a','copy','-c:s','copy','-movflags','+faststart',
             '-t',f'{frames/FPS:.9f}','-metadata','title=One Mission Academy — Break and Retest',
             '-metadata','comment=Hypothetical XAUUSD teaching diagrams. Original AI narration retained.',str(args.output)]
    process=subprocess.Popen(command,stdin=subprocess.PIPE)
    try:
        for frame in range(frames):
            process.stdin.write(render_frame(frame/FPS,meta,cues,bg).tobytes())
            if frame%(FPS*30)==0:print(f'Rendered {frame/FPS:.0f}/{frames/FPS:.1f} seconds',flush=True)
        process.stdin.close()
        if process.wait()!=0:raise RuntimeError('ffmpeg failed')
    except BaseException:
        process.kill();raise
    print(json.dumps({'output':str(args.output),'bytes':args.output.stat().st_size,'frames':frames,'duration':frames/FPS}),flush=True)


if __name__=='__main__':main()
