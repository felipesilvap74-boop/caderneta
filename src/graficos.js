// Gráficos do app em SVG (devolvem texto). Cores sempre pelos tokens do tema (var(--...)),
// para ficarem certos no claro e no escuro. Funções puras: dá para testar fora do app.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = n => Math.round(n * 10) / 10;

/** Passo "redondo" (1, 2, 2,5, 5 × 10^k) para as marcas do eixo. */
function passo(bruto) {
  const p = Math.pow(10, Math.floor(Math.log10(bruto)));
  const f = bruto / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
/** Marcas do eixo que cobrem [min, max]; sempre incluem o zero quando ele está no intervalo. */
export function marcas(min, max, alvo = 4) {
  if (!(max > min)) max = min + 1;
  const st = passo((max - min) / alvo);
  const out = [];
  for (let v = Math.floor(min / st) * st; v <= Math.ceil(max / st) * st + st / 2; v += st) out.push(Math.round(v * 100) / 100);
  return out;
}

/** "R$ 1,2 mil", "−R$ 850", "R$ 2 mi" (rótulos curtos para eixos). */
export function compacto(v) {
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  const n = (x, d) => x.toLocaleString('pt-BR', { maximumFractionDigits: d });
  if (a >= 1e6) return `${s}R$ ${n(a / 1e6, 1)} mi`;
  if (a >= 1e3) return `${s}R$ ${n(a / 1e3, a >= 1e4 ? 0 : 1)} mil`;
  return `${s}R$ ${n(a, 0)}`;
}

const DIM = { W: 320, H: 178, L: 50, R: 18, T: 18, B: 26 };

function eixoY(ticks, y, { oculto }) {
  const { L, W, R } = DIM;
  return ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${f1(y(t))}" y2="${f1(y(t))}" stroke="var(--line)" stroke-width="1"${t === 0 ? '' : ' stroke-dasharray="3 4"'}></line>`
    + `<text x="${L - 7}" y="${f1(y(t) + 3.5)}" text-anchor="end" font-size="10" fill="var(--muted)">${t !== 0 && oculto ? '•••' : esc(compacto(t))}</text>`).join('');
}
function eixoX(pontos, x) {
  const { H } = DIM;
  return pontos.map((p, i) => `<text x="${f1(x(i))}" y="${H - 7}" text-anchor="middle" font-size="10" fill="${p.atual ? 'var(--ink)' : 'var(--muted)'}" font-weight="${p.atual ? 700 : 400}">${esc(p.rotulo)}</text>`).join('');
}
/** Rótulo de valor que não sai do desenho. */
function rotuloValor(texto, cx, cy, cor, acima = true) {
  const { W, R, L } = DIM;
  const yy = Math.max(11, acima ? cy - 9 : cy + 16);
  const anchor = cx > W - R - 30 ? 'end' : cx < L + 30 ? 'start' : 'middle';
  return `<text x="${f1(cx)}" y="${f1(yy)}" text-anchor="${anchor}" font-size="11" font-weight="700" fill="${cor}" paint-order="stroke" stroke="var(--bg)" stroke-width="3" stroke-linejoin="round">${esc(texto)}</text>`;
}

/**
 * Sobra mês a mês: linha verde acima de zero e vermelha abaixo, com área suave.
 * pontos: [{ rotulo, valor, atual, parcial }]. O último ponto "parcial" (mês em andamento) fica tracejado e vazado.
 */
