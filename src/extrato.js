// Lê extratos bancários (OFX ou CSV) e devolve os lançamentos com valor com sinal:
// positivo = entrou dinheiro, negativo = saiu. Funções puras, testáveis fora do iPhone.

const BANCOS = {
  '001': 'Banco do Brasil', '033': 'Santander', '104': 'Caixa', '237': 'Bradesco', '341': 'Itaú',
  '260': 'Nubank', '077': 'Inter', '336': 'C6 Bank', '380': 'PicPay', '212': 'Banco Original',
  '290': 'PagBank', '323': 'Mercado Pago', '748': 'Sicredi', '756': 'Sicoob', '422': 'Safra', '655': 'Neon',
};

export class ExtratoError extends Error {}

/** Decodifica o arquivo: UTF-8, ou Windows-1252 (comum em OFX de bancos brasileiros). */
export function decodeBytes(buf) {
  const bytes = new Uint8Array(buf);
  const head = String.fromCharCode(...bytes.slice(0, 8));
  if (head.startsWith('%PDF')) throw new ExtratoError('pdf');
  if (head.startsWith('PK') || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw new ExtratoError('excel');
  let txt = new TextDecoder('utf-8').decode(bytes);
  if (txt.includes('�') || /CHARSET:\s*1252/i.test(txt.slice(0, 600))) txt = new TextDecoder('windows-1252').decode(bytes);
  return txt.replace(/^﻿/, '');
}

/** "1.234,56" | "1234.56" | "-R$ 1.234,56" | "1,234.56" | "50,00 C" -> número com sinal */
export function parseAmount(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return NaN;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }               // (100,00) = negativo
  if (/\s*D$/i.test(s)) { sign = -1; s = s.replace(/\s*D$/i, ''); }       // "50,00 D" = débito
  s = s.replace(/\s*C$/i, '');                                             // "50,00 C" = crédito
  s = s.replace(/R\$|\s| /g, '');
  if (s.startsWith('-')) { sign *= -1; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (s.endsWith('-')) { sign *= -1; s = s.slice(0, -1); }
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');                                               // "1.500" = mil e quinhentos
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return sign * Math.round(Number(s) * 100) / 100;
}

/** "01/12/2026" | "01/12/26" | "2026-12-01" | "01-12-2026" | "20261201..." -> "2026-12-01" */
export function parseDate(raw) {
  const s = String(raw ?? '').trim();
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return valid(y, m[2], m[1]); }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return valid(m[1], m[2], m[3]);
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return valid(m[1], m[2], m[3]);
  return null;
}
function valid(y, mo, d) {
  const M = Number(mo), D = Number(d);
  if (M < 1 || M > 12 || D < 1 || D > 31) return null;
  return `${y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`;
}

const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

/** Detecta o formato e lê. Devolve { formato, banco, itens: [{ data, valor, descricao, ref }] } */
export function parseStatement(text) {
  if (/<OFX>|OFXHEADER|<STMTTRN>/i.test(text)) return parseOFX(text);
  return parseCSV(text);
}

// ---------------------------------------------------------------- OFX
export function parseOFX(text) {
  if (/<CREDITCARDMSGSRSV1>|<CCSTMTRS>/i.test(text)) throw new ExtratoError('cartao');
  const tag = (b, t) => { const m = b.match(new RegExp('<' + t + '>([^<\\r\\n]*)', 'i')); return m ? m[1].trim() : ''; };
  const bankId = tag(text, 'BANKID').replace(/^0+(?=\d{3}$)/, '').padStart(3, '0');
  const banco = tag(text, 'ORG') || BANCOS[bankId] || '';
  const blocks = text.split(/<STMTTRN>/i).slice(1).map(b => b.split(/<\/STMTTRN>/i)[0]);
  const itens = [];
  blocks.forEach((b, i) => {
    const data = parseDate(tag(b, 'DTPOSTED'));
    let valor = parseAmount(tag(b, 'TRNAMT'));
    if (!data || !isFinite(valor) || valor === 0) return;
    const tipo = tag(b, 'TRNTYPE').toUpperCase();
    if (tipo === 'DEBIT' && valor > 0) valor = -valor;                     // banco que manda débito sem sinal
    const descricao = [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).filter((v, j, a) => a.indexOf(v) === j).join(' - ') || 'Sem descrição';
    itens.push({ data, valor, descricao, ref: 'ofx:' + (tag(b, 'FITID') || `${data}|${valor}|${descricao}|${i}`) });
  });
  if (!itens.length) throw new ExtratoError('vazio');
  return { formato: 'OFX', banco, itens };
}

// ---------------------------------------------------------------- CSV
function splitLine(line, sep) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === sep && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(c => c.trim());
}
function detectSep(lines) {
  const cands = [';', ',', '\t', '|'];
  let best = ';', score = -1;
  for (const sep of cands) {
    const counts = lines.slice(0, 30).map(l => splitLine(l, sep).length).filter(n => n > 1);
    if (!counts.length) continue;
    // separador que dá o mesmo número de colunas em mais linhas
    const freq = {}; counts.forEach(n => { freq[n] = (freq[n] || 0) + 1; });
    const s = Math.max(...Object.values(freq)) * 10 + Math.max(...counts);
    if (s > score) { score = s; best = sep; }
  }
  return best;
}

