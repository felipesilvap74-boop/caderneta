// Lê extrato bancário em PDF. O layout muda de banco para banco, então a leitura usa
// regras gerais que cobrem os formatos mais comuns:
//  - data na linha ("01/12/2026", "01/12", "01-12-2026", "01 DEZ 2026", "1 de dezembro de 2026")
//    ou como título de um grupo de lançamentos do mesmo dia;
//  - sinal do valor: "-1.000,00", "1.000,00-", "1.000,00 D/C", "-R$ 1.000,00", "R$ -1.000,00";
//  - colunas "Crédito" / "Débito" (pela posição do valor na página);
//  - seções "Entradas" / "Saídas" ("Total de entradas", "Créditos", "Débitos"…);
//  - quando o extrato marca as saídas com "-", valor sem sinal é entrada;
//  - em último caso, palavras como "recebido", "enviado", "pagamento".
// Lançamentos em que o sentido foi adivinhado vêm marcados como "incerto" para você conferir.
import { ExtratoError } from './extrato.js';

const MESES = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
const BANCOS = [
  [/nubank|nu pagamentos/i, 'Nubank'], [/banco inter|inter\s*&\s*co|bancointer/i, 'Inter'], [/ita[uú]/i, 'Itaú'],
  [/bradesco/i, 'Bradesco'], [/banco do brasil/i, 'Banco do Brasil'], [/caixa econ[oô]mica/i, 'Caixa'],
  [/santander/i, 'Santander'], [/c6 ?bank/i, 'C6 Bank'], [/mercado ?pago/i, 'Mercado Pago'], [/picpay/i, 'PicPay'],
  [/pagbank|pagseguro/i, 'PagBank'], [/sicredi/i, 'Sicredi'], [/sicoob/i, 'Sicoob'], [/\bneon\b/i, 'Neon'],
  [/banco original/i, 'Banco Original'], [/will ?bank/i, 'Will Bank'], [/\bbtg\b/i, 'BTG'], [/\bxp\b/i, 'XP'],
];
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// valor em reais no formato brasileiro, com sinal ou C/D opcionais
const MONEY = /(^|[^\d.,])((?:[-+]\s*)?(?:R\$\s*)?(?:[-+]\s*)?\d{1,3}(?:\.\d{3})*,\d{2}(?:-(?=\s|$))?(?:\s?[CD](?![a-zà-ú]))?)(?![\d,])/gi; // \"1.000,00-\" (colado) é negativo; \"1.000,00 - FULANO\" não

/** Extrai as linhas de texto do PDF, com a posição horizontal de cada pedaço. */
export async function pdfLines(pdfjsLib, bytes, password) {
  const task = pdfjsLib.getDocument({ data: bytes, password, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false });
  const doc = await task.promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find(r => Math.abs(r.y - y) <= Math.max(2, (it.height || 8) * 0.35));
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, w: it.width || 0, str: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      for (const it of r.items) {
        // espaço entre pedaços afastados, e sempre antes de um valor (evita "0001-90" + "5.000,00" virar 905.000,00)
        const pareceValor = /^\s*[-+]?\s*(R\$)?\s*[-+]?\d{1,3}(\.\d{3})*,\d{2}/.test(it.str);
        if (end !== null && (it.x - end > 1.5 || pareceValor) && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
        text += it.str; end = it.x + it.w;
      }
      lines.push({ page: p, y: r.y, items: r.items, text: text.replace(/\s+/g, ' ').trim() });
    }
  }
  await task.destroy();
  if (!lines.some(l => /\d/.test(l.text))) throw new ExtratoError('pdfimagem');
  return lines;
}

function parseMoneyToken(tok) {
  let s = tok.replace(/\s+/g, '');
  let sign = 0; // 0 = sem sinal
  if (/D$/i.test(s)) { sign = -1; s = s.slice(0, -1); } else if (/C$/i.test(s)) { sign = 1; s = s.slice(0, -1); }
  if (s.endsWith('-')) { sign = -1; s = s.slice(0, -1); }
  s = s.replace('R$', '');
  if (s.startsWith('-')) { sign = -1; s = s.slice(1); } else if (s.startsWith('+')) { sign = 1; s = s.slice(1); }
  s = s.replace(/^R\$/, '');
  if (s.startsWith('-')) { sign = -1; s = s.slice(1); }
  const v = Number(s.replace(/\./g, '').replace(',', '.'));
  return { v, sign };
}