export function graficoSobra(pontos, { fmt, oculto = false, id = 'gs' } = {}) {
  const { W, H, L, R, T, B } = DIM;
  const iw = W - L - R, ih = H - T - B;
  const vals = pontos.map(p => p.valor);
  const ticks = marcas(Math.min(0, ...vals), Math.max(0, ...vals));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const x = i => L + (pontos.length === 1 ? iw / 2 : i * iw / (pontos.length - 1));
  const y = v => T + (hi - v) / (hi - lo) * ih;
  const y0 = y(0);
  const pts = pontos.map((p, i) => [x(i), y(p.valor)]);
  const linha = pts.map((q, i) => `${i ? 'L' : 'M'}${f1(q[0])} ${f1(q[1])}`).join(' ');
  const area = `M${f1(pts[0][0])} ${f1(y0)} ${pts.map(q => `L${f1(q[0])} ${f1(q[1])}`).join(' ')} L${f1(pts[pts.length - 1][0])} ${f1(y0)} Z`;
  const defs = `<defs><clipPath id="${id}p"><rect x="0" y="0" width="${W}" height="${f1(y0)}"></rect></clipPath>`
    + `<clipPath id="${id}n"><rect x="0" y="${f1(y0)}" width="${W}" height="${f1(H - y0)}"></rect></clipPath></defs>`;
  const areas = `<path d="${area}" fill="var(--ok)" opacity=".16" clip-path="url(#${id}p)"></path><path d="${area}" fill="var(--bad)" opacity=".16" clip-path="url(#${id}n)"></path>`;
  const traco = (d, dash) => ['p', 'n'].map(k => `<path d="${d}" fill="none" stroke="var(--${k === 'p' ? 'ok' : 'bad'})" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"${dash ? ' stroke-dasharray="4 5"' : ''} clip-path="url(#${id}${k})"></path>`).join('');
  const n = pts.length, ultParcial = n > 1 && pontos[n - 1].parcial;
  const seg = (a, b) => pts.slice(a, b).map((q, i) => `${i ? 'L' : 'M'}${f1(q[0])} ${f1(q[1])}`).join(' ');
  const linhas = n < 2 ? '' : ultParcial ? (n > 2 ? traco(seg(0, n - 1)) : '') + traco(seg(n - 2, n), true) : traco(linha);
  const pontosSvg = pontos.map((p, i) => {
    const cor = p.valor < 0 ? 'var(--bad)' : 'var(--ok)';
    return p.parcial
      ? `<circle cx="${f1(pts[i][0])}" cy="${f1(pts[i][1])}" r="${p.atual ? 4.5 : 3.2}" fill="var(--bg)" stroke="${cor}" stroke-width="2.5"></circle>`
      : `<circle cx="${f1(pts[i][0])}" cy="${f1(pts[i][1])}" r="${p.atual ? 5 : 3.2}" fill="${cor}" stroke="var(--bg)" stroke-width="${p.atual ? 2 : 1.5}"></circle>`;
  }).join('');
  const ia = pontos.findIndex(p => p.atual);
  const val = ia >= 0 ? rotuloValor(oculto ? '•••' : fmt(pontos[ia].valor), pts[ia][0], pts[ia][1], pontos[ia].valor < 0 ? 'var(--bad)' : 'var(--ok)', pontos[ia].valor >= 0) : '';
  const desc = pontos.map(p => `${p.rotulo}: ${oculto ? 'oculto' : fmt(p.valor)}`).join('; ');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sobra por mês. ${esc(desc)}">${defs}${eixoY(ticks, y, { oculto })}${areas}${linhas}${pontosSvg}${eixoX(pontos, x)}${val}</svg>`;
}

/**
 * Evolução de uma categoria: barras por mês e a linha tracejada da média.
 * pontos: [{ rotulo, valor, atual }]
 */
export function graficoCategoria(pontos, { media = 0, cor = 'var(--accent)', fmt, oculto = false } = {}) {
  const { W, H, L, R, T, B } = DIM;
  const iw = W - L - R, ih = H - T - B;
  const vals = pontos.map(p => p.valor);
  const ticks = marcas(0, Math.max(1, media, ...vals));
  const hi = ticks[ticks.length - 1];
  const slot = iw / pontos.length;
  const bw = Math.min(24, slot * 0.58);
  const cx = i => L + i * slot + slot / 2;
  const y = v => T + (hi - v) / hi * ih;
  const barras = pontos.map((p, i) => {
    const h = Math.max(0, y(0) - y(p.valor));
    return h > 0 ? `<rect x="${f1(cx(i) - bw / 2)}" y="${f1(y(p.valor))}" width="${f1(bw)}" height="${f1(h)}" rx="${f1(Math.min(6, bw / 2))}" fill="${cor}" opacity="${p.atual ? 1 : 0.5}"></rect>` : '';
  }).join('');
  const ym = y(media);
  const linhaMedia = media > 0
    ? `<line x1="${L}" x2="${W - R}" y1="${f1(ym)}" y2="${f1(ym)}" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="5 4" opacity=".6"></line>`
      + `<text x="${L + 2}" y="${f1(Math.max(11, ym - 5))}" text-anchor="start" font-size="10" font-weight="700" fill="var(--muted)" paint-order="stroke" stroke="var(--bg)" stroke-width="3">média</text>`
    : '';
  const ia = pontos.findIndex(p => p.atual);
  const val = ia >= 0 && pontos[ia].valor > 0 ? rotuloValor(oculto ? '•••' : fmt(pontos[ia].valor), cx(ia), y(pontos[ia].valor), 'var(--ink)') : '';
  const desc = pontos.map(p => `${p.rotulo}: ${oculto ? 'oculto' : fmt(p.valor)}`).join('; ');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gasto por mês. ${esc(desc)}">${eixoY(ticks, y, { oculto })}${barras}${linhaMedia}${eixoX(pontos, cx)}${val}</svg>`;
}
