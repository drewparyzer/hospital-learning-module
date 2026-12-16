"""Defringe + crisp 4x upscale for flat cartoon sprites with hard alpha and white-matte halos."""
import sys
import numpy as np
from PIL import Image, ImageFilter

def defringe(a_rgb, alpha, passes=3):
    rgb = a_rgb.astype(np.int16); A = alpha.copy()
    lum = (0.299*rgb[...,0] + 0.587*rgb[...,1] + 0.114*rgb[...,2])
    sat = rgb.max(-1) - rgb.min(-1)
    for _ in range(passes):
        solid = A >= 128
        clear = ~solid
        touch = np.zeros_like(solid)
        touch[1:,:] |= clear[:-1,:]; touch[:-1,:] |= clear[1:,:]
        touch[:,1:] |= clear[:,:-1]; touch[:,:-1] |= clear[:,1:]
        fringe = solid & touch & (sat < 45) & (lum > 70)   # light/grey matte left on the outer edge
        if not fringe.any(): break
        A[fringe] = 0
    return A

def smoothstep(x, e0, e1):
    t = np.clip((x - e0) / (e1 - e0), 0, 1); return t*t*(3 - 2*t)

def process(src, dst, k=4):
    im = Image.open(src).convert('RGBA'); a = np.array(im)
    # The flat crop at the bottom (shirt cut-off) must stay a clean cut, not get an ink rim:
    # extend the last solid rows downward, process, then trim back.
    rows = np.where((a[...,3] >= 128).any(1))[0]; ybot = rows.max()
    pad = 8
    a = np.concatenate([a[:ybot+1], np.repeat(a[ybot:ybot+1], pad + (a.shape[0]-ybot-1), 0)], 0)
    im = Image.fromarray(a)
    A = defringe(a[...,:3], a[...,3])
    A[ybot-2:] = a[ybot-2:, :, 3]                    # don't defringe the extended cut
    # Outer edge colour = the outline's black, so no light rim survives the resample.
    ink = np.array([18, 18, 22], np.uint8)
    rgb = a[...,:3].copy(); rgb[A < 128] = ink
    big_rgb = Image.fromarray(rgb).resize((im.width*k, im.height*k), Image.LANCZOS)
    big_rgb = big_rgb.filter(ImageFilter.UnsharpMask(radius=2.2, percent=90, threshold=2))
    big_a = np.array(Image.fromarray(A).resize((im.width*k, im.height*k), Image.LANCZOS)).astype(np.float32)
    big_a = big_a / 255.0
    # Round the jaggies with a light blur, then re-sharpen to a crisp anti-aliased edge.
    big_a = np.array(Image.fromarray((big_a*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(k*0.45))).astype(np.float32)/255
    big_a = smoothstep(big_a, 0.42, 0.58)
    out = np.dstack([np.array(big_rgb), (big_a*255).round().astype(np.uint8)])
    edge = (out[...,3] > 0) & (out[...,3] < 255)
    out[edge, :3] = ink                              # anti-aliased rim is ink, never white
    out = out[: (ybot - 1) * k]                      # trim at the original cut line: hard, clean edge
    Image.fromarray(out).save(dst, optimize=True)

if __name__ == '__main__':
    process(sys.argv[1], sys.argv[2])
