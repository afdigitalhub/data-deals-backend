# Sculpts TEMPO's body: smooth solids blended together, cut into panels, with soft contact shadows baked in.
import numpy as np, struct, sys
from skimage.measure import marching_cubes
import fast_simplification as fs
L=lambda *a:np.sqrt(sum(x*x for x in a))
def ell(p,c,r):
    q=[(p[i]-c[i])/r[i] for i in range(3)]; k0=L(*q); k1=L(*[q[i]/r[i] for i in range(3)]); return k0*(k0-1)/np.maximum(k1,1e-6)
def cone(p,a,b,r1,r2):
    a=np.array(a,float);b=np.array(b,float);ba=b-a;h=np.clip(sum((p[i]-a[i])*ba[i] for i in range(3))/ba.dot(ba),0,1)
    return L(*[p[i]-a[i]-ba[i]*h for i in range(3)])-(r1+(r2-r1)*h)
def box(p,c,b,r):
    q=[np.abs(p[i]-c[i])-b[i]+r for i in range(3)]; return L(*[np.maximum(x,0) for x in q])+np.minimum(np.maximum(q[0],np.maximum(q[1],q[2])),0)-r
def cyl(p,c,r,h,ax,rd=.01):
    o=[i for i in range(3) if i!=ax]; d=L(p[o[0]]-c[o[0]],p[o[1]]-c[o[1]])-r+rd; e=np.abs(p[ax]-c[ax])-h+rd; return np.minimum(np.maximum(d,e),0)+L(np.maximum(d,0),np.maximum(e,0))-rd
def U(a,b,k): h=np.clip(.5+.5*(b-a)/k,0,1); return b+(a-b)*h-k*h*(1-h)
def I(a,b,k=.012): return -U(-a,-b,k)
def C(a,b,k=.012): return I(a,-b,k)   # a without b
mx=lambda p:[np.abs(p[0]),p[1],p[2]]
# ---------- parts, all in the rig's own units
def headfull(p):
    d=ell(p,(0,.07,-.035),(.335,.40,.405)); d=U(d,ell(p,(0,-.17,.05),(.235,.265,.27)),.16); d=U(d,ell(p,(0,.0,.14),(.29,.34,.255)),.1); q=mx(p); return U(d,ell(q,(.18,-.1,.1),(.14,.16,.17)),.1)
def visorvol(p): return U(ell(p,(0,.015,.47),(.34,.385,.43)),ell(p,(0,-.2,.38),(.23,.27,.36)),.1)
def visor(p): return I(headfull(p)+.004,visorvol(p)+.008,.016)
def helmet(p):
    d=C(headfull(p),visorvol(p)-.006,.016); q=mx(p)
    d=C(d,cyl(q,(.35,-.01,-.06),.108,.055,0),.012)          # ear seat
    return C(d,np.maximum(np.abs(p[2]+.10+.10*p[1])-.0045,-.02-headfull(p)),.006)  # seam over the top of the head
def ears(p):
    q=mx(p); d=cyl(q,(.315,-.01,-.06),.092,.03,0,.012); d=C(d,cyl(q,(.35,-.01,-.06),.06,.016,0,.006),.006); return np.minimum(d,cyl(q,(.325,-.01,-.06),.034,.018,0,.008))
def neck(p):
    d=cone(p,(0,-.3,-.03),(0,.34,-.02),.125,.118); d=d+.0055*np.cos(p[1]*92); q=mx(p); d=np.minimum(d,cone(q,(.155,-.22,.03),(.1,.27,.06),.026,.02)); return np.minimum(d,cone(q,(.12,-.24,-.13),(.09,.25,-.1),.03,.024))
def chestfull(p):
    q=mx(p); d=ell(p,(0,.36,-.03),(.60,.50,.315)); d=U(d,ell(q,(.27,.46,.12),(.335,.235,.20)),.09); d=U(d,ell(q,(.40,.30,-.06),(.26,.42,.24)),.14); d=U(d,cone(q,(.10,.90,-.06),(.68,.63,-.04),.10,.135),.13); return U(d,ell(p,(0,.03,-.01),(.40,.34,.25)),.15)
