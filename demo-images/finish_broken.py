# phone-camera finish: slight vignette and sensor grain, then two JPGs
import os, sys, numpy as np
from PIL import Image
a=np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(float); h,w,_=a.shape
y,x=np.mgrid[-1:1:h*1j,-1:1:w*1j]; a*=(1-.13*(x*x+y*y)/2)[...,None]
r=np.random.default_rng(3); a+=r.normal(0,3.2,(h,w,1))+r.normal(0,1.6,a.shape)
im=Image.fromarray(np.clip(a,0,255).astype('uint8')); d=os.path.join(os.path.dirname(os.path.abspath(__file__)),'broken-wheel-speed-sensor')
im.save(d+'.jpg',quality=86)
e=Image.Exif(); e[271]='Test'; e[272]='Invented camera'; g=e.get_ifd(0x8825); g[1]='N'; g[2]=(10.0,0.0,0.0); g[3]='W'; g[4]=(30.0,0.0,0.0)
im.save(d+'-with-location.jpg',quality=86,exif=e)
for f in (d+'.jpg',d+'-with-location.jpg'):
    i=Image.open(f); print(i.size,dict(i.getexif().get_ifd(0x8825)))
