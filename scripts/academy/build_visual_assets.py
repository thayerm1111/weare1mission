#!/usr/bin/env python3
"""Build the Academy's original, code-native 16:9 lesson illustrations.

These are explanatory diagrams, not platform screenshots or trading signals.
Only Python's standard library is required. Run from any directory.
"""
from pathlib import Path
from html import escape

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "public/images/academy/covers"
BLUE, VIOLET, UP, DOWN = "#8edcff", "#b3a6ff", "#79ddc8", "#f1a4b1"


def text(x, y, value, size=24, color="#eaf3ff", weight=500, anchor="start", extra=""):
    return f'<text x="{x}" y="{y}" fill="{color}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" {extra}>{escape(value)}</text>'


def line(x1, y1, x2, y2, color=BLUE, width=3, dash="", opacity=1):
    d = f' stroke-dasharray="{dash}"' if dash else ""
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}" opacity="{opacity}"{d}/>'


def rect(x, y, w, h, fill, radius=16, opacity=1, stroke="none"):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{radius}" fill="{fill}" opacity="{opacity}" stroke="{stroke}"/>'


def pill(x, y, value, color=BLUE, w=None):
    w = w or len(value) * 15 + 38
    return rect(x, y, w, 48, "#14263d", 14, stroke="#29425c") + text(x + 19, y + 32, value, 22, color, 650)


def candle(x, o, h, l, c, width=35, opacity=1):
    color = UP if c < o else DOWN
    return line(x, h, x, l, color, 4, opacity=opacity) + rect(x - width / 2, min(o, c), width, max(abs(c - o), 6), color, 5, opacity)


def candles(items, start=220, step=86, width=35, opacity=1):
    return "".join(candle(start + i * step, *v, width=width, opacity=opacity) for i, v in enumerate(items))


def circle(x, y, r=10, color=BLUE):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="{color}"/>'