def chest(p):
    q=mx(p); f=chestfull(p); d=C(f,ell(q,(.90,.50,0),(.235,.27,.255)),.03)   # room for the shoulder
    d=C(d,cyl(p,(0,.98,-.03),.17,.14,1,.03),.03)
    low=p[1]+.02-.20*q[0]**2*1.2+.05*np.exp(-(q[0]/.16)**2); d=I(d,-low,.03)
    sh=-.026-f
    line=np.maximum(np.abs(p[0])-.0062,-p[2]); pec=np.maximum(np.abs(p[1]-(.285-.17*q[0]+.42*q[0]**2))-.0066,-(p[2]-.02)); arm=np.maximum(np.abs(q[0]-(.55+.10*(p[1]-.45)))-.0066,.20-p[1]); col=np.maximum(np.abs(p[1]-(.735-.30*q[0]))-.0066,-(p[2]-.0))
    for g in (line,pec,arm,col): d=C(d,np.maximum(g,sh),.007)
    return d
def core(p):   # dark flexible waist
    d=ell(p,(0,-.45,-.02),(.325,.72,.215)); d=d+.007*np.cos(p[1]*78); return np.maximum(d,np.maximum(p[1]-.1,-1.05-p[1]))
def abs_(p):
    q=mx(p); out=None
    for y,h,w in ((-.165,.088,.335),(-.368,.088,.318),(-.571,.088,.312),(-.774,.086,.325)):
        sh=ell(p,(0,-.5,-.0),(w+.075,1.15,.275)); yy=p[1]-(y+.16*q[0]**2*1.5); d=I(I(sh,-(sh+.05),.01),np.abs(yy)-h+.0,.03); d=I(d,-(p[2]-.0+.35*(q[0]-.2)),.03); d=C(d,np.abs(p[0])-.0045,.008); out=d if out is None else np.minimum(out,d)
    return out
def pelvis(p):
    q=mx(p); d=ell(p,(0,-1.2,-.02),(.43,.24,.27)); d=U(d,ell(q,(.25,-1.36,0),(.24,.27,.25)),.12); d=I(d,(p[1]+1.02-.25*q[0]**2),.03); d=C(d,np.maximum(np.abs(p[1]+1.27-.5*q[0])-.005,-(p[2])),.007); return C(d,ell(q,(.36,-1.72,0),(.26,.33,.28)),.03)
def thighs(p):
    q=mx(p); d=cone(q,(.325,-1.62,0),(.30,-2.9,0),.215,.17); return U(d,ell(q,(.35,-1.9,.02),(.225,.5,.225)),.1)
def shoulder(p):   # local: joint at origin, arm hangs down
    d=ell(p,(0,.0,0),(.212,.225,.22)); d=U(d,ell(p,(.02,-.13,0),(.165,.235,.18)),.1); d=C(d,np.maximum(np.abs(p[1]+.13+.35*p[0])-.0045,-.03-d),.007); return I(d,-(p[1]+.305),.02)
def upper(p):
    d=cone(p,(0,-.2,0),(0,-.70,0),.118,.088); d=U(d,ell(p,(0,-.46,.045),(.105,.20,.105)),.06); d=U(d,ell(p,(0,-.44,-.05),(.10,.22,.095)),.06); d=I(I(d,-(p[1]+.70),.02),(p[1]+.325),.02); return C(d,np.maximum(np.abs(p[0])-.004,-p[2]+.0),.007)
def elbow(p):   # local to the elbow
    d=cyl(p,(0,0,0),.092,.098,0,.02); d=C(d,cyl([np.abs(p[0]),p[1],p[2]],(.11,0,0),.055,.022,0,.008),.008); d=np.minimum(d,cone(p,(0,.13,0),(0,-.13,0),.062,.062)); return np.minimum(d,cyl([np.abs(p[0]),p[1],p[2]],(.085,0,0),.03,.015,0,.006))
