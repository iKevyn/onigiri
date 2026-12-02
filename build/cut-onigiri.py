import sys, numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage as ndi
src, out = sys.argv[1], sys.argv[2]
im = np.asarray(Image.open(src).convert('RGB')).astype(int)
r, g, b = im[...,0], im[...,1], im[...,2]
mx, mn = im.max(-1), im.min(-1)
lum = (r*299 + g*587 + b*114) / 1000
sat = mx - mn
bgc = (sat < 16) & (lum > 90) & (lum < 222)
lab, n = ndi.label(bgc)
border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:,0], lab[:,-1]]))) - {0}
bg = np.isin(lab, list(border))
fg = ~bg
fg = ndi.binary_opening(fg, iterations=2)
lab2, n2 = ndi.label(fg)
sizes = ndi.sum(fg, lab2, range(1, n2+1))
keep = 1 + int(np.argmax(sizes))
fg = lab2 == keep
fg = ndi.binary_fill_holes(fg)
fg = ndi.binary_erosion(fg, iterations=1)
alpha = Image.fromarray((fg*255).astype('uint8')).filter(ImageFilter.GaussianBlur(1.2))
rgba = Image.open(src).convert('RGBA'); rgba.putalpha(alpha)
bbox = alpha.point(lambda v: 255 if v > 8 else 0).getbbox()
crop = rgba.crop(bbox)
w, h = crop.size; s = max(w, h); pad = int(s*0.06)
canvas = Image.new('RGBA', (s+2*pad, s+2*pad), (0,0,0,0))
canvas.paste(crop, ((s+2*pad-w)//2, (s+2*pad-h)//2), crop)
canvas.save(out)
print('bbox', bbox, 'saida', canvas.size, 'fg%', round(fg.mean()*100,1))
