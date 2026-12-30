import math,os
C=500
defs='''<defs>
<linearGradient id="st" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef1f4"/><stop offset=".45" stop-color="#b4bcc5"/><stop offset="1" stop-color="#7d8792"/></linearGradient>
<linearGradient id="st2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d8dde2"/><stop offset=".5" stop-color="#98a2ad"/><stop offset="1" stop-color="#646e79"/></linearGradient>
<linearGradient id="dk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4c555f"/><stop offset="1" stop-color="#1f252b"/></linearGradient>
<linearGradient id="fr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6d655f"/><stop offset="1" stop-color="#3f3935"/></linearGradient>
<linearGradient id="br" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3d58d"/><stop offset="1" stop-color="#b07f2a"/></linearGradient>
<radialGradient id="rd" cx=".38" cy=".32" r=".8"><stop offset="0" stop-color="#f3f5f7"/><stop offset=".55" stop-color="#b9c1c9"/><stop offset="1" stop-color="#7b8590"/></radialGradient>
<radialGradient id="bg" cx=".5" cy=".42" r=".75"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e9ecef"/></radialGradient>
<filter id="sh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="16" stdDeviation="16" flood-color="#1f252b" flood-opacity=".28"/></filter>
<filter id="gr"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .55 -.12"/><feComposite in2="SourceGraphic" operator="in"/><feMerge><feMergeNode in="SourceGraphic"/><feMergeNode/></feMerge></filter>
</defs>'''
def circ(x,y,r,f,s='',e=''): return f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{f}" {s} {e}/>'
def g(t,b,f=True): return f'<g transform="{t}" {"filter=%surl(#sh)%s"%(chr(34),chr(34)) if f else ""}>{b}</g>'
def ring(n,R,r,f,off=0): return ''.join(circ(C+R*math.cos(2*math.pi*i/n+off),C+R*math.sin(2*math.pi*i/n+off),r,f) for i in range(n))
E='stroke="#4a535d" stroke-width="3"'
def arcs(R,r,a0,a1):
    p=lambda q,a:(q*math.cos(math.radians(a)),q*math.sin(math.radians(a)))
    a,b,c,d=p(R,a0),p(R,a1),p(r,a1),p(r,a0); L=1 if a1-a0>180 else 0
    return f'M{a[0]:.1f} {a[1]:.1f}A{R} {R} 0 {L} 1 {b[0]:.1f} {b[1]:.1f}L{c[0]:.1f} {c[1]:.1f}A{r} {r} 0 {L} 0 {d[0]:.1f} {d[1]:.1f}Z'
def pad(w,h,ears=True,slot=1,wear=True):
    x=w/2
    plate=f'<path d="M{-x} {h*.32} Q{-x} {-h*.42} {-x*.72} {-h*.5} Q0 {-h*.74} {x*.72} {-h*.5} Q{x} {-h*.42} {x} {h*.32} Q{x*.9} {h*.5} {x*.7} {h*.44} Q0 {h*.2} {-x*.7} {h*.44} Q{-x*.9} {h*.5} {-x} {h*.32}Z" fill="url(#st2)" {E}/>'
    e=''.join(f'<rect x="{s*x-(0 if s>0 else 34)}" y="{-h*.16}" width="34" height="{h*.3}" rx="6" fill="url(#st2)" {E}/>' for s in(-1,1)) if ears else ''
    fr=f'<path transform="scale(.86 .82) translate(0,-2)" d="M{-x} {h*.3} Q{-x} {-h*.42} {-x*.72} {-h*.5} Q0 {-h*.74} {x*.72} {-h*.5} Q{x} {-h*.42} {x} {h*.3} Q{x*.9} {h*.46} {x*.7} {h*.4} Q0 {h*.18} {-x*.7} {h*.4} Q{-x*.9} {h*.46} {-x} {h*.3}Z" fill="url(#fr)" filter="url(#gr)"/>'
    sl=''.join(f'<rect x="{(i-(slot-1)/2)*w*.3-5}" y="{-h*.5}" width="10" height="{h*.72}" rx="4" fill="#24201d"/>' for i in range(slot))
    we=f'<path d="M{x*.62} {-h*.5} q18 -40 44 -26" fill="none" stroke="#98a2ad" stroke-width="10" stroke-linecap="round"/>' if wear else ''
    return e+we+plate+fr+sl
