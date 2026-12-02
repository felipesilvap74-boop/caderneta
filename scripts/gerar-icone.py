"""Gera os ícones e telas de abertura no estilo Liquid Glass.
- iPhone:  assets/icon.png (1024x1024) e assets/splash.png (2732x2732)
- Android: assets/android/res/... (ícone adaptável, ícones antigos, ícone de notificação, telas de abertura)
Uso: python3 scripts/gerar-icone.py"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageChops

VERDE_A, VERDE_B = (6, 84, 60), (16, 150, 118)

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def gradiente(size, c1, c2):
    """Gradiente diagonal (canto superior esquerdo -> inferior direito)."""
    w, h = size
    v = Image.linear_gradient('L').resize((w, h))                                   # de cima para baixo
    hz = Image.linear_gradient('L').transpose(Image.Transpose.ROTATE_90).transpose(Image.Transpose.FLIP_LEFT_RIGHT).resize((w, h))  # da esquerda para a direita
    g = ImageChops.add(v.point(lambda x: x // 2), hz.point(lambda x: x // 2))
    return Image.composite(Image.new('RGB', size, c2), Image.new('RGB', size, c1), g)

def brilho_radial(size, centro, raio, cor, alpha):
    m = Image.new('L', size, 0)
    cx, cy = centro
    ImageDraw.Draw(m).ellipse([cx - raio, cy - raio, cx + raio, cy + raio], fill=alpha)
    m = m.filter(ImageFilter.GaussianBlur(raio * 0.6))
    camada = Image.new('RGBA', size, cor + (0,)); camada.putalpha(m)
    return camada

def fundo(w, h=None):
    """Fundo verde-esmeralda com brilhos (o "vidro" do ícone fica por cima)."""
    h = h or w
    base = gradiente((w, h), VERDE_A, VERDE_B).convert('RGBA')
    m = max(w, h)
    base.alpha_composite(brilho_radial((w, h), (int(w * .18), int(h * .12)), int(m * .55), (120, 255, 200), 120))
    base.alpha_composite(brilho_radial((w, h), (int(w * .95), int(h * .95)), int(m * .45), (30, 110, 200), 90))
    return base

def rrect_mask(size, box, r):
    m = Image.new('L', size, 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=r, fill=255)
    return m

def vidro(base, box, r, u, fill_alpha=62):
    """Cartão de vidro fosco: desfoca o que está atrás, clareia, brilho na borda de cima."""
    m = rrect_mask(base.size, box, r)
    sombra = Image.new('RGBA', base.size, (0, 30, 20, 0))
    sombra.putalpha(m.filter(ImageFilter.GaussianBlur(25 * u)).point(lambda v: int(v * 0.45)))
    off = Image.new('RGBA', base.size, (0, 0, 0, 0)); off.paste(sombra, (0, int(18 * u)))
    base.alpha_composite(off)
    blur = base.filter(ImageFilter.GaussianBlur(30 * u))
    blur.alpha_composite(Image.new('RGBA', base.size, (255, 255, 255, fill_alpha)))
    base.paste(blur, (0, 0), m)
    x0, y0, x1, y1 = box
    gl = Image.linear_gradient('L').resize((x1 - x0, y1 - y0)).point(lambda v: int(max(0, 255 - v * 2.2) * 0.45))
    gl_full = Image.new('L', base.size, 0); gl_full.paste(gl, (x0, y0))
    hl = Image.new('RGBA', base.size, (255, 255, 255, 0)); hl.putalpha(ImageChops.multiply(gl_full, m))
    base.alpha_composite(hl)
    borda = Image.new('L', base.size, 0)
    ImageDraw.Draw(borda).rounded_rectangle(box, radius=r, outline=255, width=max(2, int(5 * u)))
    fade = Image.new('L', base.size, 0)
    fade.paste(Image.linear_gradient('L').resize((x1 - x0 + 2, y1 - y0 + 2)).point(lambda v: int(255 - v * 0.85)), (x0 - 1, y0 - 1))
    b = Image.new('RGBA', base.size, (255, 255, 255, 0)); b.putalpha(ImageChops.multiply(borda, fade))
    base.alpha_composite(b)

def barra(base, box, cor, u):
    x0, y0, x1, y1 = box
    r = (x1 - x0) // 2
    m = rrect_mask(base.size, box, r)
    topo = lerp(cor, (255, 255, 255), 0.35)
    g = Image.linear_gradient('L').resize((x1 - x0, y1 - y0))
    col = Image.composite(Image.new('RGB', g.size, cor), Image.new('RGB', g.size, topo), g)
    camada = Image.new('RGBA', base.size, (0, 0, 0, 0)); camada.paste(col, (x0, y0)); camada.putalpha(m)
    s = Image.new('RGBA', base.size, (0, 40, 25, 0)); s.putalpha(m.filter(ImageFilter.GaussianBlur(12 * u)).point(lambda v: v // 3))
    o = Image.new('RGBA', base.size, (0, 0, 0, 0)); o.paste(s, (0, int(8 * u)))
    base.alpha_composite(o); base.alpha_composite(camada)
    inset = (x1 - x0) // 5
    ImageDraw.Draw(base).rounded_rectangle([x0 + inset, y0 + inset // 2, x1 - inset, y0 + inset // 2 + (x1 - x0) // 7], radius=max(1, (x1 - x0) // 14), fill=(255, 255, 255, 120))

def desenho(base, ox, oy, u):
    """Caderneta de vidro + argolas + barras. Coordenadas do desenho num quadro de 1024 unidades."""
    P = lambda x, y: (int(ox + x * u), int(oy + y * u))
    (cx0, cy0), (cx1, cy1) = P(250, 190), P(800, 830)
    vidro(base, [cx0, cy0, cx1, cy1], int(96 * u), u)
    d = ImageDraw.Draw(base)
    for i in range(5):
        (ax0, ay0), (ax1, ay1) = P(206, 262 + i * 120), P(300, 298 + i * 120)
        d.rounded_rectangle([ax0, ay0, ax1, ay1], radius=max(1, int(18 * u)), fill=(235, 255, 247, 235))
        d.rounded_rectangle([ax0, ay0, ax1, ay0 + max(1, int(14 * u))], radius=max(1, int(7 * u)), fill=(255, 255, 255, 255))
    for i, (c, h) in enumerate(zip([(245, 178, 70), (92, 170, 245), (110, 235, 180)], [190, 300, 420])):
        (bx0, by0), (bx1, by1) = P(372 + i * 136, 750 - h), P(468 + i * 136, 750)
        barra(base, [bx0, by0, bx1, by1], c, u)

def icone(S=1024):
    """Ícone completo (iPhone): fundo + desenho ocupando o quadro todo."""
    K = 2; W = S * K
    base = fundo(W)
    desenho(base, 0, 0, W / 1024)
    return base.resize((S, S), Image.LANCZOS).convert('RGB')

def frente_adaptavel(S, ocupacao=0.47):
    """Camada da frente do ícone adaptável do Android: só o desenho, transparente, dentro da área segura."""
    K = 2; W = S * K
    base = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    u = (W * ocupacao) / 640            # o desenho tem ~640 unidades de altura (190..830)
    desenho(base, W / 2 - 503 * u, W / 2 - 510 * u, u)   # centro do desenho ~ (503, 510)
    return base.resize((S, S), Image.LANCZOS)

def salvar(img, caminho):
    os.makedirs(os.path.dirname(caminho), exist_ok=True)
    img.save(caminho, optimize=True)

def android():
    R = 'assets/android/res'
    dens = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
    for d, k in dens.items():
        a = int(108 * k)                  # ícone adaptável: quadro de 108dp
        bg = fundo(a).convert('RGB')
        fg = frente_adaptavel(a)
        salvar(bg, f'{R}/mipmap-{d}/ic_launcher_background.png')
        salvar(fg, f'{R}/mipmap-{d}/ic_launcher_foreground.png')
        # ícones antigos (Android 7 e anteriores): os 72dp do centro, com cantos arredondados / redondo
        comp = bg.convert('RGBA'); comp.alpha_composite(fg)
        corte = int(a * 18 / 108)
        centro = comp.crop((corte, corte, a - corte, a - corte))
        L = int(48 * k)
        c = centro.resize((L, L), Image.LANCZOS)
        quad = Image.new('RGBA', (L, L), (0, 0, 0, 0)); quad.paste(c, (0, 0), rrect_mask((L, L), [0, 0, L - 1, L - 1], int(L * 0.2)))
        salvar(quad, f'{R}/mipmap-{d}/ic_launcher.png')
        circ = Image.new('L', (L, L), 0); ImageDraw.Draw(circ).ellipse([0, 0, L - 1, L - 1], fill=255)
        red = Image.new('RGBA', (L, L), (0, 0, 0, 0)); red.paste(c, (0, 0), circ)
        salvar(red, f'{R}/mipmap-{d}/ic_launcher_round.png')
        # ícone da notificação: branco e vazado (o Android pinta com a cor do app)
        n = int(24 * k); N = n * 4
        st = Image.new('RGBA', (N, N), (0, 0, 0, 0)); dd = ImageDraw.Draw(st)
        larg = N * 0.2; gap = N * 0.09; x = (N - (3 * larg + 2 * gap)) / 2
        for i, h in enumerate([0.38, 0.6, 0.84]):
            x0 = x + i * (larg + gap)
            dd.rounded_rectangle([x0, N * (0.92 - h), x0 + larg, N * 0.92], radius=larg / 2, fill=(255, 255, 255, 255))
        salvar(st.resize((n, n), Image.LANCZOS), f'{R}/drawable-{d}/ic_stat_caderneta.png')
    # telas de abertura (mesmo fundo, ícone no centro)
    tam = {'drawable': (480, 320)}
    for d, (w, h) in {'mdpi': (320, 480), 'hdpi': (480, 800), 'xhdpi': (720, 1280), 'xxhdpi': (960, 1600), 'xxxhdpi': (1280, 1920)}.items():
        tam[f'drawable-port-{d}'] = (w, h); tam[f'drawable-land-{d}'] = (h, w)
    for pasta, (w, h) in tam.items():
        sp = gradiente((w, h), (5, 60, 44), (12, 110, 88)).convert('RGBA')
        sp.alpha_composite(brilho_radial((w, h), (int(w * .25), int(h * .2)), int(max(w, h) * .5), (120, 255, 200), 70))
        L = int(min(w, h) * 0.3)
        ic = icone(L).convert('RGBA')
        sp.paste(ic, ((w - L) // 2, (h - L) // 2), rrect_mask((L, L), [0, 0, L - 1, L - 1], int(L * 0.225)))
        salvar(sp.convert('RGB'), f'{R}/{pasta}/splash.png')

if __name__ == '__main__':
    ic = icone(1024)
    ic.save('assets/icon.png')
    sp = gradiente((2732, 2732), (5, 60, 44), (12, 110, 88)).convert('RGBA')
    sp.alpha_composite(brilho_radial((2732, 2732), (700, 500), 1300, (120, 255, 200), 70))
    peq = icone(600).convert('RGBA')
    sp.paste(peq, ((2732 - 600) // 2, (2732 - 600) // 2), rrect_mask((600, 600), [0, 0, 599, 599], 134))
    sp.convert('RGB').save('assets/splash.png', optimize=True)
    android()
    print('ok: ícones do iPhone e do Android gerados')
