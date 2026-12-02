"""Gera assets/icon.png (1024x1024) e assets/splash.png (2732x2732) no estilo Liquid Glass.
Uso: python3 scripts/gerar-icone.py"""
from PIL import Image, ImageDraw, ImageFilter, ImageChops

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def gradiente(size, c1, c2):
    """Gradiente diagonal (canto superior esquerdo -> inferior direito)."""
    w, h = size
    v = Image.linear_gradient('L').resize((w, h))          # de cima para baixo
    hz = v.transpose(Image.Transpose.ROTATE_90).transpose(Image.Transpose.FLIP_LEFT_RIGHT)  # da esquerda para a direita
    g = ImageChops.add(v.point(lambda x: x // 2), hz.point(lambda x: x // 2))
    a = Image.new('RGB', size, c1); b = Image.new('RGB', size, c2)
    return Image.composite(b, a, g)

def brilho_radial(size, centro, raio, cor, alpha):
    w, h = size
    m = Image.new('L', size, 0)
    d = ImageDraw.Draw(m)
    cx, cy = centro
    d.ellipse([cx - raio, cy - raio, cx + raio, cy + raio], fill=alpha)
    m = m.filter(ImageFilter.GaussianBlur(raio * 0.6))
    camada = Image.new('RGBA', size, cor + (0,)); camada.putalpha(m)
    return camada

def rrect_mask(size, box, r):
    m = Image.new('L', size, 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=r, fill=255)
    return m

def vidro(base, box, r, fill_alpha=70):
    """Cartão de vidro fosco: desfoca o fundo, clareia, borda com brilho em cima."""
    W, H = base.size
    m = rrect_mask(base.size, box, r)
    # sombra
    sombra = Image.new('RGBA', base.size, (0, 30, 20, 0))
    sm = m.filter(ImageFilter.GaussianBlur(W * 0.025))
    sombra.putalpha(sm.point(lambda v: int(v * 0.45)))
    off = Image.new('RGBA', base.size, (0, 0, 0, 0)); off.paste(sombra, (0, int(W * 0.018)))
    base.alpha_composite(off)
    # fundo desfocado + véu branco
    blur = base.filter(ImageFilter.GaussianBlur(W * 0.03))
    veu = Image.new('RGBA', base.size, (255, 255, 255, fill_alpha))
    blur.alpha_composite(veu)
    base.paste(blur, (0, 0), m)
    # brilho interno no topo
    x0, y0, x1, y1 = box
    hl = Image.new('RGBA', base.size, (255, 255, 255, 0))
    gl = Image.linear_gradient('L').resize((x1 - x0, y1 - y0)).point(lambda v: int(max(0, 255 - v * 2.2) * 0.45))
    gl_full = Image.new('L', base.size, 0); gl_full.paste(gl, (x0, y0))
    hl.putalpha(ImageChops.multiply(gl_full, m))
    base.alpha_composite(hl)
    # borda: clara em cima, some embaixo
    borda = Image.new('L', base.size, 0)
    ImageDraw.Draw(borda).rounded_rectangle(box, radius=r, outline=255, width=max(2, W // 200))
    fade = Image.linear_gradient('L').resize(base.size).point(lambda v: int(255 - v * 0.85))
    b = Image.new('RGBA', base.size, (255, 255, 255, 0)); b.putalpha(ImageChops.multiply(borda, fade))
    base.alpha_composite(b)

def barra(base, box, cor):
    x0, y0, x1, y1 = box
    r = (x1 - x0) // 2
    m = rrect_mask(base.size, box, r)
    topo = lerp(cor, (255, 255, 255), 0.35)
    g = Image.linear_gradient('L').resize((x1 - x0, y1 - y0))
    col = Image.composite(Image.new('RGB', g.size, cor), Image.new('RGB', g.size, topo), g)
    camada = Image.new('RGBA', base.size, (0, 0, 0, 0)); camada.paste(col, (x0, y0))
    camada.putalpha(m)
    # sombra suave
    s = Image.new('RGBA', base.size, (0, 40, 25, 0)); s.putalpha(m.filter(ImageFilter.GaussianBlur(base.size[0] * 0.012)).point(lambda v: v // 3))
    o = Image.new('RGBA', base.size, (0, 0, 0, 0)); o.paste(s, (0, base.size[0] // 120))
    base.alpha_composite(o); base.alpha_composite(camada)
    # reflexo
    d = ImageDraw.Draw(base)
    inset = (x1 - x0) // 5
    d.rounded_rectangle([x0 + inset, y0 + inset // 2, x1 - inset, y0 + inset // 2 + (x1 - x0) // 7], radius=(x1 - x0) // 14, fill=(255, 255, 255, 120))

def icone(S=1024):
    K = 2  # desenha em 2x e reduz (bordas suaves)
    W = S * K
    base = gradiente((W, W), (6, 84, 60), (16, 150, 118)).convert('RGBA')
    base.alpha_composite(brilho_radial((W, W), (int(W * .18), int(W * .12)), int(W * .55), (120, 255, 200), 120))
    base.alpha_composite(brilho_radial((W, W), (int(W * .95), int(W * .95)), int(W * .45), (30, 110, 200), 90))
    u = W / 1024
    card = [int(250 * u), int(190 * u), int(800 * u), int(830 * u)]
    vidro(base, card, int(96 * u), fill_alpha=62)
    # argolas da caderneta
    d = ImageDraw.Draw(base)
    for i in range(5):
        y = int((262 + i * 120) * u)
        d.rounded_rectangle([int(206 * u), y, int(300 * u), y + int(36 * u)], radius=int(18 * u), fill=(235, 255, 247, 235))
        d.rounded_rectangle([int(206 * u), y, int(300 * u), y + int(14 * u)], radius=int(7 * u), fill=(255, 255, 255, 255))
    # barras crescentes
    cores = [(245, 178, 70), (92, 170, 245), (110, 235, 180)]
    alturas = [190, 300, 420]
    for i, (c, h) in enumerate(zip(cores, alturas)):
        x = int((372 + i * 136) * u)
        barra(base, [x, int((750 - h) * u), x + int(96 * u), int(750 * u)], c)
    return base.resize((S, S), Image.LANCZOS).convert('RGB')

if __name__ == '__main__':
    ic = icone(1024)
    ic.save('assets/icon.png')
    # tela de abertura: mesmo fundo do ícone, ícone no centro com cantos arredondados
    sp = gradiente((2732, 2732), (5, 60, 44), (12, 110, 88)).convert('RGBA')
    sp.alpha_composite(brilho_radial((2732, 2732), (700, 500), 1300, (120, 255, 200), 70))
    peq = icone(600).convert('RGBA')
    mask = rrect_mask((600, 600), [0, 0, 599, 599], 134)
    sp.paste(peq, ((2732 - 600) // 2, (2732 - 600) // 2), mask)
    sp.convert('RGB').save('assets/splash.png', optimize=True)
    print('ok: assets/icon.png e assets/splash.png')