def rotor(R,vent,holes):
    b=circ(C,C+ (22 if vent else 12),R,'#59636d')
    if vent: b+=''.join(f'<line x1="{C+(R-8)*math.cos(a):.1f}" y1="{C+22+(R-8)*math.sin(a):.1f}" x2="{C+R*math.cos(a):.1f}" y2="{C+22+R*math.sin(a):.1f}" stroke="#2b3238" stroke-width="7"/>' for a in [math.pi*i/40 for i in range(41)])
    b+=circ(C,C,R,'url(#rd)',E)
    b+=''.join(circ(C,C,q,'none','stroke="#ffffff" stroke-opacity=".35" stroke-width="2"') for q in range(int(R*.56),int(R-6),14))
    if holes:
        for k,q in enumerate((.66,.77,.88)): b+=ring(18,R*q,8,'#444d56',k*.12)
    b+=circ(C,C,R*.5,'url(#dk)')+circ(C,C-6,R*.47,'url(#st)',E)
    b+=ring(5,R*.31,R*.052,'#2b3238',-math.pi/2)+circ(C,C-3,R*.17,'#2b3238')+circ(C,C+3,R*.155,'#eef1f4')
    return f'<g filter="url(#sh)">{b}</g>'
def sensor(kind):
    cab='M392 560 C300 660 250 780 420 800 S700 820 690 660 S760 500 800 430' if kind==1 else 'M420 610 C420 760 300 800 260 700 S330 480 520 560 S760 720 800 560'
    o=f'<path d="{cab}" fill="none" stroke="#14181c" stroke-width="30" stroke-linecap="round"/><path d="{cab}" fill="none" stroke="#4c555f" stroke-width="8" stroke-linecap="round" transform="translate(-5,-6)"/>'
    if kind==1:
        body=f'<rect x="-46" y="-250" width="92" height="190" rx="14" fill="url(#st2)" {E}/><rect x="-36" y="-275" width="72" height="34" rx="8" fill="#2b3238"/><rect x="-50" y="-150" width="100" height="12" fill="#1f252b"/><path d="M-70 -62 H120 Q160 -62 160 -20 T120 22 H-70 Q-84 22 -84 6 V-46 Q-84 -62 -70 -62Z" fill="url(#dk)" {E}/><circle cx="108" cy="-20" r="25" fill="url(#br)"/><circle cx="108" cy="-20" r="14" fill="#f4f5f7"/><rect x="-44" y="18" width="88" height="96" rx="18" fill="url(#dk)"/><rect x="-26" y="106" width="52" height="60" rx="14" fill="#14181c"/>'
        o+=f'<g transform="translate(452,455) rotate(28)">{body}</g>'
        con=f'<rect x="-52" y="-96" width="104" height="130" rx="16" fill="url(#dk)" {E}/><rect x="-36" y="-122" width="72" height="34" rx="6" fill="#59636d"/><rect x="-16" y="-70" width="32" height="54" rx="6" fill="#7d8792"/>'
        o+=f'<g transform="translate(808,380) rotate(18)">{con}</g>'
    else:
        body=f'<path d="M-60 60 V-120 Q-60 -170 0 -170 T60 -120 V60Z" fill="url(#dk)" {E}/><rect x="-38" y="-262" width="76" height="100" rx="12" fill="url(#st2)" {E}/><rect x="-42" y="-206" width="84" height="12" fill="#1f252b"/><path d="M-54 -70 H-150 Q-182 -70 -182 -38 T-150 -6 H-54Z" fill="url(#dk)" {E}/><circle cx="-140" cy="-38" r="24" fill="url(#br)"/><circle cx="-140" cy="-38" r="13" fill="#f4f5f7"/><rect x="-28" y="54" width="56" height="70" rx="14" fill="#14181c"/>'
        o+=f'<g transform="translate(420,500)">{body}</g>'
        con=f'<ellipse cx="0" cy="-20" rx="62" ry="74" fill="url(#dk)" {E}/><ellipse cx="0" cy="-34" rx="40" ry="46" fill="#7d8792"/><circle cx="-15" cy="-34" r="8" fill="url(#br)"/><circle cx="15" cy="-34" r="8" fill="url(#br)"/>'
        o+=f'<g transform="translate(804,500)">{con}</g>'
    return f'<g filter="url(#sh)">{o}</g>'