def fore(p):
    d=cone(p,(0,-.13,0),(0,-.60,0),.098,.064); d=U(d,ell(p,(0,-.25,.01),(.115,.20,.112)),.07); d=I(I(d,(p[1]+.085),.02),-(p[1]+.615),.014); d=C(d,np.maximum(np.abs(p[1]+.50)-.004,-.02-d),.006); return C(d,np.maximum(np.abs(p[0])-.0038,np.maximum(-p[2],-.48-p[1])),.006)
def wrist(p): d=cone(p,(0,.10,0),(0,-.04,0),.046,.044); return d+.004*np.cos(p[1]*120)
def palm(p):
    d=box(p,(0,-.135,0),(.088,.098,.032),.03); d=U(d,ell(p,(0,-.06,0),(.06,.07,.038)),.05); d=U(d,ell(p,(-.055,-.11,.02),(.05,.075,.034)),.04); return C(d,np.maximum(np.abs(p[1]+.075)-.003,-.012-d),.005)
PARTS={ # name:(fn,lo,hi,voxel,tris,material 0 shell 1 joint 2 glass)
 'helmet':(helmet,(-.45,-.52,-.52),(.45,.55,.5),.0068,10000,0),'visor':(visor,(-.42,-.5,-.1),(.42,.5,.5),.0068,5600,2),'ears':(ears,(-.45,-.15,-.2),(.45,.13,.1),.0062,2600,1),'neck':(neck,(-.25,-.34,-.24),(.25,.36,.2),.0072,4200,1),
 'chest':(chest,(-.98,-.3,-.5),(.98,1.1,.5),.0068,22000,0),'core':(core,(-.36,-1.28,-.3),(.36,.14,.26),.0095,4200,1),'abs':(abs_,(-.42,-1.05,-.06),(.42,-.04,.34),.0078,8000,0),'pelvis':(pelvis,(-.6,-1.75,-.4),(.6,-.9,.4),.0092,5200,0),'thighs':(thighs,(-.65,-2.95,-.34),(.65,-1.35,.36),.014,2600,0),
 'shoulder':(shoulder,(-.3,-.4,-.3),(.3,.3,.3),.0072,3800,0),'upper':(upper,(-.18,-.76,-.2),(.18,-.26,.2),.0062,3600,0),'elbow':(elbow,(-.15,-.22,-.15),(.15,.22,.15),.0058,2600,1),'fore':(fore,(-.16,-.68,-.16),(.16,-.02,.16),.0058,4200,0),'wrist':(wrist,(-.08,-.1,-.08),(.08,.16,.08),.0052,1200,1),'palm':(palm,(-.15,-.28,-.09),(.15,.04,.09),.0048,2600,0)}
