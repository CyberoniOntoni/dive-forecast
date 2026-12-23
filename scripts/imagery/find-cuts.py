"""
Finds narrow cuts through each atoll's rim on the project's own Sentinel-2 tiles (scripts/imagery/sentinel2.py, zoom
14, about 9.5 m a pixel), for the hand-traced list in data/sources/hand-traced-gaps.json. A cut is deep (dark in the
green band) water under 510 m wide that joins the ocean to the lagoon; its width is read at the narrowest point of the
widest way through. Prints candidates only and changes nothing: each must be checked by eye on imagery before it goes in
the list (dead ends, shallow shelves and the inside of a gap already listed also come up).

  pip install numpy scipy pillow
  python3 scripts/imagery/find-cuts.py <tiles dir> <way id> [threshold]

<tiles dir> holds 14/{x}/{y}.webp. The threshold is how much brighter than the open sea still counts as deep: 45 is
strict, 65 finds shallower cuts, 85 finds cuts of about 80 m. Below about 70 m it finds nothing. The four
outlines without catalog sites (flowRims) have no tiles. Needs about 4 GB for the largest atolls, so run few at once.
"""
import json,math,os,sys
import numpy as np
from PIL import Image,ImageDraw
from scipy import ndimage as nd
R=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','data','');T=os.path.join(sys.argv[1],'14','')
Z=2**14*256
def px(lat,lon):
    la=math.radians(lat);return (lon+180)/360*Z,(1-math.asinh(math.tan(la))/math.pi)/2*Z
def ll(x,y): return math.degrees(math.atan(math.sinh(math.pi*(1-2*y/Z)))),x/Z*360-180
way=sys.argv[2]
ring=json.load(open(R+'rims.json'))['rims'][way]
P=[px(*p) for p in ring];pad=250
x0=int(min(p[0] for p in P))-pad;x1=int(max(p[0] for p in P))+pad;y0=int(min(p[1] for p in P))-pad;y1=int(max(p[1] for p in P))+pad
W,H=x1-x0,y1-y0
im=Image.new('RGBA',(W,H))
for tx in range(x0//256,x1//256+1):
    for ty in range(y0//256,y1//256+1):
        f=f'{T}{tx}/{ty}.webp'
        if os.path.exists(f): im.paste(Image.open(f).convert('RGBA'),(tx*256-x0,ty*256-y0))
a=np.asarray(im).astype(np.float32);valid=a[...,3]>200
mpp=156543.034*math.cos(math.radians(ring[0][0]))/2**14
m=Image.new('L',(W,H));ImageDraw.Draw(m).polygon([(p[0]-x0,p[1]-y0) for p in P],fill=1);inside=np.asarray(m)>0
sd=np.where(inside,nd.distance_transform_edt(inside),-nd.distance_transform_edt(~inside))*mpp  # + inside
Tg=float(sys.argv[3]) if len(sys.argv)>3 else 45
g=nd.gaussian_filter(a[...,1],.7 if Tg<80 else .35)
sea=valid&(sd<-600);dg=np.median(g[sea])
deep=((g-dg)<Tg)&valid; deep|=~valid&(sd<-300)
if Tg<80: deep=nd.binary_opening(deep,iterations=1)
d=nd.distance_transform_edt(deep)*mpp
Rr=255.
core=d>Rr; wide=deep&(nd.distance_transform_edt(~core)*mpp<=Rr)
band=(np.abs(sd)<1800)
ocean=wide&(sd<400)&(sd>-3000); lag=wide&(sd>150)
# ocean water proper: wide water connected outside without going far inside
ol,n=nd.label(wide&(sd<350));big=set(np.unique(ol[sd<-800]))-{0};ocean=np.isin(ol,list(big))
lagw=wide&(sd>350)&~ocean
neck=deep&~wide
nl,n=nd.label(neck,np.ones((3,3)))
do=nd.binary_dilation(ocean,iterations=2)&neck; dl=nd.binary_dilation(lagw,iterations=2)&neck
both=(set(np.unique(nl[do]))&set(np.unique(nl[dl])))-{0}
out=[]
for k in both:
    sl=nd.find_objects(nl)[k-1];sl=tuple(slice(max(0,s.start-3),s.stop+3) for s in sl)
    N=nl[sl]==k;D=np.where(N,d[sl],0);O=do[sl]&N;L=dl[sl]&N
    oc,c=nd.label(nd.binary_dilation(O,iterations=3)&N,np.ones((3,3)))
    for i in range(1,c+1):
        piece=oc==i
        best=None
        for t in np.arange(12,260,4.):
            lab,_=nd.label((D>=t),np.ones((3,3)))
            # allow the piece / lagoon contact at any width: use dilated contacts
            A=set(np.unique(lab[nd.binary_dilation(piece,iterations=int(t/mpp)+3)]))-{0}
            B=set(np.unique(lab[nd.binary_dilation(L,iterations=int(t/mpp)+3)]))-{0}
            if A&B: best=(t,list(A&B)[0],lab)
            else: break
        if not best: continue
        t,_,lab=best
        # throat: the pixel whose removal cuts: narrowest ridge pixels at this level
        cand=np.isin(lab,list(A&B) if A&B else [best[1]])&(D<t+6)&(D==nd.maximum_filter(D,5))
        ys,xs=np.nonzero(cand)
        if len(ys)==0: continue
        s=sd[sl][ys,xs];j=np.argmin(np.abs(s)+3*(D[ys,xs]-t))
        la,lo=ll(xs[j]+sl[1].start+x0,ys[j]+sl[0].start+y0)
        out.append((round(2*t),round(la,5),round(lo,5),round(float(s[j]))))
op=[o for o in json.load(open(R+'openings.json'))['openings'] if o['wayId']==way]
res=[]
for w,la,lo,s in sorted(out):
    near=min(((math.hypot((o['lat']-la)*111.2,(o['lon']-lo)*111.2*math.cos(math.radians(la)))-o['widthM']/2000,o['widthM'],o['reefFlatBridges'],bool(o.get('handTraced'))) for o in op),default=(99,0,0,0))
    res.append(dict(way=way,w=w,lat=la,lon=lo,inside=s,edge=round(near[0],2),nw=near[1],sill=near[2],hand=near[3]))
for r in res: print(json.dumps(r))