def hexn(x,y,r,rot=0):
    pts=' '.join(f'{x+r*math.cos(math.radians(60*i+rot)):.1f},{y+r*math.sin(math.radians(60*i+rot)):.1f}' for i in range(6))
    return f'<g filter="url(#sh)"><polygon points="{pts}" fill="url(#st)" {E}/>{circ(x,y,r*.74,"url(#rd)")}{circ(x,y,r*.48,"#2b3238")}{circ(x,y,r*.4,"#59636d")}</g>'
def stud(x,y,rot):
    t=''.join(f'<line x1="-24" y1="{k}" x2="24" y2="{k+7}" stroke="#59636d" stroke-width="4"/>' for k in range(-140,40,13))
    return g(f'translate({x},{y}) rotate({rot})',f'<rect x="-24" y="-150" width="48" height="250" rx="8" fill="url(#st)" {E}/>{t}<rect x="-31" y="48" width="62" height="54" fill="url(#st2)" {E}/><rect x="-50" y="100" width="100" height="28" rx="8" fill="url(#st)" {E}/>')
def clip(x,y,r,sx=1):
    return g(f'translate({x},{y}) rotate({r}) scale({sx},1)',f'<path d="M-80 -60 H-30 V20 H50 V-60 H90 V-30 H74 V62 H-54 V-30 H-80Z" fill="url(#st)" {E}/><path d="M-30 20 H50" stroke="#fff" stroke-opacity=".6" stroke-width="4"/>')
def pin(x,y,r):
    return g(f'translate({x},{y}) rotate({r})',f'<rect x="-17" y="-120" width="34" height="200" rx="10" fill="url(#st)" {E}/><path d="M-30 30 h60 v16 h-60z M-34 54 h68 v16 h-68z M-30 78 h60 v16 h-60z" fill="#1f252b"/><rect x="-23" y="94" width="46" height="34" rx="5" fill="url(#st2)" {E}/>')
def shoe(tr):
    b=f'<path d="{arcs(300,262,-68,68)}" fill="url(#st2)" {E}/><path d="{arcs(326,300,-60,60)}" fill="url(#fr)" filter="url(#gr)"/><path d="{arcs(270,196,-64,64)}" fill="url(#st)" {E}/>'
    b+=''.join(circ(232*math.cos(math.radians(a)),232*math.sin(math.radians(a)),q,'#3a434c') for a,q in((-46,13),(-20,9),(0,16),(20,9),(46,13)))
    return g(tr,b)