function findDate(text, ctx) {
  const t = text.trim();
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/);
  if (m) return mk(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), m[2], m[1], m[0]);
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return mk(m[1], m[2], m[3], m[0]);
  m = t.match(/^(\d{1,2})\s*(?:de\s+)?([a-zç]{3})[a-zç]*\.?\s*(?:de\s+)?(\d{4})?(?![\d])/i);
  if (m && MESES[norm(m[2]).slice(0, 3)]) return mk(m[3] ? Number(m[3]) : ctx.ano, MESES[norm(m[2]).slice(0, 3)], m[1], m[0]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})(?![\d/])/);
  if (m) return mk(ctx.ano, m[2], m[1], m[0]);
  return null;
  function mk(y, mo, d, raw) {
    mo = Number(mo); d = Number(d);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, raw };
  }
}

const IN_WORDS = /recebid|recebimento|\bcredito\b|cred\b|deposito|salario|proventos|rendimento|juros|estorno|devolucao|\bted\b.*receb|pix\s*(-\s*)?receb|transf.*receb|entrada/;
const OUT_WORDS = /enviad|pagamento|\bpagto\b|\bpgto\b|\bpago\b|compra|debito|saque|tarifa|boleto|fatura|transf.*enviad|pix\s*(-\s*)?envi|saida|aplicacao|iof/;
const SKIP = /saldo|^total\b|total de (entradas|saidas|creditos|debitos)|resumo|^periodo|^extrato|^data\b|^lancamentos?\b|^limite|cheque especial|^juros (do )?limite|^taxa de juros|custo efetivo/;
const FOOTER = /p[aá]gina|ouvidoria|\bsac\b|gerado em|emitido em|cnpj|valores? em r\$|atendimento|central de|www\.|\.com\b|fale conosco|deficiente/i;