def base(slug, num, label, content, detail):
    grid = "".join(line(120, y, 1480, y, "#233348", 1, opacity=.65) for y in [280, 400, 520, 640, 760])
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" role="img" aria-labelledby="title desc">
<title id="title">{escape(label)} — One Mission Academy</title><desc id="desc">{escape(detail)}</desc>
<defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#111e34"/><stop offset="1" stop-color="#080d18"/></linearGradient><radialGradient id="glow"><stop stop-color="#425c9a" stop-opacity=".24"/><stop offset="1" stop-color="#425c9a" stop-opacity="0"/></radialGradient></defs>
<g font-family="Inter, Arial, sans-serif">{rect(0,0,1600,900,'url(#bg)',0)}<ellipse cx="350" cy="170" rx="850" ry="600" fill="url(#glow)"/>
{text(86,96,'ONE MISSION / ACADEMY',23,'#a6b4ca',600,extra='letter-spacing="4"')}{text(1510,103,f'{num:02d}',42,'#8f9bb2',500,'end')}
{text(86,176,label,44,'#edf4ff',650)}{grid}{content}
{text(86,844,'XAUUSD',22,BLUE,650,extra='letter-spacing="3"')}{text(1510,844,'ILLUSTRATED LESSON',19,'#7b8da8',500,'end',extra='letter-spacing="2"')}
</g></svg>'''


def build():
    DEST.mkdir(parents=True, exist_ok=True)
    diagrams = []
    # One enlarged candle: all four OHLC labels sit at their real visual level.
    c = candles([(650,570,690,600),(600,490,630,520)],160,110,45,.35)
    c += candle(710,585,310,725,415,130)
    for y, label, color in [(310,"HIGH",BLUE),(415,"CLOSE",UP),(585,"OPEN",VIOLET),(725,"LOW",BLUE)]:
        c += line(790,y,1100,y,color,2) + circle(790,y,5,color) + text(1135,y+10,label,27,color,650)
    c += text(575,780,'ONE CANDLE. FOUR PRICES.',22,'#9daec6',600)
    diagrams.append(('gold-foundations',1,'Read the candle.',c,'A large bullish candlestick with accurate open, high, low and close labels.'))

    pts=[(650,590,680,610),(610,520,635,550),(550,535,615,590),(590,455,610,480),(480,385,500,410),(410,400,470,450),(450,325,470,350),(350,250,370,275),(275,260,340,315)]
    c = candles(pts,185,116,43)
    c += '<path d="M185 665L301 520L417 615L649 385L765 470L997 250" fill="none" stroke="#8edcff" stroke-width="4" stroke-dasharray="10 10" opacity=".55"/>'
    for x,y,label in [(301,460,'HH'),(417,650,'HL'),(649,325,'HH'),(765,515,'HL'),(997,190,'HH')]:
        c+=pill(x-32,y,label,w=76)
    c += pill(1180,665,'STRUCTURE',VIOLET,w=230)
    diagrams.append(('structure-and-bias',2,'Follow the structure.',c,'Rising price swings with successive higher highs and higher lows.'))

    c=rect(120,320,1360,76,VIOLET,10,.12)+rect(120,645,1360,76,UP,10,.12)
    c+=line(120,345,1480,345,VIOLET,2,'9 9')+line(120,680,1480,680,UP,2,'9 9')
    c+=candles([(625,540,670,570),(570,420,590,450),(450,330,470,370),(370,350,525,490),(490,470,670,640),(640,540,688,580),(580,415,605,450),(450,335,470,375),(375,360,545,500)],190,125,48)
    c+=pill(122,250,'RESISTANCE',VIOLET,w=220)+pill(1210,728,'SUPPORT',UP,w=200)
    diagrams.append(('zones-and-price-action',3,'Read the reaction.',c,'Candles react at two clearly marked support and resistance areas.'))

    c=rect(120,493,1360,66,BLUE,10,.12)+line(120,520,1480,520,BLUE,2,'9 9')
    c+=candles([(690,600,720,640),(640,555,660,590),(590,510,620,550),(550,520,620,590),(590,350,615,385),(385,375,505,475),(475,455,548,510),(510,390,530,415)],175,128,49)
    c+=pill(660,260,'01  BREAK',BLUE,w=205)+pill(935,635,'02  RETEST',VIOLET,w=220)+pill(1120,325,'03  CONFIRM',UP,w=260)
    c+=line(1140,373,1096,415,UP,2)+circle(1096,415,6,UP)
    c+=circle(943,548,15,VIOLET)+line(943,565,943,621,VIOLET,2)
    diagrams.append(('break-and-retest',4,'Wait for the retest.',c,'A break above resistance, a return to test the level, and a bullish confirmation.'))

    c=rect(120,580,1360,115,BLUE,10,.07)+line(120,580,1480,580,BLUE,3,'12 10')
    c+=candles([(310,280,370,350),(350,330,475,440),(440,425,550,515),(515,485,585,560)],200,135,56)
    c+=candle(850,560,528,745,545,70)+candle(1040,545,425,570,450,70)+candle(1230,450,350,465,380,70)
    c+=pill(125,600,'PRIOR LOW',BLUE,w=220)+pill(775,770,'SWEEP',DOWN,w=155)+pill(990,622,'RECLAIM',UP,w=215)
    c+=circle(850,745,11,DOWN)+line(850,755,850,770,DOWN,2)
    c+=line(990,640,885,545,UP,2)+circle(885,545,6,UP)
    diagrams.append(('liquidity-and-shifts',5,'Watch the reclaim.',c,'Price moves below a prior low, then closes back above the level.'))

    c=rect(390,395,830,140,BLUE,12,.12)+line(390,395,1220,395,BLUE,2,'10 10')+line(390,535,1220,535,BLUE,2,'10 10')
    c+=candle(410,660,535,720,590,112)+candle(800,590,330,645,355,112)+candle(1190,355,240,395,275,112)
    c+=pill(677,438,'FAIR VALUE GAP',BLUE,w=300)
    c+=text(410,785,'01',26,'#9aacc6',600,'middle')+text(800,785,'02',26,'#9aacc6',600,'middle')+text(1190,785,'03',26,'#9aacc6',600,'middle')
    diagrams.append(('fvg-and-order-blocks',6,'See the imbalance.',c,'Three candles with the gap marked precisely between the first candle high and third candle low.'))

    c=rect(140,245,1320,500,'#101a2b',24,stroke='#2a3d56')+rect(140,245,1320,68,'#17243a',24)
    c+=text(180,289,'XAUUSD',26,BLUE,650)+text(1220,289,'1H    15m    5m',22,'#b3c1d5',600)
    c+=rect(198,535,1190,56,VIOLET,9,.14)+line(198,563,1388,563,VIOLET,2,'9 9')
    c+=candles([(675,610,698,632),(632,560,650,589),(589,510,615,540),(540,525,598,580),(580,450,590,477),(477,390,500,415),(415,405,485,465),(465,340,485,370)],270,133,40)
    c+=pill(1085,655,'MAP  ·  PLAN  ·  REVIEW',BLUE,w=350)
    diagrams.append(('tradingview-workflow',7,'Build your chart workflow.',c,'An original diagram of a clean analysis workspace with timeframe choices and a single price zone.'))

    c=rect(140,250,890,515,'#101a2b',24,stroke='#2a3d56')+rect(1080,250,385,515,'#121e32',24,stroke='#2a3d56')
    c+=rect(535,330,420,230,UP,8,.10)+rect(535,560,420,115,DOWN,8,.10)
    for y,label,col in [(330,'TARGET  2,663',UP),(560,'ENTRY   2,653',BLUE),(675,'STOP     2,648',DOWN)]:
        c+=line(180,y,990,y,col,2,'10 8')+text(990,y-16,label,22,col,650,'end')
    c+=candles([(690,640,705,655),(655,605,670,625),(625,590,645,610),(610,540,625,560)],220,95,36)
    c+=text(1120,315,'THE PLAN',24,'#b0bfd5',650)+text(1120,418,'2 : 1',76,BLUE,600)+text(1120,466,'PLANNED DISTANCE',20,'#9eafc6',500)
    c+=line(1120,505,1420,505,'#34465e',2)+text(1120,552,'Check the size.',25,'#d7e3f5',500)+text(1120,603,'Confirm the orders.',25,'#d7e3f5',500)+text(1120,654,'Review the result.',25,'#d7e3f5',500)+text(1120,722,'DEMO WORKFLOW',19,VIOLET,650)
    diagrams.append(('tradelocker-execution',8,'Execute the plan.',c,'An illustrative entry, stop and target plan beside a short demo execution checklist.'))

    for slug,num,label,content,detail in diagrams:
        (DEST/f'{slug}.svg').write_text(base(slug,num,label,content,detail))
        print(DEST/f'{slug}.svg')


if __name__ == '__main__':
    build()
