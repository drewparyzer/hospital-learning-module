from PIL import Image
import numpy as np, glob, json, os, sys
meta={}
for f in sorted(glob.glob('originals/*.png')):
  a=np.array(Image.open(f).convert('RGBA'))[...,3]>=128
  rows=np.where(a.any(1))[0]; yb=rows.max(); r=a[yb-4]
  runs=[];s=None
  for x,v in enumerate(list(r)+[False]):
    if v and s is None: s=x
    if not v and s is not None: runs.append((s,x-1)); s=None
  L=max(runs,key=lambda t:t[1]-t[0])
  n=os.path.basename(f)[:-4]
  meta[n]={'W':int(a.shape[1]),'H':int(a.shape[0]),'yb':int(yb),'cx':float((L[0]+L[1])/2),'sw':int(L[1]-L[0]),'runs':len(runs)}
  print(n, meta[n])
json.dump(meta,open(sys.argv[1],'w'),indent=1)