/** Interpreta as linhas do PDF. Devolve { formato: 'PDF', banco, itens: [{ data, valor, descricao, ref, incerto }] } */
export function parsePdfLines(lines, { anoPadrao = new Date().getFullYear(), ignorarFatura = false } = {}) {
  const all = lines.map(l => l.text).join('\n');
  // fatura de cartão só quando tem cara de fatura E não tem cara de extrato de conta
  // (extrato de conta pode citar "limite disponível" ou ter um "pagamento de fatura" como lançamento)
  const pareceFatura = /pagamento m[ií]nimo/i.test(all) && /total (da|desta) fatura|valor (total )?da fatura/i.test(all);
  const pareceConta = /saldo (anterior|do dia|final|inicial|dispon[ií]vel|em conta)|conta corrente|conta de pagamento|extrato (da |de )?conta|saldo\s*\(r\$\)/i.test(all);
  if (pareceFatura && !pareceConta && !ignorarFatura) throw new ExtratoError('cartao');
  const banco = (BANCOS.find(([re]) => re.test(all)) || [])[1] || '';
  // ano: pelo período do extrato ("01/11/2026 a 30/11/2026") ou o mais citado no documento
  const anos = (all.match(/\b20\d{2}\b/g) || []).reduce((a, y) => { a[y] = (a[y] || 0) + 1; return a; }, {});
  const ctx = { ano: Number(Object.entries(anos).sort((a, b) => b[1] - a[1])[0]?.[0] || anoPadrao) };

  // colunas Crédito / Débito / Saldo pela posição do cabeçalho
  let cols = null;
  for (const l of lines) {
    const n = norm(l.text);
    if (/(credito|entradas?)/.test(n) && /(debito|saidas?)/.test(n) && !/total/.test(n) && !l.text.match(MONEY)) {
      const pos = re => { const it = l.items.find(i => re.test(norm(i.str))); return it ? it.x + it.w / 2 : null; };
      const c = pos(/credito|entrada/), d = pos(/debito|saida/), s = pos(/saldo/);
      if (c !== null && d !== null && Math.abs(c - d) > 20) { cols = { c, d, s }; break; }
    }
  }
  // o extrato marca as saídas com "-" nas linhas de lançamento? então valor sem sinal é entrada.
  // (só linhas de lançamento: totais e resumos como "Total de saídas - 89,90" não contam)
  let negs = 0;
  for (const l of lines) {
    const d = findDate(l.text, ctx);
    const nt = norm(d ? l.text.slice(d.raw.length) : l.text).trim();
    if (SKIP.test(nt) || /saldo/.test(nt.replace(/\s/g, '')) || /total|entradas|saidas|creditos|debitos/.test(nt) || FOOTER.test(l.text)) continue;
    const m = l.text.match(MONEY);
    if (m && parseMoneyToken(m[0].replace(/^[^\d+\-R]/, '')).sign < 0) negs++;
  }
  const signedDoc = negs >= 1;

  const itens = [];
  const seen = {};
  let curDate = null, section = 0, pendingDesc = '', last = null, lastIdx = -2, futuro = false;
  lines.forEach((l, idx) => {
    let text = l.text;
    const n = norm(text);
    const d = findDate(text, ctx);
    if (d) { curDate = d.iso; text = text.slice(d.raw.length).trim(); }
    const nt = norm(text);
    // "lançamentos futuros" / agendamentos: ainda não aconteceram, então não contam
    if (!text.match(MONEY) && /lancamentos futuros|agendad|programad|a vencer/.test(nt)) { futuro = true; return; }
    if (futuro) return;
    // títulos de seção
    if (/total de (entradas|creditos)|^(entradas|creditos|recebimentos|valores recebidos)\b/.test(nt)) { section = 1; pendingDesc = ''; return; }
    if (/total de (saidas|debitos)|^(saidas|debitos|pagamentos e transferencias|valores enviados)\b/.test(nt)) { section = -1; pendingDesc = ''; return; }
    if (SKIP.test(nt) || /saldo/.test(nt.replace(/\s/g, '')) || FOOTER.test(n)) { pendingDesc = ''; return; } // inclui "S A L D O"

    const money = [...text.matchAll(MONEY)].map(m => ({ tok: m[2], index: m.index + m[1].length }));
    if (!money.length) {
      // linha só de texto: continuação da descrição anterior ou começo da próxima
      if (text && text.length < 140 && !FOOTER.test(text)) {
        if (last && idx === lastIdx + 1 && l.page === last.page) last.descricao = (last.descricao + ' - ' + text).slice(0, 160);
        else pendingDesc = text.slice(0, 140);
      }
      return;
    }
    if (!curDate) return;

    // qual valor é o do lançamento (o último costuma ser o saldo)
    let pick = money[0];
    let colSign = 0;
    if (cols) {
      const xs = money.map(m => {
        const it = l.items.find(i => i.str.includes(m.tok.trim()) || m.tok.includes(i.str.trim()));
        return { m, x: it ? it.x + it.w / 2 : null };
      }).filter(o => o.x !== null);
      const near = (x, c) => (c === null || c === undefined ? Infinity : Math.abs(x - c));
      const cand = xs.filter(o => near(o.x, cols.s) > Math.min(near(o.x, cols.c), near(o.x, cols.d)));
      if (cand.length) { pick = cand[0].m; colSign = near(cand[0].x, cols.c) < near(cand[0].x, cols.d) ? 1 : -1; }
    }
    const { v, sign } = parseMoneyToken(pick.tok);
    if (!isFinite(v) || v === 0) return;

    let desc = text.slice(0, pick.index).replace(MONEY, ' ').replace(/R\$/g, '').replace(/\s+/g, ' ').replace(/[\s:–-]+$/, '').trim();
    if (!desc) desc = pendingDesc;
    if (!desc) { const after = text.slice(pick.index + pick.tok.length).replace(MONEY, ' ').replace(/\s+/g, ' ').trim(); desc = after; }
    desc = desc || 'Sem descrição';
    const nd = norm(desc);

    let s = sign, incerto = false;
    if (!s && colSign) s = colSign;
    if (!s && signedDoc) s = 1;   // vale mais que um título "Saídas" perdido no resumo do topo
    if (!s && section) s = section;
    if (!s) {
      if (IN_WORDS.test(nd) && !OUT_WORDS.test(nd)) { s = 1; incerto = 'palavra'; }  // "recebido", "crédito"…
      else if (OUT_WORDS.test(nd)) s = -1;
      else { s = 1; incerto = 'sem-sinal'; }                                       // não dá para saber
    }
    const valor = s * Math.round(v * 100) / 100;
    const key = `${curDate}|${valor}|${desc}`;
    seen[key] = (seen[key] || 0) + 1;
    last = { data: curDate, valor, descricao: desc, ref: 'pdf:' + key + '|' + seen[key], incerto, page: l.page };
    itens.push(last); lastIdx = idx; pendingDesc = '';
  });
  if (!itens.length) throw new ExtratoError('pdfvazio');
  return { formato: 'PDF', banco, itens: itens.map(({ page, ...i }) => i) };
}