P={}
P['mw-0962r-wheel-speed-sensor']=sensor(1)
P['mw-1962f-front-wheel-speed-sensor']=sensor(2)
P['mw-1140f-front-brake-pad-set']=g('translate(500,335) rotate(-5)',pad(560,270,slot=1))+g('translate(500,680) rotate(4)',pad(560,270,slot=1))
P['mw-1141r-rear-brake-pad-set']=g('translate(500,350) rotate(-4)',pad(420,210,slot=0,wear=False))+g('translate(500,660) rotate(4)',pad(420,210,slot=0,wear=False))
P['mw-2140f-front-brake-pad-set-cinder-pass']=g('translate(440,335) rotate(-14)',pad(600,230,slot=2,wear=False))+g('translate(560,680) rotate(-14)',pad(600,230,slot=2,wear=False))
P['mw-1152f-front-brake-rotor']=rotor(355,True,True)
P['mw-1153r-rear-brake-rotor']=rotor(300,False,False)
cal=f'<path d="M-300 -150 Q-290 -230 -200 -240 H190 Q290 -230 300 -150 L316 60 Q320 120 262 124 H210 Q190 40 0 40 T-210 124 H-262 Q-320 120 -316 60Z" fill="url(#st)" {E}/><path d="M-236 -170 H236" stroke="#fff" stroke-opacity=".5" stroke-width="8"/><circle cx="-96" cy="-86" r="84" fill="url(#st2)" {E}/><circle cx="-96" cy="-86" r="60" fill="url(#rd)" {E}/><circle cx="104" cy="-86" r="84" fill="url(#st2)" {E}/><circle cx="104" cy="-86" r="60" fill="url(#rd)" {E}/>'
cal+=''.join(f'<rect x="{s*352-44}" y="-60" width="88" height="110" rx="20" fill="url(#st2)" {E}/><circle cx="{s*352}" cy="-5" r="24" fill="#2b3238"/><rect x="{s*262-18}" y="120" width="36" height="120" rx="8" fill="url(#st)" {E}/><rect x="{s*262-25}" y="124" width="50" height="50" rx="8" fill="#1f252b"/>' for s in(-1,1))
cal+=f'<g transform="translate(-226,-236) rotate(-20)"><rect x="-13" y="-56" width="26" height="60" rx="5" fill="url(#br)"/><rect x="-20" y="-24" width="40" height="22" fill="url(#br)" stroke="#8a6420" stroke-width="2"/><rect x="-16" y="-80" width="32" height="30" rx="8" fill="#1f252b"/></g>'
P['mw-1164l-front-brake-caliper-left']=g('translate(500,520) rotate(-6)',cal)
h='M250 330 C250 700 420 780 500 560 S720 260 750 640'
P['mw-1175f-front-brake-hose']=f'<g filter="url(#sh)"><path d="{h}" fill="none" stroke="#14181c" stroke-width="44" stroke-linecap="round"/><path d="{h}" fill="none" stroke="#5b656f" stroke-width="9" transform="translate(-9,-3)"/><g transform="translate(250,300)"><rect x="-34" y="-30" width="68" height="90" rx="8" fill="url(#st2)" {E}/><rect x="-44" y="-66" width="88" height="44" rx="6" fill="url(#st)" {E}/><rect x="-22" y="-120" width="44" height="60" rx="6" fill="url(#br)"/></g><g transform="translate(752,660)"><rect x="-34" y="-50" width="68" height="90" rx="8" fill="url(#st2)" {E}/><circle cx="0" cy="84" r="60" fill="url(#st)" {E}/><circle cx="0" cy="84" r="30" fill="url(#br)"/><circle cx="0" cy="84" r="20" fill="#f4f5f7"/></g><g transform="translate(503,552) rotate(20)"><rect x="-42" y="-34" width="84" height="68" rx="10" fill="url(#st2)" {E}/><path d="M42 -20 h60 v40 h-60z" fill="url(#st)" {E}/><circle cx="78" cy="0" r="11" fill="#2b3238"/></g></g>'
P['mw-1186k-brake-pad-hardware-kit']=clip(270,290,0)+clip(500,290,0)+clip(270,480,0,-1)+clip(500,480,0,-1)+pin(730,370,8)+pin(850,370,8)+''.join(f'<g filter="url(#sh)"><path d="M{x} 740 q35 -110 70 0 t70 0 t70 0" fill="none" stroke="url(#st2)" stroke-width="17" stroke-linecap="round"/></g>' for x in(170,440))+''.join(g(f'translate({x},740)',f'<rect x="-22" y="-52" width="44" height="104" rx="12" fill="url(#dk)"/>') for x in(740,820))
P['mw-0983s-wheel-stud-and-nut-set']=''.join(stud(180+i*160,360,0) for i in range(5))+''.join(hexn(180+i*160,690,66,0) for i in range(5))
sx=''.join(g(f'translate({C+232*math.cos(a):.1f},{C+232*math.sin(a):.1f})',f'<circle r="32" fill="url(#st)" {E}/><circle r="20" fill="#59636d"/><circle r="14" cx="-3" cy="-4" fill="url(#rd)"/>') for a in[-math.pi/2+2*math.pi*i/5 for i in range(5)])
P['mw-0971f-front-wheel-hub-bearing']=f'<g filter="url(#sh)">'+ring(4,330,58,'url(#st2)',math.pi/4)+ring(4,335,22,'#2b3238',math.pi/4)+circ(C,C,322,'url(#st2)',E)+circ(C,C,300,'url(#rd)',E)+'</g>'+sx+f'<g filter="url(#sh)">{circ(C,C,148,"url(#st)",E)}{circ(C,C,112,"url(#dk)")}{circ(C,C,80,"url(#rd)",E)}{ring(26,68,7,"#4a535d")}{circ(C,C,56,"#23292f")}</g>'
P['mw-1197p-parking-brake-shoe-set']=shoe('translate(520,500)')+shoe('translate(480,500) scale(-1,1)')+''.join(f'<g filter="url(#sh)"><path d="M405 {y}'+''.join(f' q9 {-26 if i%2 else 26} 18 0' for i in range(10))+f'" fill="none" stroke="url(#st2)" stroke-width="9"/><path d="M340 {y} H405 M585 {y} H660" stroke="#7d8792" stroke-width="9" stroke-linecap="round"/></g>' for y in(330,670))
os.makedirs('svg',exist_ok=True)
for k,v in P.items(): open(f'svg/{k}.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000">{defs}<rect width="1000" height="1000" fill="url(#bg)"/>{v}</svg>')