export function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) throw new ExtratoError('vazio');
  const sep = detectSep(lines);
  const rows = lines.map(l => splitLine(l, sep));

  // procura a linha de cabeçalho (alguns bancos colocam informações da conta antes)
  let hi = -1, col = null;
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    const h = rows[i].map(norm);
    if (h.includes('title') && h.includes('amount') && !h.some(x => x.startsWith('valor'))) throw new ExtratoError('cartao'); // fatura Nubank
    const date = h.findIndex(x => /^(data|date|dt\b|dia)/.test(x));
    const valor = h.findIndex(x => /^(valor|value|amount|quantia|montante)/.test(x) && !/saldo/.test(x));
    const cred = h.findIndex(x => /(credito|entradas?$)/.test(x) && !/data/.test(x));
    const deb = h.findIndex(x => /(debito|saidas?$)/.test(x) && !/data/.test(x));
    if (date >= 0 && (valor >= 0 || cred >= 0)) {
      const desc = h.map((x, j) => (/(descri|histor|lancamento|title|memo|detalhe|estabelecimento|nome)/.test(x) && j !== date ? j : -1)).filter(j => j >= 0);
      const tipo = h.findIndex(x => /^(tipo|d\/c|dc|c\/d|natureza|cd)$/.test(x));
      hi = i; col = { date, valor, cred, deb, desc, tipo };
      break;
    }
  }
  if (hi < 0) {
    // sem cabeçalho: 1ª coluna com data, 1ª coluna com número depois dela é o valor (a última costuma ser o saldo)
    const sample = rows.find(r => r.some(c => parseDate(c)));
    if (!sample) throw new ExtratoError('formato');
    const date = sample.findIndex(c => parseDate(c));
    const valor = sample.findIndex((c, j) => j > date && /\d/.test(c) && isFinite(parseAmount(c)) && !parseDate(c));
    if (valor < 0) throw new ExtratoError('formato');
    col = { date, valor, cred: -1, deb: -1, desc: sample.map((c, j) => (j !== date && j !== valor && !isFinite(parseAmount(c)) ? j : -1)).filter(j => j >= 0), tipo: -1 };
  }

  const itens = [];
  const seen = {};
  rows.slice(hi + 1).forEach(r => {
    const data = parseDate(r[col.date]);
    if (!data) return;
    let valor;
    if (col.valor >= 0 && r[col.valor] !== undefined && r[col.valor] !== '') valor = parseAmount(r[col.valor]);
    else {
      const c = col.cred >= 0 ? parseAmount(r[col.cred]) : NaN;
      const d = col.deb >= 0 ? parseAmount(r[col.deb]) : NaN;
      valor = isFinite(c) && c !== 0 ? Math.abs(c) : isFinite(d) && d !== 0 ? -Math.abs(d) : NaN;
    }
    if (!isFinite(valor) || valor === 0) return;
    if (col.tipo >= 0) {
      const t = norm(r[col.tipo] || '');
      if (/^d|debito|saida/.test(t)) valor = -Math.abs(valor);
      else if (/^c|credito|entrada/.test(t)) valor = Math.abs(valor);
    }
    const descricao = col.desc.map(j => r[j]).filter(Boolean).join(' - ') || 'Sem descrição';
    if (/^saldo\b/i.test(norm(descricao))) return; // linhas de saldo não são movimentação
    const key = `${data}|${valor}|${descricao}`;
    seen[key] = (seen[key] || 0) + 1; // dois Pix iguais no mesmo dia são dois lançamentos
    itens.push({ data, valor, descricao, ref: 'csv:' + key + '|' + seen[key] });
  });
  if (!itens.length) throw new ExtratoError('vazio');
  return { formato: 'CSV', banco: '', itens };
}

// ---------------------------------------------------------------- entradas do mês
const SUSPEITO = /resgate|aplica[cç][aã]o|\brdb\b|\bcdb\b|poupan|caixinha|cofrinho|porquinho|mesma titularidade|entre contas|conta propria|estorno|devolu|cashback/i;
const RENDA_REAL = /rendimento|juros|dividend|\bjcp\b/i;
export function sugerirCategoria(desc) {
  if (/sal[aá]rio|folha|proventos|remunera|pagto sal|pgto sal|holerite/i.test(desc)) return 'Salário';
  if (/rendimento|juros|dividend|\bjcp\b/i.test(desc)) return 'Investimentos';
  return 'Outros';
}
/** Só as entradas (valor > 0) do mês pedido, com sugestão de marcar ou não. */
export function entradasDoMes(itens, mes) {
  const doMes = itens.filter(i => i.data.slice(0, 7) === mes);
  const entradas = doMes.filter(i => i.valor > 0).map(i => {
    const suspeito = SUSPEITO.test(i.descricao) && !RENDA_REAL.test(i.descricao); // rendimento/juros contam como entrada
    const semSinal = i.incerto === 'sem-sinal';
    const motivo = suspeito ? 'parece resgate, estorno ou transferência entre suas contas'
      : semSinal ? 'o extrato não diz se entrou ou saiu: confira'
      : i.incerto === 'palavra' ? 'identificado pela descrição: confira' : '';
    return { ...i, marcado: !suspeito && !semSinal, motivo, categoria: sugerirCategoria(i.descricao) };
  });
  // saídas do mês também voltam, desmarcadas: se o app leu uma entrada como saída, dá para corrigir
  const saidasLista = doMes.filter(i => i.valor < 0).map(i => ({ ...i, valor: Math.abs(i.valor), saida: true, marcado: false, motivo: '', categoria: sugerirCategoria(i.descricao) }));
  return { entradas, saidasLista, saidas: saidasLista.length, outrosMeses: itens.length - doMes.length };
}