NEAR={'helmet':['visor','ears'],'visor':['helmet'],'chest':['neck2'],'abs':['core'],'core':['abs','chest'],'pelvis':['core','thighs'],'thighs':['pelvis']}
def neck2(p): return neck([p[0],p[1]-1.13,p[2]])
FN={k:v[0] for k,v in PARTS.items()}; FN['neck2']=neck2
out=b'';meta=[]
for name,(fn,lo,hi,v,tris,mat) in PARTS.items():
    ax=[np.arange(lo[i],hi[i]+v,v,dtype=np.float32) for i in range(3)]; g=np.meshgrid(*ax,indexing='ij'); d=fn(g).astype(np.float32); vt,f,_,_=marching_cubes(d,0,spacing=(v,v,v)); vt=vt+np.array(lo)
    f=f[:,::-1] if False else f
    vt,f=fs.simplify(vt.astype(np.float32),f.astype(np.int32),target_count=min(tris,len(f)-10),agg=3) if len(f)>tris else (vt,f)
    P=[vt[:,i].astype(np.float64) for i in range(3)]; e=.0022
    for _ in range(3):   # back on to the exact surface
        gr=np.stack([(fn([P[j]+(e if j==i else 0) for j in range(3)])-fn([P[j]-(e if j==i else 0) for j in range(3)]))/(2*e) for i in range(3)],1); ln=np.maximum(np.linalg.norm(gr,axis=1,keepdims=True),1e-6); n=gr/ln; s=np.clip(fn(P)/ln[:,0],-v*.5,v*.5); P=[P[i]-n[:,i]*s for i in range(3)]
    gr=np.stack([(fn([P[j]+(e if j==i else 0) for j in range(3)])-fn([P[j]-(e if j==i else 0) for j in range(3)]))/(2*e) for i in range(3)],1); n=gr/np.maximum(np.linalg.norm(gr,axis=1,keepdims=True),1e-6)
    pos=np.stack(P,1); ao=np.ones(len(pos)); near=[fn]+[FN[k] for k in NEAR.get(name,[])]
    for dist,w in ((.012,.35),(.03,.3),(.07,.3),(.14,.25)):
        q=[pos[:,i]+n[:,i]*dist for i in range(3)]; m=np.min([k(q) for k in near],0); ao-=w*np.clip(1-m/dist,0,1)
    ao=np.clip(ao,.06,1)
    # make sure triangles face outwards
    a,b,c=pos[f[:,0]],pos[f[:,1]],pos[f[:,2]]; fl=(np.cross(b-a,c-a)*(n[f[:,0]]+n[f[:,1]]+n[f[:,2]])).sum(1)<0; f=f.copy(); f[fl]=f[fl][:,::-1]
    c0=(pos.min(0)+pos.max(0))/2; sc=float((pos.max(0)-pos.min(0)).max()/2); qp=np.round((pos-c0)/sc*32767).astype('<i2'); qn=np.round(n*127).astype('i1'); qa=np.round(ao*255).astype('u1')
    # Packed small: neighbours follow each other, and only the differences are stored.
    cen=((a+b+c)/3-c0)/sc; cq=np.clip(((cen+1)*.5*63).astype(int),0,63); mo=sum((((cq[:,k]>>t)&1)<<(3*t+k)) for t in range(6) for k in range(3)); f=f[np.argsort(mo,kind='stable')]
    new=np.full(len(pos),-1); order=[]; idx=np.empty(f.size,int)
    for t,vv in enumerate(f.reshape(-1)):
        if new[vv]<0: new[vv]=len(order); order.append(vv)
        idx[t]=new[vv]
    qp=qp[order].astype(np.int32); qn=qn[order].astype(np.int32); qa=qa[order].astype(np.int32); pos=pos[order]; assert len(pos)<65536
    dp=(np.diff(qp,axis=0,prepend=np.zeros((1,3),int))&0xffff).astype('<u2'); zz=lambda x:((x<<1)^(x>>15))&0xffff
    sd=dp.astype(np.int16).astype(np.int32); u=zz(sd).astype('<u2'); planes=b''.join((u[:,k]&255).astype('u1').tobytes()+(u[:,k]>>8).astype('u1').tobytes() for k in range(3))
    dn=b''.join((np.diff(qn[:,k],prepend=0)&255).astype('u1').tobytes() for k in range(3))+(np.diff(qa,prepend=0)&255).astype('u1').tobytes()
    hw=0; ic=np.empty(f.size,int)
    for t,x in enumerate(idx):
        ic[t]=hw-x
        if x==hw: hw+=1
    out+=planes+dn+(ic&255).astype('u1').tobytes()+(ic>>8).astype('u1').tobytes(); print(name,len(pos),len(f))
    meta.append({'n':name,'m':mat,'v':len(pos),'i':int(f.size),'c':[round(float(x),5) for x in c0],'s':round(sc,6)})
import json; h=json.dumps(meta,separators=(',',':')).encode(); h+=b' '*(-len(h)%4); open(sys.argv[1],'wb').write(struct.pack('<I',len(h))+h+out); print('KB',(len(out)+len(h))//1024)
