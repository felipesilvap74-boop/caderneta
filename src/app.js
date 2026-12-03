import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { LocalNotifications } from '@capacitor/local-notifications';
import { BiometricAuth, BiometryType } from '@aparajita/capacitor-biometric-auth';
import { buildXlsx, excelDate } from './xlsx.js';
import { buildReminders } from './reminders.js';
import { decodeBytes, parseStatement, entradasDoMes, ExtratoError } from './extrato.js';
import { pdfLines, parsePdfLines } from './extrato-pdf.js';
import { conciliar } from './conciliar.js';
import { graficoSobra, graficoCategoria } from './graficos.js';

// ---------------------------------------------------------------- constantes
const KEY = 'caderneta_v1';
const DEFAULT_CATS = [['Moradia', 'c1'], ['Contas', 'c2'], ['Alimentação', 'c3'], ['Transporte', 'c4'], ['Saúde', 'c5'], ['Educação', 'c6'], ['Lazer', 'c7'], ['Assinaturas', 'c8'], ['Compras', 'c9'], ['Outros', 'c10']];
const COLORS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11', 'c12'];
const FALLBACK_CAT = 'Outros';
const INCOME_CATS = ['Salário', 'Freela', 'Investimentos', 'Outros'];
const TABS = { resumo: 'Resumo', contas: 'Contas', lancamentos: 'Extrato', metas: 'Metas', ajustes: 'Ajustes' };
const REM_DIAS = [0, 1, 2, 3, 5, 7];
const BACKUP_DIAS = 30;
const LOCK_GRACE_MS = 30000; // volta em menos de 30 s não pede Face ID de novo
const isNative = Capacitor.isNativePlatform();
const plataforma = Capacitor.getPlatform(); // 'ios' | 'android' | 'web'
const isAndroid = plataforma === 'android';
const pareceIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isAndroid) document.documentElement.classList.add('android'); // ajustes de layout só do Android (ver style.css)
// Android (app ou navegador): cartões sem desfoque, para não aparecer retângulo preto ao rolar (ver style.css)
if (isAndroid || /Android/i.test(navigator.userAgent)) document.documentElement.classList.add('vidro-leve');
const APARELHO = plataforma === 'ios' || (plataforma === 'web' && pareceIOS) ? 'iPhone' : 'celular';
// onde liberar as notificações em cada sistema
const ONDE_NOTIF = isAndroid ? 'Configurações do celular → Apps → Caderneta → Notificações' : 'Ajustes do iPhone → Caderneta → Notificações';

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = v => (data.prefs.ocultar ? 'R$ •••' : BRL.format(Number(v) || 0));
const pctFmt = v => (Math.round(v * 1000) / 10).toLocaleString('pt-BR') + '%';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function parseMoney(s) {
  s = String(s || '').trim().replace(/[R$\s]/g, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // "1.500" = mil e quinhentos
  const n = Number(s);
  return isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}
const fmtInput = v => (v ? v.toFixed(2).replace('.', ',') : '');
function todayISO() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
const thisMonth = () => todayISO().slice(0, 7);
function shiftMonth(m, d) { const [y, mo] = m.split('-').map(Number); const dt = new Date(y, mo - 1 + d, 1); return dt.getFullYear() + '-' + pad(dt.getMonth() + 1); }
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
function monthName(m, style) {
  const [y, mo] = m.split('-').map(Number);
  const dt = new Date(y, mo - 1, 1);
  const short = dt.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  if (style === 'short') return cap(short) + ' ' + String(y).slice(2); // Dez 26
  if (style === 'header') return cap(short) + ' ' + y;                 // Dez 2026
  return cap(dt.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })); // Dezembro de 2026
}
const nomeMes = m => cap(new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1).toLocaleDateString('pt-BR', { month: 'long' })); // Novembro
const monthsBetween = (a, b) => { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); };
const daysInMonth = m => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo, 0).getDate(); };

// ---------------------------------------------------------------- dados
const defaultCats = () => DEFAULT_CATS.map(([nome, cor]) => ({ nome, cor }));
const defaultPrefs = () => ({ ocultar: false, bio: false, tema: 'auto', lembretes: { on: false, dias: 1, hora: '09:00' } });
const empty = () => ({
  versao: 1, renda: 0, limites: {}, fixos: [], pagos: {}, contas: [], lancamentos: [], metas: [], extratos: {}, fechamentos: {},
  categorias: defaultCats(), prefs: defaultPrefs(), ultimoBackup: null,
});
const num = v => (isFinite(Number(v)) ? Number(v) : 0);
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
function normalize(d) {
  if (!isObj(d)) return empty();
  const str = v => (typeof v === 'string' ? v : '');
  const fixos = (Array.isArray(d.fixos) ? d.fixos : []).filter(isObj).map(f => ({
    id: str(f.id) || uid(), nome: str(f.nome), valor: num(f.valor), dia: f.dia ? num(f.dia) : null,
    categoria: str(f.categoria) || FALLBACK_CAT, desde: str(f.desde) || null, ate: str(f.ate) || null,
  }));
  // contas avulsas (boletos, IPVA, parcelas): vencem numa data e são pagas uma vez
  const contas = (Array.isArray(d.contas) ? d.contas : []).filter(isObj).filter(c => /^\d{4}-\d{2}-\d{2}$/.test(c.vencimento)).map(c => ({
    id: str(c.id) || uid(), nome: str(c.nome), valor: num(c.valor), vencimento: c.vencimento,
    categoria: str(c.categoria) || FALLBACK_CAT, pago: !!c.pago, grupo: str(c.grupo) || null,
  }));
  const lancamentos = (Array.isArray(d.lancamentos) ? d.lancamentos : []).filter(isObj).map(t => ({
    id: str(t.id) || uid(), tipo: t.tipo === 'receita' ? 'receita' : 'despesa', descricao: str(t.descricao),
    valor: num(t.valor), data: /^\d{4}-\d{2}-\d{2}$/.test(t.data) ? t.data : todayISO(), categoria: str(t.categoria) || FALLBACK_CAT,
    ...(t.origem === 'extrato' ? { origem: 'extrato', ref: str(t.ref) } : {}),
  }));
  // categorias de despesa: as salvas, ou as padrão para quem vem da versão anterior
  let categorias = Array.isArray(d.categorias)
    ? d.categorias.filter(isObj).map(c => ({ nome: str(c.nome).trim().slice(0, 30), cor: COLORS.includes(c.cor) ? c.cor : 'c10' })).filter(c => c.nome)
    : defaultCats();
  const seen = new Set();
  categorias = categorias.filter(c => { const k = c.nome.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  const ensure = nome => { if (!seen.has(nome.toLowerCase())) { seen.add(nome.toLowerCase()); categorias.push({ nome, cor: 'c10' }); } };
  ensure(FALLBACK_CAT);
  fixos.forEach(f => ensure(f.categoria));
  contas.forEach(c => ensure(c.categoria));
  lancamentos.filter(t => t.tipo === 'despesa').forEach(t => ensure(t.categoria));
  return {
    versao: 1,
    renda: num(d.renda),
    limites: isObj(d.limites) ? Object.fromEntries(Object.entries(d.limites).map(([k, v]) => [k, num(v)]).filter(e => e[1] > 0)) : {},
    fixos,
    pagos: isObj(d.pagos) ? Object.fromEntries(Object.entries(d.pagos).filter(e => isObj(e[1]))) : {},
    contas,
    lancamentos,
    // meses com extrato importado: { 'AAAA-MM': { banco, em, semRenda } }
    extratos: isObj(d.extratos) ? Object.fromEntries(Object.entries(d.extratos).filter(([k, v]) => /^\d{4}-\d{2}$/.test(k) && isObj(v)).map(([k, v]) => [k, { banco: str(v.banco), em: str(v.em), semRenda: !!v.semRenda, ignorados: Array.isArray(v.ignorados) ? v.ignorados.filter(x => typeof x === 'string').slice(-800) : [], pagou: Array.isArray(v.pagou) ? v.pagou.filter(x => isObj(x) && typeof x.id === 'string' && (x.kind === 'fixa' || x.kind === 'avulsa')) : [] }])) : {},
    // meses fechados: { 'AAAA-MM': { em, guardado, metaId, dispensado } }
    fechamentos: isObj(d.fechamentos) ? Object.fromEntries(Object.entries(d.fechamentos).filter(([k, v]) => /^\d{4}-\d{2}$/.test(k) && isObj(v)).map(([k, v]) => [k, { em: str(v.em), guardado: num(v.guardado), metaId: str(v.metaId) || null, dispensado: !!v.dispensado }])) : {},
    metas: (Array.isArray(d.metas) ? d.metas : []).filter(isObj).map(g => ({
      id: str(g.id) || uid(), nome: str(g.nome), alvo: num(g.alvo), guardado: Math.max(0, num(g.guardado)),
      prazo: /^\d{4}-\d{2}$/.test(g.prazo) ? g.prazo : null,
      // histórico de "Guardar" e "Retirar": { id, tipo: 'guardar'|'retirar', valor, data, descricao, origem, mes }
      movs: (Array.isArray(g.movs) ? g.movs : []).filter(isObj).map(x => ({
        id: str(x.id) || uid(), tipo: x.tipo === 'retirar' ? 'retirar' : 'guardar', valor: Math.abs(num(x.valor)),
        data: /^\d{4}-\d{2}-\d{2}$/.test(x.data) ? x.data : todayISO(), descricao: str(x.descricao).slice(0, 80),
        origem: ['fechamento', 'ajuste', 'inicial'].includes(x.origem) ? x.origem : null, mes: /^\d{4}-\d{2}$/.test(x.mes) ? x.mes : null,
      })).filter(x => x.valor > 0),
    })),
    categorias,
    prefs: normPrefs(isObj(d.prefs) ? d.prefs : {}),
    ultimoBackup: str(d.ultimoBackup) || null,
  };
}

function normPrefs(p) {
  const L = isObj(p.lembretes) ? p.lembretes : {};
  return {
    ocultar: !!p.ocultar, bio: !!p.bio,
    tema: ['claro', 'escuro'].includes(p.tema) ? p.tema : 'auto',
    lembretes: { on: !!L.on, dias: REM_DIAS.includes(L.dias) ? L.dias : 1, hora: /^\d{2}:\d{2}$/.test(L.hora) ? L.hora : '09:00' },
  };
}

let data = empty();
let avisarCarregado; const carregado = new Promise(r => { avisarCarregado = r; }); // dados lidos do aparelho
const ui = { month: thisMonth(), tab: 'resumo', txFilter: 'todos', hist: 'barras', range: 6, catEvo: null };
try { const g = JSON.parse(localStorage.getItem('caderneta_graficos') || '{}'); if ([6, 12].includes(g.range)) ui.range = g.range; if (['barras', 'sobra'].includes(g.hist)) ui.hist = g.hist; } catch { /* sem localStorage */ }
const lembrarGraficos = () => { try { localStorage.setItem('caderneta_graficos', JSON.stringify({ range: ui.range, hist: ui.hist })); } catch { /* sem localStorage */ } };
const narrow = window.matchMedia('(max-width: 399px)');

const catNames = () => data.categorias.map(c => c.nome);
const catColor = nome => { const c = data.categorias.find(x => x.nome === nome); return `var(--${c ? c.cor : 'c10'})`; };

async function load() {
  try {
    const { value } = await Preferences.get({ key: KEY });
    if (value) data = normalize(JSON.parse(value));
  } catch (e) { console.error(e); toast('Não foi possível ler os dados salvos.'); }
}
let saveChain = Promise.resolve();
function commit() {
  render();
  const snapshot = JSON.stringify(data);
  saveChain = saveChain
    .then(() => Preferences.set({ key: KEY, value: snapshot }))
    .catch(e => { console.error(e); toast('Não foi possível salvar no aparelho.'); });
  scheduleSoon();
}
const hasData = () => data.fixos.length || data.contas.length || data.lancamentos.length || data.metas.length || data.renda > 0;

// ---------------------------------------------------------------- cálculos
function fixosDoMes(m) {
  return data.fixos
    .filter(f => (!f.desde || f.desde <= m) && (!f.ate || f.ate >= m))
    .sort((a, b) => (a.dia || 99) - (b.dia || 99) || a.nome.localeCompare(b.nome));
}
const txDoMes = m => data.lancamentos.filter(t => t.data.slice(0, 7) === m);
const dueDate = (m, dia) => (dia ? `${m}-${pad(Math.min(dia, daysInMonth(m)))}` : null);
function contasDoMes(m) {
  const pagos = data.pagos[m] || {};
  const fixas = fixosDoMes(m).map(f => ({ kind: 'fixa', id: f.id, nome: f.nome, valor: f.valor, categoria: f.categoria, due: dueDate(m, f.dia), pago: !!pagos[f.id] }));
  const avulsas = data.contas.filter(c => c.vencimento.slice(0, 7) === m).map(avulsaItem);
  return [...fixas, ...avulsas].sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.nome.localeCompare(b.nome));
}
const avulsaItem = c => ({ kind: 'avulsa', id: c.id, nome: c.nome, valor: c.valor, categoria: c.categoria, due: c.vencimento, pago: c.pago, grupo: c.grupo });
// contas avulsas de meses anteriores que ainda não foram pagas (aparecem como atrasadas no mês atual)
const atrasadasAntigas = m => (m !== thisMonth() ? [] : data.contas.filter(c => !c.pago && c.vencimento < m + '-01').map(avulsaItem));
function dayDiff(iso) {
  const [y, mo, d] = iso.split('-').map(Number); const t = new Date();
  return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5);
}
function addMonthsISO(iso, k) {
  const m = shiftMonth(iso.slice(0, 7), k);
  return `${m}-${pad(Math.min(Number(iso.slice(8, 10)), daysInMonth(m)))}`;
}
function calc(m) {
  const contas = contasDoMes(m);
  const pagos = data.pagos[m] || {};
  const fixTotal = contas.reduce((s, b) => s + b.valor, 0);
  const pagosList = contas.filter(b => b.pago);
  const fixPago = pagosList.reduce((s, b) => s + b.valor, 0);
  const tx = txDoMes(m);
  const desp = tx.filter(t => t.tipo === 'despesa');
  const varTotal = desp.reduce((s, t) => s + t.valor, 0);
  const recTotal = tx.filter(t => t.tipo === 'receita').reduce((s, t) => s + t.valor, 0);
  const ext = data.extratos[m];
  const entradas = (ext && ext.semRenda ? 0 : data.renda) + recTotal;
  const porCat = {};
  contas.forEach(b => { porCat[b.categoria] = (porCat[b.categoria] || 0) + b.valor; });
  desp.forEach(t => { porCat[t.categoria] = (porCat[t.categoria] || 0) + t.valor; });
  const gastos = fixTotal + varTotal;
  return { contas, pagos, fixTotal, fixPago, pagosN: pagosList.length, varTotal, recTotal, entradas, despN: desp.length, desp, porCat, gastos, sobra: entradas - gastos };
}
function sugestao(g) {
  const falta = Math.max(0, g.alvo - g.guardado);
  if (!falta || !g.prazo) return 0;
  const n = monthsBetween(thisMonth(), g.prazo) + 1;
  return n > 0 ? falta / n : falta;
}
// primeiro mês com registros: a renda não conta para meses antes de você começar a usar o app
const inicio = () => [thisMonth(), ...data.fixos.map(f => f.desde).filter(Boolean), ...data.contas.map(c => c.vencimento.slice(0, 7)), ...data.lancamentos.map(t => t.data.slice(0, 7))].sort()[0];
function mesesAntes(m, n) { const ini = inicio(); const out = []; for (let i = 1; i <= n; i++) { const x = shiftMonth(m, -i); if (x >= ini) out.push(x); } return out; }
function delta(cur, prev) {
  if (!prev && !cur) return { cls: 'flat', txt: '—' };
  if (!prev) return { cls: 'up', txt: 'novo' };
  const p = (cur - prev) / prev;
  if (Math.abs(p) < 0.01) return { cls: 'flat', txt: '= 0%' };
  return { cls: p > 0 ? 'up' : 'down', txt: (p > 0 ? '▲ ' : '▼ ') + pctFmt(Math.abs(p)) };
}

// ---------------------------------------------------------------- render
function render() {
  $('monthLabel').textContent = monthName(ui.month, narrow.matches ? 'short' : 'header'); // telas estreitas: "Dez 26"
  $('screenTitle').textContent = TABS[ui.tab];
  for (const t of Object.keys(TABS)) $('view-' + t).hidden = t !== ui.tab;
  document.querySelectorAll('.tabbar button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === ui.tab ? 'page' : 'false'));
  $('fab').hidden = ui.tab === 'ajustes';
  $('top').querySelector('.month').hidden = ui.tab === 'ajustes' || ui.tab === 'metas';
  const hidden = data.prefs.ocultar;
  $('eyeBtn').setAttribute('aria-pressed', String(hidden));
  $('eyeBtn').setAttribute('aria-label', hidden ? 'Mostrar valores' : 'Esconder valores');
  $('eyeOpen').toggleAttribute('hidden', hidden); $('eyeShut').toggleAttribute('hidden', !hidden); // ícones SVG: precisa do atributo
  const dark = isDark();
  $('themeMoon').toggleAttribute('hidden', dark); $('themeSun').toggleAttribute('hidden', !dark);
  $('themeBtn').setAttribute('aria-label', dark ? 'Mudar para tema claro' : 'Mudar para tema escuro');

  const c = calc(ui.month);
  renderSummary(c);
  if (ui.tab === 'resumo') { renderInstall(); renderFechaNudge(); renderNudge(); renderDonut(c); renderCompare(c); renderLimits(c); renderUpcoming(c); renderHistory(); renderCatEvo(); }
  if (ui.tab === 'contas') renderContas(c);
  if (ui.tab === 'lancamentos') renderTx();
  if (ui.tab === 'metas') renderGoals();
  if (ui.tab === 'ajustes') renderSettings();
}

function renderSummary(c) {
  $('sumIn').textContent = money(c.entradas);
  const ext = data.extratos[ui.month];
  $('sumInSub').textContent = ext ? `pelo extrato${ext.banco ? ' · ' + ext.banco : ''}` : c.recTotal ? `+ ${money(c.recTotal)} extras` : data.renda ? 'renda mensal' : 'defina em Ajustes';
  $('sumFix').textContent = money(c.fixTotal);
  $('sumFixSub').textContent = `${c.pagosN} de ${c.contas.length} pagas`;
  $('sumVar').textContent = money(c.varTotal);
  $('sumVarSub').textContent = `${c.despN} ${c.despN === 1 ? 'despesa' : 'despesas'}`;
  const left = $('sumLeft');
  left.textContent = money(c.sobra);
  left.className = 'big num ' + (c.sobra < 0 ? 'neg' : 'pos');
  const metaMensal = data.metas.reduce((s, g) => s + sugestao(g), 0);
  $('sumLeftSub').textContent = metaMensal ? `metas: ${money(metaMensal)}/mês` : 'entradas − gastos';

  const base = Math.max(c.entradas, c.gastos, 1);
  const parts = [['Contas', c.fixTotal, 'var(--c2)'], ['Variáveis', c.varTotal, 'var(--c3)'], ['Sobra', Math.max(0, c.sobra), 'var(--accent)']];
  $('alloc').innerHTML = parts.map(p => `<i style="width:${(p[1] / base * 100).toFixed(2)}%;background:${p[2]}"></i>`).join('');
  $('allocLegend').innerHTML = parts.map(p => `<span><span class="dot" style="background:${p[2]}"></span>${esc(p[0])} <span class="num">${Math.round(p[1] / base * 100)}%</span></span>`).join('')
    + (c.sobra < 0 ? `<span class="neg">Gastos passam das entradas em ${esc(money(-c.sobra))}</span>` : '');
}

// versão pelo link (Safari): ensina a colocar na Tela de Início, onde os dados ficam guardados no "app"
const standalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
const ehIOS = pareceIOS;
function renderInstall() {
  const el = $('installNudge');
  let dispensado = false;
  try { dispensado = localStorage.getItem('caderneta_instalar_ok') === '1'; } catch { /* sem localStorage */ }
  if (isNative || standalone() || !ehIOS || dispensado) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="nudge install"><span><b>Use como app:</b> toque em <span class="share-ico" aria-label="Compartilhar">⎙</span> <b>Compartilhar</b> e depois em <b>“Adicionar à Tela de Início”</b>. Abra sempre pelo ícone: é lá que seus dados ficam guardados.</span><button class="btn small" data-act="installOk">Entendi</button></div>`;
}

function renderNudge() {
  const el = $('backupNudge');
  const dias = data.ultimoBackup ? Math.floor((Date.now() - new Date(data.ultimoBackup).getTime()) / 864e5) : null;
  if (!hasData() || (dias !== null && dias < BACKUP_DIAS)) { el.innerHTML = ''; return; }
  const msg = dias === null ? `Você ainda não fez backup. Os dados ficam só neste ${APARELHO}.` : `Último backup há ${dias} dias.`;
  el.innerHTML = `<div class="nudge"><span>${esc(msg)}</span><button class="btn small primary" data-act="exportBackup">Fazer backup</button></div>`;
}

function renderDonut(c) {
  const entries = Object.entries(c.porCat).filter(e => e[1] > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, e) => s + e[1], 0);
  $('donutTotal').textContent = total ? money(total) : '';
  if (!total) { $('donut').innerHTML = `<div class="empty"><b>Nada gasto neste mês</b>Cadastre um gasto fixo ou lance uma despesa no botão +.</div>`; return; }
  const R = 52, C = 2 * Math.PI * R; let off = 0;
  const arcs = entries.map(([cat, v]) => {
    const len = v / total * C;
    const s = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${catColor(cat)}" stroke-width="22" stroke-dasharray="${Math.max(len - 1.5, 0.1)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"></circle>`;
    off += len; return s;
  }).join('');
  const legend = entries.map(([cat, v]) => `<div class="cat-top"><span><span class="dot" style="background:${catColor(cat)}"></span>${esc(cat)}</span><span class="num">${esc(money(v))} <span class="muted">${Math.round(v / total * 100)}%</span></span></div>`).join('');
  $('donut').innerHTML = `<div class="donut-wrap"><svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label="Gastos por categoria"><circle r="${R}" cx="70" cy="70" fill="none" stroke="var(--line)" stroke-width="22"></circle>${arcs}</svg><div class="cat-list">${legend}</div></div>`;
}

function renderCompare(c) {
  const prev = shiftMonth(ui.month, -1);
  $('compareTitle').textContent = `Comparado a ${monthName(prev, 'header')}`;
  if (prev < inicio()) { $('compare').innerHTML = '<div class="empty">A comparação aparece quando você tiver um mês anterior registrado.</div>'; return; }
  const p = calc(prev);
  const cats = [...new Set([...Object.keys(c.porCat), ...Object.keys(p.porCat)])]
    .map(k => ({ k, cur: c.porCat[k] || 0, prev: p.porCat[k] || 0 }))
    .sort((a, b) => Math.abs(b.cur - b.prev) - Math.abs(a.cur - a.prev)).slice(0, 5);
  const dt = delta(c.gastos, p.gastos);
  const head = `<div class="cmp-row"><span class="nm"><b>Gastos totais</b></span><span class="num">${esc(money(c.gastos))}</span><span class="delta ${dt.cls}">${esc(dt.txt)}</span></div>`;
  const rows = cats.map(r => { const d = delta(r.cur, r.prev); return `<div class="cmp-row"><span class="dot" style="background:${catColor(r.k)}"></span><span class="nm">${esc(r.k)}</span><span class="num">${esc(money(r.cur))}</span><span class="delta ${d.cls}">${esc(d.txt)}</span></div>`; }).join('');
  $('compare').innerHTML = `<div class="cmp">${head}${rows}</div>`;
}

function renderLimits(c) {
  const cats = catNames().filter(k => data.limites[k] > 0 || c.porCat[k] > 0);
  if (!cats.length) { $('catLimits').innerHTML = `<div class="empty"><b>Sem limites definidos</b>Defina quanto quer gastar no máximo por categoria.</div>`; return; }
  $('catLimits').innerHTML = cats.map(k => {
    const gasto = c.porCat[k] || 0, lim = data.limites[k] || 0;
    const pct = lim ? gasto / lim : 0;
    const color = !lim ? catColor(k) : pct > 1 ? 'var(--bad)' : pct > 0.85 ? 'var(--warn)' : 'var(--ok)';
    const right = lim ? `${esc(money(gasto))} <span class="muted">/ ${esc(money(lim))}</span>` : `${esc(money(gasto))}`;
    return `<div class="cat-item"><div class="cat-top"><span>${esc(k)}${lim && pct > 1 ? ' <span class="chip late">estourou</span>' : ''}</span><span class="num">${right}</span></div><div class="bar"><i style="width:${lim ? Math.min(pct * 100, 100) : 100}%;background:${color};${lim ? '' : 'opacity:.35'}"></i></div></div>`;
  }).join('');
}

function dueText(b) {
  if (!b.due) return 'sem dia de vencimento';
  const dm = b.due.slice(8, 10) + '/' + b.due.slice(5, 7);
  if (b.pago) return `venc. ${dm}`;
  const n = dayDiff(b.due);
  if (n < -1) return `venceu há ${-n} dias (${dm})`;
  if (n === -1) return `venceu ontem (${dm})`;
  if (n === 0) return 'vence hoje';
  if (n === 1) return 'vence amanhã';
  if (n <= 31) return `vence em ${n} dias (${dm})`;
  return `vence ${dm}`;
}
function contaRow(b) {
  const n = b.due && !b.pago ? dayDiff(b.due) : null;
  const tag = b.pago ? ' <span class="chip">paga</span>'
    : n !== null && n < 0 ? ' <span class="chip late">atrasada</span>'
    : n === 0 ? ' <span class="chip soon">hoje</span>' : n === 1 ? ' <span class="chip soon">amanhã</span>' : '';
  const edit = b.kind === 'fixa' ? 'editFix' : 'editConta';
  return `<div class="row tappable${b.pago ? ' is-paid' : ''}" data-act="${edit}" data-id="${esc(b.id)}">
    <button class="check ${b.pago ? 'on' : ''}" data-act="togglePago" data-kind="${b.kind}" data-id="${esc(b.id)}" aria-pressed="${b.pago}" aria-label="Marcar ${esc(b.nome)} como paga">${b.pago ? '✓' : ''}</button>
    <button class="name" data-act="${edit}" data-id="${esc(b.id)}"><b>${esc(b.nome)}</b><small>${esc(dueText(b))} · ${esc(b.categoria)}${b.kind === 'fixa' ? ' · ↻ todo mês' : ''}</small>${tag}</button>
    <div class="amount num">${esc(money(b.valor))}</div><span class="chev" aria-hidden="true">›</span></div>`;
}
function renderUpcoming(c) {
  const all = [...atrasadasAntigas(ui.month), ...c.contas];
  const pend = all.filter(b => !b.pago).slice(0, 4);
  if (!all.length) { $('upcoming').innerHTML = `<div class="empty"><b>Nenhuma conta</b>Cadastre aluguel, boletos e assinaturas na aba Contas.</div>`; return; }
  if (!pend.length) { $('upcoming').innerHTML = `<div class="empty"><b>Tudo pago neste mês</b>Nenhuma conta pendente.</div>`; return; }
  $('upcoming').innerHTML = pend.map(contaRow).join('');
}
function renderContas(c) {
  const m = ui.month, cur = m === thisMonth(), past = m < thisMonth();
  const all = [...atrasadasAntigas(m), ...c.contas];
  const pend = all.filter(b => !b.pago), pagas = all.filter(b => b.pago);
  const sum = l => l.reduce((s, b) => s + b.valor, 0);
  const tile = (t, list, sub, cls = '') => `<div class="kpi"><span class="label">${esc(t)}</span><span class="v num ${cls}">${esc(money(sum(list)))}</span><small>${esc(sub)}</small></div>`;
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
  let groups;
  if (cur) {
    const g = { atr: [], hoje: [], sem: [], depois: [], sd: [] };
    pend.forEach(b => {
      if (!b.due) return g.sd.push(b);
      const n = dayDiff(b.due);
      (n < 0 ? g.atr : n === 0 ? g.hoje : n <= 7 ? g.sem : g.depois).push(b);
    });
    groups = [['Atrasadas', g.atr, 'bad'], ['Vencem hoje', g.hoje, 'warn'], ['Próximos 7 dias', g.sem, ''], ['Mais para frente', g.depois, ''], ['Sem dia de vencimento', g.sd, '']];
    const prox = [...g.hoje, ...g.sem];
    $('contasSummary').innerHTML = tile('Atrasadas', g.atr, plural(g.atr.length, 'conta', 'contas'), g.atr.length ? 'neg' : '')
      + tile('Próximos 7 dias', prox, plural(prox.length, 'conta', 'contas'))
      + tile('Falta pagar', pend, `no mês, ${plural(pend.length, 'conta', 'contas')}`)
      + tile('Já pago', pagas, plural(pagas.length, 'conta', 'contas'), 'pos');
  } else {
    groups = [[past ? 'Não pagas' : 'A pagar', pend, past ? 'bad' : '']];
    $('contasSummary').innerHTML = tile('Total do mês', all, plural(all.length, 'conta', 'contas'))
      + tile(past ? 'Não pagas' : 'A pagar', pend, plural(pend.length, 'conta', 'contas'), past && pend.length ? 'neg' : '')
      + tile('Pagas', pagas, plural(pagas.length, 'conta', 'contas'), 'pos');
  }
  groups.push(['Pagas', pagas, 'ok']);
  renderRemindNudge(all.length);
  if (!all.length) {
    $('contasList').innerHTML = `<div class="panel empty"><b>Nenhuma conta em ${esc(monthName(m))}</b>Toque em + para cadastrar uma conta que vence uma vez (boleto, IPVA, parcela) ou todo mês (aluguel, luz, internet).</div>`;
    return;
  }
  $('contasList').innerHTML = groups.filter(g => g[1].length).map(([t, list, tone]) =>
    `<div class="group"><div class="group-head ${tone}"><span>${esc(t)}</span><span class="num">${list.length} · ${esc(money(sum(list)))}</span></div><div class="panel flush"><div class="rows">${list.map(contaRow).join('')}</div></div></div>`).join('');
}
function renderRemindNudge(n) {
  const el = $('remindNudge');
  if (!isNative || data.prefs.lembretes.on || !n) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="nudge"><span>Quer um aviso no ${APARELHO} antes de cada conta vencer?</span><button class="btn small primary" data-act="enableReminders">Ativar lembretes</button></div>`;
}

function renderTx() {
  const labels = { todos: 'Todos', despesa: 'Despesas', receita: 'Receitas' };
  $('txFilters').innerHTML = Object.keys(labels).map(f => `<button data-act="txFilter" data-f="${f}" class="${ui.txFilter === f ? 'on' : ''}">${labels[f]}</button>`).join('');
  const list = txDoMes(ui.month).filter(t => ui.txFilter === 'todos' || t.tipo === ui.txFilter).sort((a, b) => b.data.localeCompare(a.data));
  if (!list.length) { $('txList').innerHTML = `<div class="empty"><b>Sem lançamentos em ${esc(monthName(ui.month))}</b>Toque em + para registrar uma compra ou uma receita extra.</div>`; return; }
  $('txList').innerHTML = list.map(t => {
    const d = t.data.split('-').reverse().slice(0, 2).join('/');
    const neg = t.tipo === 'despesa';
    return `<div class="row tappable" data-act="editTx" data-id="${esc(t.id)}"><span class="dot" style="background:${neg ? catColor(t.categoria) : 'var(--ok)'};width:12px;height:12px;margin:0"></span>
      <button class="name" data-act="editTx" data-id="${esc(t.id)}"><b>${esc(t.descricao)}</b><small><span class="num">${esc(d)}</span> · ${esc(t.categoria)}</small>${t.origem === 'extrato' ? ' <span class="chip">extrato</span>' : ''}</button>
      <div class="amount num ${neg ? '' : 'pos'}">${neg ? '−' : '+'} ${esc(money(t.valor))}</div><span class="chev" aria-hidden="true">›</span></div>`;
  }).join('');
}

function renderGoals() {
  if (!data.metas.length) { $('goalList').innerHTML = `<div class="panel empty"><b>Nenhuma meta ainda</b>Toque em + para criar uma meta como “Reserva de emergência” ou “Viagem”.</div>`; return; }
  const tm = thisMonth();
  $('goalList').innerHTML = data.metas.slice().sort((a, b) => (a.prazo || '9999').localeCompare(b.prazo || '9999')).map(g => {
    const pct = g.alvo ? Math.min(g.guardado / g.alvo, 1) : 0;
    const falta = Math.max(0, g.alvo - g.guardado);
    const vencida = g.prazo && g.prazo < tm && falta > 0;
    const line = falta === 0 ? '<span class="pos">Meta atingida</span>'
      : g.prazo ? (vencida ? `<span class="neg">Prazo passou · faltam ${esc(money(falta))}</span>` : `Guarde <b class="num">${esc(money(sugestao(g)))}</b>/mês`)
      : `Faltam <b class="num">${esc(money(falta))}</b>`;
    return `<div class="panel goal">
      <div class="panel-head"><h3>${esc(g.nome)}</h3><span class="muted" style="font-size:.82rem">${esc(g.prazo ? monthName(g.prazo) : 'sem prazo')}</span></div>
      <div class="pct num" style="color:${falta === 0 ? 'var(--ok)' : 'var(--ink)'}">${Math.round(pct * 100)}%</div>
      <div class="bar"><i style="width:${pct * 100}%;background:var(--accent)"></i></div>
      <div class="meta-line"><span class="num">${esc(money(g.guardado))} <span class="muted">de ${esc(money(g.alvo))}</span></span><span>${line}</span></div>
      <div class="btn-row"><button class="btn small primary" data-act="deposit" data-id="${esc(g.id)}">Guardar</button><button class="btn small" data-act="withdraw" data-id="${esc(g.id)}">Retirar</button><button class="link" data-act="editGoal" data-id="${esc(g.id)}" style="margin-left:auto">Editar</button></div>
      ${movsDoCartao(g)}
    </div>`;
  }).join('');
}

// ---------------------------------------------------------------- movimentações das metas
const r2 = v => Math.round(v * 100) / 100;
const sinalMov = x => (x.tipo === 'retirar' ? -x.valor : x.valor);
// mais recentes primeiro (no mesmo dia, a última registrada primeiro)
const movsOrdenadas = g => g.movs.map((x, i) => ({ x, i })).sort((a, b) => b.x.data.localeCompare(a.x.data) || b.i - a.i).map(o => o.x);
// o que já estava guardado antes do histórico começar (metas criadas antes desta versão)
const antesDoHistorico = g => r2(g.guardado - g.movs.reduce((a, x) => a + sinalMov(x), 0));
function movRow(g, x) {
  const d = x.data.split('-').reverse().slice(0, 2).join('/');
  const guardar = x.tipo === 'guardar';
  const chip = x.origem === 'fechamento' ? ' <span class="chip">fechamento</span>' : x.origem === 'ajuste' ? ' <span class="chip">ajuste</span>' : '';
  return `<div class="row tappable" data-act="editMov" data-id="${esc(g.id)}" data-mov="${esc(x.id)}"><span class="dot" style="background:${guardar ? 'var(--ok)' : 'var(--bad)'};width:12px;height:12px;margin:0"></span>
    <button class="name" data-act="editMov" data-id="${esc(g.id)}" data-mov="${esc(x.id)}"><b>${esc(x.descricao || (guardar ? 'Dinheiro guardado' : 'Dinheiro retirado'))}</b><small><span class="num">${esc(d)}</span>${x.descricao ? ` · ${guardar ? 'guardado' : 'retirado'}` : ''}</small>${chip}</button>
    <div class="amount num ${guardar ? 'pos' : ''}">${guardar ? '+' : '−'} ${esc(money(x.valor))}</div><span class="chev" aria-hidden="true">›</span></div>`;
}
const antesRow = v => `<div class="row is-base"><span class="dot" style="background:var(--muted);opacity:.45;width:12px;height:12px;margin:0"></span><div class="name"><b>Já estava guardado</b><small>antes do histórico</small></div><div class="amount num muted">${esc(money(v))}</div></div>`;
function movsDoCartao(g) {
  const movs = movsOrdenadas(g);
  if (!movs.length) return '<p class="note movs-vazio">Quando você guardar ou retirar, a movimentação aparece aqui.</p>';
  const antes = antesDoHistorico(g);
  return `<div class="movs"><div class="movs-head"><span>Movimentações</span>${movs.length > 3 ? `<button class="link" data-act="verMovs" data-id="${esc(g.id)}">Ver todas (${movs.length})</button>` : ''}</div>
    <div class="rows">${movs.slice(0, 3).map(x => movRow(g, x)).join('')}${movs.length <= 3 && antes > 0.004 ? antesRow(antes) : ''}</div></div>`;
}
function openMovs(g) {
  const porMes = {};
  movsOrdenadas(g).forEach(x => { (porMes[x.data.slice(0, 7)] = porMes[x.data.slice(0, 7)] || []).push(x); });
  const grupos = Object.keys(porMes).sort().reverse().map(m => {
    const liq = r2(porMes[m].reduce((a, x) => a + sinalMov(x), 0));
    return `<div class="group"><div class="group-head"><span>${esc(monthName(m))}</span><span class="num">${liq >= 0 ? '+' : '−'} ${esc(money(Math.abs(liq)))}</span></div><div class="panel flush"><div class="rows">${porMes[m].map(x => movRow(g, x)).join('')}</div></div></div>`;
  }).join('');
  const antes = antesDoHistorico(g);
  openSheet({
    title: g.nome, readOnly: true,
    body: `<p class="note">Guardado: <b class="num">${esc(money(g.guardado))}</b> de ${esc(money(g.alvo))}. Toque numa movimentação para editar ou excluir.</p>${grupos}
      ${antes > 0.004 ? `<div class="panel flush"><div class="rows">${antesRow(antes)}</div></div>` : ''}`,
  });
}
function removerMov(gid, mid) {
  const meta = data.metas.find(x => x.id === gid);
  const x = meta && meta.movs.find(y => y.id === mid);
  if (!x) return;
  const saldo = r2(meta.guardado - sinalMov(x));
  if (saldo < -0.004) { toast(`Não dá para excluir: a meta ficaria negativa em ${money(-saldo)}. Exclua antes a retirada.`); return; }
  meta.guardado = Math.max(0, saldo);
  meta.movs = meta.movs.filter(y => y.id !== mid);
  if (x.origem === 'fechamento' && x.mes && data.fechamentos[x.mes]) data.fechamentos[x.mes] = { ...data.fechamentos[x.mes], guardado: 0, metaId: null };
  closeSheet(); commit(); toast('Movimentação excluída');
}

// meses do gráfico: os últimos 6 ou 12 até o mês escolhido, a partir do primeiro mês com registros
function mesesGrafico() {
  const ini = inicio(), out = [];
  for (let i = ui.range - 1; i >= 0; i--) { const m = shiftMonth(ui.month, -i); if (m >= ini) out.push(m); }
  return out;
}
const rotuloMes = m => (ui.range > 6 ? nomeMes(m).slice(0, 3) : monthName(m, 'short'));
function periodoTxt(meses) {
  const a = meses[0], b = meses[meses.length - 1];
  const fmt = m => `${nomeMes(m).slice(0, 3)}/${m.slice(2, 4)}`;
  return meses.length > 1 ? `${fmt(a)} a ${fmt(b)}` : fmt(b);
}
function renderHistory() {
  document.querySelectorAll('[data-act="range"]').forEach(b => b.classList.toggle('on', Number(b.dataset.n) === ui.range));
  document.querySelectorAll('[data-act="histMode"]').forEach(b => b.classList.toggle('on', b.dataset.m === ui.hist));
  const meses = mesesGrafico();
  const rows = meses.map(m => { const c = calc(m); return { m, ent: c.entradas, gas: c.gastos, sobra: c.sobra }; });
  if (!rows.some(r => r.ent || r.gas)) { $('history').innerHTML = '<div class="empty">O histórico aparece aqui conforme você usa o app.</div>'; return; }
  if (ui.hist === 'sobra') {
    const pontos = rows.map(r => ({ rotulo: rotuloMes(r.m), valor: r.sobra, atual: r.m === ui.month, parcial: r.m === thisMonth() }));
    const pos = rows.filter(r => r.sobra >= 0).length;
    const ult = rows[rows.length - 1].m;
    $('history').innerHTML = graficoSobra(pontos, { fmt: money, oculto: data.prefs.ocultar, id: 'hs' })
      + `<p class="chart-cap">${esc(periodoTxt(meses))} · sobrou dinheiro em ${pos} de ${rows.length} ${rows.length === 1 ? 'mês' : 'meses'}${ult === thisMonth() && rows.length > 1 ? ` · tracejado: ${esc(nomeMes(ult).toLowerCase())} até agora` : ''}</p>`;
    return;
  }
  const max = Math.max(1, ...rows.map(r => Math.max(r.ent, r.gas)));
  const n = rows.length;
  const W = 320, H = 150, top = 10, bottom = 24, left = 4, colW = (W - left) / n, bw = Math.min(14, colW * 0.32), ch = H - top - bottom;
  const bars = rows.map((r, i) => {
    const x = left + i * colW + colW / 2;
    const he = r.ent / max * ch, hg = r.gas / max * ch;
    const cur = r.m === ui.month;
    return `<rect x="${x - bw - 1}" y="${top + ch - he}" width="${bw}" height="${Math.max(he, 0)}" rx="3" fill="var(--accent)" opacity="${cur ? 1 : 0.55}"></rect>
      <rect x="${x + 1}" y="${top + ch - hg}" width="${bw}" height="${Math.max(hg, 0)}" rx="3" fill="${r.gas > r.ent ? 'var(--bad)' : 'var(--c3)'}" opacity="${cur ? 1 : 0.55}"></rect>
      <text x="${x}" y="${H - 6}" text-anchor="middle" font-size="${n > 6 ? 10 : 11}" fill="${cur ? 'var(--ink)' : 'var(--muted)'}" font-weight="${cur ? 700 : 400}">${esc(rotuloMes(r.m))}</text>`;
  }).join('');
  $('history').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Entradas e gastos por mês"><line x1="0" x2="${W}" y1="${top + ch}" y2="${top + ch}" stroke="var(--line)"></line>${bars}</svg>
    <div class="alloc-legend" style="margin:6px 0 0"><span><span class="dot" style="background:var(--accent)"></span>Entradas</span><span><span class="dot" style="background:var(--c3)"></span>Gastos</span><span><span class="dot" style="background:var(--bad)"></span>Gastos acima das entradas</span></div>
    <p class="chart-cap">${esc(periodoTxt(meses))}</p>`;
}

// evolução de uma categoria ao longo dos meses
function renderCatEvo() {
  const meses = mesesGrafico();
  const porMes = meses.map(m => calc(m).porCat);
  const totais = {};
  porMes.forEach(pc => Object.entries(pc).forEach(([k, v]) => { totais[k] = (totais[k] || 0) + v; }));
  const cats = Object.keys(totais).filter(k => totais[k] > 0).sort((a, b) => totais[b] - totais[a]);
  const sel = $('catEvoSel');
  if (!cats.length) { sel.hidden = true; $('catEvo').innerHTML = '<div class="empty">Quando você tiver gastos, dá para ver aqui como cada categoria muda de um mês para o outro.</div>'; return; }
  sel.hidden = false;
  if (!cats.includes(ui.catEvo)) {
    const doMes = porMes[porMes.length - 1] || {};
    ui.catEvo = cats.slice().sort((a, b) => (doMes[b] || 0) - (doMes[a] || 0))[0];
  }
  sel.innerHTML = cats.map(k => `<option ${k === ui.catEvo ? 'selected' : ''}>${esc(k)}</option>`).join('');
  const k = ui.catEvo;
  const pontos = meses.map((m, i) => ({ rotulo: rotuloMes(m), valor: porMes[i][k] || 0, atual: m === ui.month }));
  // média dos meses anteriores ao escolhido (o último do gráfico)
  const antes = pontos.slice(0, -1);
  const media = antes.length ? antes.reduce((a, p) => a + p.valor, 0) / antes.length : 0;
  const atual = pontos[pontos.length - 1];
  const andamento = ui.month === thisMonth();
  let comp = '';
  if (antes.length && media > 0) {
    const d = delta(atual.valor, media);
    if (d.cls === 'up') comp = `<span class="delta up">${andamento ? 'já ' : ''}${esc(d.txt)} acima</span>`;
    else if (!andamento) comp = d.cls === 'down' ? `<span class="delta down">${esc(d.txt)} abaixo</span>` : '<span class="delta flat">na média</span>';
  }
  $('catEvo').innerHTML = graficoCategoria(pontos, { media, cor: catColor(k), fmt: money, oculto: data.prefs.ocultar })
    + `<p class="chart-cap">${esc(nomeMes(ui.month))}${andamento ? ' até agora' : ''}: <b class="num">${esc(money(atual.valor))}</b>${antes.length ? ` · média dos ${antes.length === 1 ? 'mês anterior' : `${antes.length} meses anteriores`}: ${esc(money(media))}` : ''} ${comp}</p>`;
}

// ---------------------------------------------------------------- fechar o mês
// mês para fechar: o anterior (se ainda não foi fechado) ou o atual, no último dia
function mesParaFechar() {
  const tm = thisMonth(), prev = shiftMonth(tm, -1);
  const temDados = m => m >= inicio() && (() => { const c = calc(m); return c.entradas > 0 || c.gastos > 0; })();
  if (!data.fechamentos[prev] && temDados(prev)) return { m: prev, ultimoDia: false };
  if (new Date().getDate() === daysInMonth(tm) && !data.fechamentos[tm] && temDados(tm)) return { m: tm, ultimoDia: true };
  return null;
}
function renderFechaNudge() {
  const el = $('fechaNudge');
  const f = mesParaFechar();
  if (!f || (ui.month !== thisMonth() && ui.month !== f.m)) { el.innerHTML = ''; return; }
  const txt = f.ultimoDia ? `<b>Hoje é o último dia de ${esc(nomeMes(f.m))}.</b> Feche o mês e guarde a sobra numa meta.`
    : `<b>${esc(nomeMes(f.m))} terminou.</b> Veja como foi o mês e guarde a sobra numa meta.`;
  el.innerHTML = `<div class="nudge fecha"><span>${txt}</span><div class="btn-row"><button class="btn small primary" data-act="openFechamento" data-m="${f.m}">Ver fechamento</button><button class="btn small" data-act="dispensarFechamento" data-m="${f.m}">Agora não</button></div></div>`;
}
function openFechamento(m) {
  const c = calc(m);
  const prevM = shiftMonth(m, -1);
  const p = prevM >= inicio() ? calc(prevM) : null;
  const f = data.fechamentos[m];
  const taxa = c.entradas > 0 ? c.sobra / c.entradas : null;
  const fraseSobra = c.entradas <= 0 && c.gastos <= 0 ? 'Nenhum registro neste mês.'
    : c.sobra >= 0 ? (taxa !== null ? `Sobraram ${pctFmt(taxa)} do que entrou.` : 'Sem entradas registradas.')
    : `Você gastou ${money(-c.sobra)} a mais do que entrou.`;
  const kpi = (t, v, s, cls = '') => `<div class="kpi"><span class="label">${esc(t)}</span><span class="v num ${cls}">${esc(v)}</span><small>${s}</small></div>`;
  const vsAnt = (cur, ant, maisEhBom) => {
    if (!p) return 'sem mês anterior';
    const d = delta(cur, ant);
    const bom = d.cls === 'flat' ? 'flat' : (d.cls === 'up') === maisEhBom ? 'down' : 'up';
    return `<span class="delta ${bom}">${esc(d.txt)}</span> vs ${esc(nomeMes(prevM).slice(0, 3))}`;
  };
  const top = Object.entries(c.porCat).filter(e => e[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const topHtml = top.length ? `<p class="sec-title">Onde mais gastou</p><div class="panel"><div class="cat-list">${top.map(([k, v]) => {
    const d = p ? delta(v, p.porCat[k] || 0) : null;
    return `<div class="cat-item"><div class="cat-top"><span><span class="dot" style="background:${catColor(k)}"></span>${esc(k)}</span><span class="num">${esc(money(v))} ${d && d.cls !== 'flat' ? `<span class="delta ${d.cls}">${esc(d.txt)}</span>` : ''}</span></div><div class="bar"><i style="width:${(v / top[0][1] * 100).toFixed(1)}%;background:${catColor(k)}"></i></div></div>`;
  }).join('')}</div></div>` : '';
  const abertas = c.contas.filter(b => !b.pago);
  const contasHtml = abertas.length ? `<div class="nudge"><span>${abertas.length} conta${abertas.length === 1 ? '' : 's'} sem marcar como paga: ${esc(abertas.slice(0, 3).map(b => b.nome).join(', '))}${abertas.length > 3 ? '…' : ''}</span><button type="button" class="btn small" data-act="verContasMes" data-m="${m}">Ver</button></div>` : '';
  const fechado = !!(f && !f.dispensado), jaGuardou = !!(f && f.guardado > 0);
  const quando = f ? new Date(f.em).toLocaleDateString('pt-BR', { day: 'numeric', month: 'numeric' }) : '';
  const metaUsada = jaGuardou ? data.metas.find(g => g.id === f.metaId) : null;
  const podeGuardar = !jaGuardou && c.sobra > 0 && data.metas.length > 0;
  let status = '', guardar = '';
  if (jaGuardou) status = `<div class="nudge ok"><span>✓ Mês fechado em ${esc(quando)}: <b class="num">${esc(money(f.guardado))}</b> guardado${metaUsada ? ` em <b>${esc(metaUsada.nome)}</b>` : ''}.</span></div>`;
  else if (fechado) status = `<div class="nudge ok"><span>✓ Mês fechado em ${esc(quando)}${c.sobra > 0 ? ', sem guardar a sobra' : ''}.</span></div>`;
  if (podeGuardar) {
    const sug = data.metas.slice().sort((x, y) => (x.prazo || '9999').localeCompare(y.prazo || '9999')).find(g => g.guardado < g.alvo) || data.metas[0];
    guardar = `<p class="sec-title">Guardar a sobra</p>
      <label for="fcMeta">Em qual meta<select id="fcMeta">${data.metas.map(g => `<option value="${esc(g.id)}" ${g.id === sug.id ? 'selected' : ''}>${esc(g.nome)} (${esc(money(g.guardado))} de ${esc(money(g.alvo))})</option>`).join('')}</select></label>
      <label for="fcValor">Quanto guardar (R$)<input id="fcValor" inputmode="decimal" value="${esc(fmtInput(Math.round(c.sobra * 100) / 100))}"></label>`;
  } else if (!jaGuardou && c.sobra > 0) {
    guardar = `<div class="nudge"><span>Crie uma meta (reserva, viagem…) para guardar a sobra de ${esc(money(c.sobra))}.</span><button type="button" class="btn small primary" data-act="novaMetaFecha">Criar meta</button></div>`;
  } else if (!jaGuardou && (c.entradas > 0 || c.gastos > 0)) {
    guardar = '<p class="note">Sem sobra para guardar neste mês. As categorias acima mostram por onde começar a economizar.</p>';
  }
  const corpo = `${status}<div class="kpi fecha-hero"><span class="label">Sobra de ${esc(nomeMes(m))}</span><span class="v num ${c.sobra < 0 ? 'neg' : 'pos'}">${esc(money(c.sobra))}</span><small>${esc(fraseSobra)}</small></div>
    <div class="kpis">
      ${kpi('Entradas', money(c.entradas), vsAnt(c.entradas, p ? p.entradas : 0, true))}
      ${kpi('Gastos', money(c.gastos), vsAnt(c.gastos, p ? p.gastos : 0, false))}
    </div>
    ${topHtml}${contasHtml}${guardar}`;
  const titulo = `Fechamento de ${nomeMes(m)}`;
  const btnFechar = rotulo => `<button type="button" class="btn block" data-act="fecharSemGuardar" data-m="${m}">${rotulo}</button>`;
  if (!podeGuardar) { openSheet({ title: titulo, readOnly: true, body: corpo + (fechado ? '' : btnFechar('Fechar o mês')) }); return; }
  openSheet({
    title: titulo,
    submitLabel: 'Guardar na meta',
    headLabel: 'Guardar',
    body: corpo + (fechado ? '' : `<div class="danger-zone">${btnFechar('Fechar sem guardar')}</div>`),
    onSubmit() {
      const v = parseMoney(val('fcValor'));
      const meta = data.metas.find(g => g.id === val('fcMeta'));
      if (!meta) { toast('Escolha a meta.'); return false; }
      if (!(v > 0)) { toast('Informe um valor maior que zero.'); return false; }
      meta.guardado = r2(meta.guardado + v);
      meta.movs.push({ id: uid(), tipo: 'guardar', valor: r2(v), data: todayISO(), descricao: `Sobra de ${nomeMes(m).toLowerCase()}`, origem: 'fechamento', mes: m });
      data.fechamentos[m] = { em: new Date().toISOString(), guardado: v, metaId: meta.id, dispensado: false };
      commit(); toast(`${money(v)} guardado em ${meta.nome}`);
    },
  });
}

function renderSettings() {
  const inc = $('incomeInput');
  const hidden = data.prefs.ocultar;
  inc.disabled = hidden;
  inc.placeholder = hidden ? 'Valores escondidos (toque no olho)' : 'Ex.: 5.000,00';
  if (document.activeElement !== inc) inc.value = hidden ? '' : fmtInput(data.renda);
  $('incomeForm').querySelector('button').disabled = hidden;

  const label = bioInfo ? bioInfo.label : 'Face ID';
  $('bioTitle').textContent = `Bloquear com ${label}`;
  const sw = $('bioSwitch');
  sw.setAttribute('aria-checked', String(data.prefs.bio));
  sw.disabled = !isNative;
  $('bioNote').textContent = !isNative ? 'Disponível só no app instalado (não na versão pelo link).'
    : data.prefs.bio ? `O app pede ${bioArt()} ${label} ao abrir e quando você volta depois de ${LOCK_GRACE_MS / 1000} segundos fora.`
    : `Pede ${bioArt()} ${label} (ou ${isAndroid ? 'o PIN/padrão do celular' : 'o código do iPhone'}) para abrir o app.`;
  $('hideSwitch').setAttribute('aria-checked', String(hidden));
  const tm = thisMonth(), ext = data.extratos[tm];
  const nExt = data.lancamentos.filter(t => t.origem === 'extrato' && t.data.slice(0, 7) === tm);
  const nE = nExt.filter(t => t.tipo === 'receita'), nD = nExt.filter(t => t.tipo === 'despesa');
  const soma = l => money(l.reduce((s, t) => s + t.valor, 0));
  $('extUndo').hidden = !ext;
  $('extInfo').textContent = ext
    ? `${monthName(tm)}: ${nE.length} entrada(s) (${soma(nE)})${ext.semRenda ? ' no lugar da renda fixa' : ''}, ${nD.length} gasto(s) (${soma(nD)})${ext.pagou.length ? ` e ${ext.pagou.length} conta(s) marcada(s) como paga(s)` : ''}. Importado em ${new Date(ext.em).toLocaleDateString('pt-BR')}.`
    : `Importe o extrato da conta (PDF, OFX ou CSV) e o app lança o que entrou e o que saiu em ${monthName(tm)}.`;
  const L = data.prefs.lembretes;
  $('remSwitch').setAttribute('aria-checked', String(L.on));
  $('remSwitch').disabled = !isNative;
  $('remDias').value = String(L.dias);
  if (document.activeElement !== $('remHora')) $('remHora').value = L.hora;
  $('remOpts').hidden = !L.on; $('remTest').hidden = !isNative;
  $('remNote').textContent = !isNative ? 'Disponível só no app instalado (não na versão pelo link).'
    : reminders.denied ? `Notificações bloqueadas. Libere em ${ONDE_NOTIF}.`
    : L.on ? (reminders.count === null ? 'Agendando…' : `${reminders.count} ${reminders.count === 1 ? 'aviso agendado' : 'avisos agendados'} para os próximos 3 meses.`)
    : `Notificação no ${APARELHO} para cada conta que ainda não foi paga.`;
  document.querySelectorAll('#themeSeg input').forEach(r => { r.checked = r.value === data.prefs.tema; });
  $('catsInfo').textContent = `${data.categorias.length} categorias de despesa. Crie, renomeie e escolha a cor de cada uma.`;
  $('backupInfo').textContent = data.ultimoBackup
    ? `Último backup: ${new Date(data.ultimoBackup).toLocaleDateString('pt-BR')}. Os dados ficam salvos só neste ${APARELHO}.`
    : `Você ainda não fez backup. Os dados ficam salvos só neste ${APARELHO}.`;
}

// ---------------------------------------------------------------- toast
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }

// ---------------------------------------------------------------- sheet (formulários e telas por cima)
let sheetSubmit = null;
function openSheet({ title, body, submitLabel = 'Salvar', headLabel, onSubmit, focus, readOnly }) {
  let fullBody = body, head;
  if (readOnly) {
    head = `<span class="link" aria-hidden="true"></span><h2>${esc(title)}</h2><button type="button" class="link right" data-act="closeSheet">Fechar</button>`;
  } else {
    // botão grande de salvar no fim do formulário: fica visível mesmo com o teclado aberto
    const saveBtn = `<button type="submit" class="btn primary block">${esc(submitLabel)}</button>`;
    const cut = body.indexOf('<div class="danger-zone">');
    fullBody = cut >= 0 ? body.slice(0, cut) + saveBtn + body.slice(cut) : body + saveBtn;
    head = `<button type="button" class="link" data-act="closeSheet">Cancelar</button><h2>${esc(title)}</h2><button type="submit" class="link right">${esc(headLabel || (submitLabel.length <= 10 ? submitLabel : 'Salvar'))}</button>`;
  }
  $('sheet').innerHTML = `<form id="sheetForm" novalidate><div class="sheet-head">${head}</div><div class="sheet-body">${fullBody}</div></form>`;
  sheetSubmit = readOnly ? null : onSubmit;
  $('sheetBackdrop').hidden = false;
  document.body.style.overflow = 'hidden';
  $('sheet').querySelector('.sheet-body').scrollTop = 0;
  if (focus) setTimeout(() => { const el = $(focus); if (el) el.focus(); }, 60);
}
function closeSheet() { $('sheetBackdrop').hidden = true; $('sheet').innerHTML = ''; sheetSubmit = null; document.body.style.overflow = ''; }
$('sheet').addEventListener('submit', e => {
  e.preventDefault();
  if (!sheetSubmit) return;
  const r = sheetSubmit(e.target);
  if (r === false) return;
  closeSheet();
  if (typeof r === 'function') r(); // abre a próxima tela (ex.: volta para a lista de categorias)
});
$('sheetBackdrop').addEventListener('click', e => { if (e.target === $('sheetBackdrop')) closeSheet(); });

const options = (list, sel) => list.map(c => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('');
const val = id => ($(id) ? $(id).value : '');

// ---------------------------------------------------------------- gastos fixos
function openFix(f) {
  openSheet({
    title: f ? 'Editar conta fixa' : 'Nova conta fixa',
    submitLabel: f ? 'Salvar alterações' : 'Adicionar conta fixa',
    focus: f ? null : 'fNome',
    body: `<label for="fNome">Nome<input id="fNome" value="${esc(f ? f.nome : '')}" placeholder="Aluguel, internet…" autocomplete="off"></label>
      <div class="grid2"><label for="fValor">Valor (R$)<input id="fValor" inputmode="decimal" value="${esc(f ? fmtInput(f.valor) : '')}" placeholder="0,00"></label>
      <label for="fDia">Vence dia<input id="fDia" inputmode="numeric" value="${esc(f && f.dia ? f.dia : '')}" placeholder="10"></label></div>
      <label for="fCat">Categoria<select id="fCat">${options(catNames(), f ? f.categoria : catNames()[0])}</select></label>
      ${f ? `<p class="note">Conta de todo mês. Alterar o valor muda todos os meses em que ela aparece.</p>
      <div class="danger-zone"><button type="button" class="btn danger" data-act="delFix" data-id="${esc(f.id)}">Remover conta fixa</button>
      <p class="note" style="margin-top:8px">Ele deixa de aparecer a partir de ${esc(monthName(ui.month))}. Os meses anteriores continuam como estavam.</p></div>` : ''}`,
    onSubmit() {
      const nome = val('fNome').trim();
      const valor = parseMoney(val('fValor'));
      const dia = parseInt(val('fDia'), 10);
      if (!nome) { toast('Dê um nome para o gasto.'); return false; }
      if (!(valor > 0)) { toast('Informe um valor maior que zero.'); return false; }
      const fields = { nome, valor, dia: dia >= 1 && dia <= 31 ? dia : null, categoria: val('fCat') };
      if (f) { Object.assign(data.fixos.find(x => x.id === f.id), fields); toast('Conta fixa atualizada'); }
      else { data.fixos.push({ id: uid(), ...fields, desde: ui.month, ate: null }); toast('Conta fixa adicionada'); }
      commit();
    },
  });
}
function removeFix(id) {
  const f = data.fixos.find(x => x.id === id);
  if (!f) return;
  if (!f.desde || f.desde >= ui.month) data.fixos = data.fixos.filter(x => x.id !== id);
  else f.ate = shiftMonth(ui.month, -1);
  closeSheet(); commit(); toast('Conta fixa removida');
}

// ---------------------------------------------------------------- lançamentos
function openTx(t) {
  const tipo = t ? t.tipo : 'despesa';
  const defDate = t ? t.data : (ui.month === thisMonth() ? todayISO() : ui.month + '-01');
  openSheet({
    title: t ? 'Editar lançamento' : 'Novo lançamento',
    submitLabel: t ? 'Salvar alterações' : 'Adicionar lançamento',
    focus: t ? null : 'tDesc',
    body: `<div class="seg" role="radiogroup" aria-label="Tipo">
        <label><input type="radio" name="tTipo" value="despesa" ${tipo === 'despesa' ? 'checked' : ''}>Despesa</label>
        <label><input type="radio" name="tTipo" value="receita" ${tipo === 'receita' ? 'checked' : ''}>Receita</label></div>
      <label for="tDesc">Descrição<input id="tDesc" value="${esc(t ? t.descricao : '')}" placeholder="Mercado, Uber, freela…" autocomplete="off"></label>
      <div class="grid2"><label for="tValor">Valor (R$)<input id="tValor" inputmode="decimal" value="${esc(t ? fmtInput(t.valor) : '')}" placeholder="0,00"></label>
      <label for="tData">Data<input id="tData" type="date" value="${esc(defDate)}"></label></div>
      <label for="tCat">Categoria<select id="tCat">${options(tipo === 'despesa' ? catNames() : INCOME_CATS, t ? t.categoria : null)}</select></label>
      ${t ? `<div class="danger-zone"><button type="button" class="btn danger" data-act="delTx" data-id="${esc(t.id)}">Excluir lançamento</button></div>` : ''}`,
    onSubmit(form) {
      const tipoSel = form.querySelector('input[name="tTipo"]:checked').value;
      const descricao = val('tDesc').trim();
      const valor = parseMoney(val('tValor'));
      const dataISO = val('tData');
      if (!descricao) { toast('Escreva uma descrição.'); return false; }
      if (!(valor > 0)) { toast('Informe um valor maior que zero.'); return false; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dataISO)) { toast('Escolha a data.'); return false; }
      const fields = { tipo: tipoSel, descricao, valor, data: dataISO, categoria: val('tCat') };
      if (t) Object.assign(data.lancamentos.find(x => x.id === t.id), fields);
      else data.lancamentos.push({ id: uid(), ...fields });
      commit();
      const m = dataISO.slice(0, 7);
      toast(m !== ui.month ? `Salvo em ${monthName(m)}` : t ? 'Lançamento atualizado' : 'Lançamento salvo');
    },
  });
}
$('sheet').addEventListener('change', e => {
  if (e.target.name === 'ext' && extPreview) atualizarTotaisExtrato();
  if (e.target.classList.contains('ext-cat') && extPreview) extPreview.itens[Number(e.target.dataset.i)].categoria = e.target.value;
  if (e.target.name === 'kTipo') {
    const fixa = e.target.value === 'fixa';
    $('sheet').querySelectorAll('.only-avulsa').forEach(el => { el.hidden = fixa; });
    $('sheet').querySelectorAll('.only-fixa').forEach(el => { el.hidden = !fixa; });
    $('kTipoNote').textContent = fixa ? 'Aluguel, luz, internet, academia: aparece em todos os meses a partir deste.' : 'Boleto, IPVA, conserto, compra parcelada no boleto…';
    $('kNome').placeholder = fixa ? 'Aluguel, internet…' : 'IPVA, boleto da loja…';
  }
  if (e.target.name === 'tTipo') { $('tCat').innerHTML = options(e.target.value === 'despesa' ? catNames() : INCOME_CATS); }
  if (e.target.name === 'mTipo') {
    const t = e.target.value === 'retirar' ? 'retirar' : 'guardar';
    if ($('mDesc')) $('mDesc').placeholder = PH_MOV[t];
    if (!$('mEdit')) $('sheet').querySelectorAll('button[type="submit"]').forEach(btn => { btn.textContent = t === 'guardar' ? 'Guardar' : 'Retirar'; });
  }
});

// ---------------------------------------------------------------- contas a vencer
function openNovaConta() {
  const defDue = ui.month === thisMonth() ? todayISO() : `${ui.month}-10`;
  openSheet({
    title: 'Nova conta',
    submitLabel: 'Adicionar conta',
    focus: 'kNome',
    body: `<div class="seg" role="radiogroup" aria-label="Repetição">
        <label><input type="radio" name="kTipo" value="avulsa" checked>Uma vez</label>
        <label><input type="radio" name="kTipo" value="fixa">Todo mês</label></div>
      <p class="note" id="kTipoNote">Boleto, IPVA, conserto, compra parcelada no boleto…</p>
      <label for="kNome">Nome<input id="kNome" placeholder="IPVA, boleto da loja…" autocomplete="off"></label>
      <div class="grid2"><label for="kValor">Valor (R$)<input id="kValor" inputmode="decimal" placeholder="0,00"></label>
        <label for="kVenc" class="only-avulsa">Vencimento<input id="kVenc" type="date" value="${esc(defDue)}"></label>
        <label for="kDia" class="only-fixa" hidden>Vence todo dia<input id="kDia" inputmode="numeric" placeholder="10"></label></div>
      <div class="grid2"><label for="kCat">Categoria<select id="kCat">${options(catNames(), catNames().includes('Contas') ? 'Contas' : catNames()[0])}</select></label>
        <label for="kParc" class="only-avulsa">Parcelas<input id="kParc" inputmode="numeric" value="1"></label></div>
      <p class="note only-avulsa">Com mais de 1 parcela, cada uma vence no mesmo dia dos meses seguintes.</p>`,
    onSubmit(form) {
      const tipo = form.querySelector('input[name="kTipo"]:checked').value;
      const nome = val('kNome').trim();
      const valor = parseMoney(val('kValor'));
      const categoria = val('kCat');
      if (!nome) { toast('Dê um nome para a conta.'); return false; }
      if (!(valor > 0)) { toast('Informe um valor maior que zero.'); return false; }
      if (tipo === 'fixa') {
        const dia = parseInt(val('kDia'), 10);
        data.fixos.push({ id: uid(), nome, valor, dia: dia >= 1 && dia <= 31 ? dia : null, categoria, desde: ui.month, ate: null });
        commit(); toast('Conta fixa adicionada'); return;
      }
      const venc = val('kVenc');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)) { toast('Escolha a data de vencimento.'); return false; }
      const n = Math.min(60, Math.max(1, parseInt(val('kParc'), 10) || 1));
      const grupo = n > 1 ? uid() : null;
      for (let i = 0; i < n; i++) {
        data.contas.push({ id: uid() + i, nome: n > 1 ? `${nome} (${i + 1}/${n})` : nome, valor, vencimento: addMonthsISO(venc, i), categoria, pago: false, grupo });
      }
      commit();
      const m = venc.slice(0, 7);
      toast(n > 1 ? `${n} parcelas adicionadas` : m === ui.month ? 'Conta adicionada' : `Conta adicionada em ${monthName(m)}`);
    },
  });
}
function openConta(c) {
  if (!c) return;
  const futuras = c.grupo ? data.contas.filter(x => x.grupo === c.grupo && !x.pago && x.vencimento >= c.vencimento).length : 0;
  openSheet({
    title: 'Editar conta',
    submitLabel: 'Salvar alterações',
    body: `<label for="kNome">Nome<input id="kNome" value="${esc(c.nome)}" autocomplete="off"></label>
      <div class="grid2"><label for="kValor">Valor (R$)<input id="kValor" inputmode="decimal" value="${esc(fmtInput(c.valor))}"></label>
        <label for="kVenc">Vencimento<input id="kVenc" type="date" value="${esc(c.vencimento)}"></label></div>
      <label for="kCat">Categoria<select id="kCat">${options(catNames(), c.categoria)}</select></label>
      <p class="note">${c.pago ? 'Esta conta está marcada como paga.' : 'Toque no quadrado da lista para marcar como paga.'}</p>
      <div class="danger-zone"><div class="btn-row">
        <button type="button" class="btn danger" data-act="delConta" data-id="${esc(c.id)}">Excluir conta</button>
        ${futuras > 1 ? `<button type="button" class="btn danger" data-act="delContaGrupo" data-id="${esc(c.id)}">${futuras === 2 ? 'Excluir esta e a próxima' : `Excluir esta e as próximas ${futuras - 1}`}</button>` : ''}
      </div></div>`,
    onSubmit() {
      const nome = val('kNome').trim();
      const valor = parseMoney(val('kValor'));
      const venc = val('kVenc');
      if (!nome) { toast('Dê um nome para a conta.'); return false; }
      if (!(valor > 0)) { toast('Informe um valor maior que zero.'); return false; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)) { toast('Escolha a data de vencimento.'); return false; }
      Object.assign(c, { nome, valor, vencimento: venc, categoria: val('kCat') });
      commit(); toast('Conta atualizada');
    },
  });
}
function removeConta(id, grupoTodo) {
  const c = data.contas.find(x => x.id === id);
  if (!c) return;
  data.contas = grupoTodo
    ? data.contas.filter(x => !(x.grupo === c.grupo && !x.pago && x.vencimento >= c.vencimento))
    : data.contas.filter(x => x.id !== id);
  closeSheet(); commit(); toast(grupoTodo ? 'Parcelas excluídas' : 'Conta excluída');
}

// ---------------------------------------------------------------- extrato do banco (só o mês atual)
const EXT_ERROS = {
  pdfimagem: ['Esse PDF é uma imagem', 'O arquivo não tem texto (parece foto ou digitalização), então não dá para ler os valores. Baixe o extrato direto do app ou site do banco.'],
  pdfvazio: ['Não achei lançamentos nesse PDF', 'Confira se é o extrato da <b>conta</b>, e não a fatura do cartão ou um comprovante.'],
  pdferro: ['Não consegui abrir esse PDF', 'O arquivo pode estar corrompido. Baixe o extrato de novo no app ou site do banco.'],
  excel: ['Esse arquivo é do Excel', 'Exporte o extrato em <b>OFX</b> no app do banco. Se só tiver Excel, abra a planilha e salve como <b>CSV</b>.'],
  cartao: ['Essa é a fatura do cartão', 'Para puxar o que você recebeu, importe o extrato da <b>conta</b>, não a fatura do cartão de crédito.'],
  vazio: ['Não achei lançamentos nesse arquivo', 'Confira se é o extrato da conta e exporte de novo em <b>OFX</b> ou <b>CSV</b>.'],
  formato: ['Não consegui ler esse arquivo', 'Exporte o extrato da conta em <b>OFX</b> (de preferência) ou <b>CSV</b> no app ou site do banco.'],
};
let extPreview = null;
function avisoExtrato(titulo, html, extra = '') {
  openSheet({ title: 'Importar extrato', readOnly: true,
    body: `<div class="panel"><h2>${esc(titulo)}</h2><p class="note">${html}</p>${extra}</div>
      <p class="note">Como fazer: no app ou site do banco, abra o <b>Extrato</b> da conta, escolha o período que inclui este mês e exporte em <b>PDF</b>, <b>OFX</b> ou <b>CSV</b>. Salve no app Arquivos e depois toque em “Importar extrato” aqui.</p>
      <button type="button" class="btn primary block" data-act="importExtrato">Escolher outro arquivo</button>` });
}
$('extratoFile').addEventListener('change', async e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (String.fromCharCode(...bytes.slice(0, 5)) === '%PDF-') { await importarPdf(bytes); return; }
    conferirExtrato(parseStatement(decodeBytes(bytes)));
  } catch (err) { erroExtrato(err); }
});
function erroExtrato(err) {
  if (err instanceof ExtratoError) { const [t, h] = EXT_ERROS[err.message] || EXT_ERROS.formato; avisoExtrato(t, h); }
  else { console.error(err); avisoExtrato(...EXT_ERROS.formato); }
}
// o leitor de PDF (pdf.js, da Mozilla) só é carregado quando você escolhe um PDF
let pdfjsP = null;
function loadPdfjs() {
  if (!pdfjsP) {
    const url = new URL('vendor/pdf.min.mjs', location.href).href;
    pdfjsP = import(url).then(m => { m.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', location.href).href; return m; })
      .catch(err => { pdfjsP = null; throw err; });
  }
  return pdfjsP;
}
async function importarPdf(bytes, senha) {
  toast('Lendo o extrato…');
  let lines;
  try {
    const pdfjs = await loadPdfjs();
    lines = await pdfLines(pdfjs, bytes.slice(), senha); // cópia: o leitor consome o arquivo
  } catch (err) {
    if (err && err.name === 'PasswordException') { pedirSenhaPdf(bytes, err.code === 2); return; }
    if (err instanceof ExtratoError) throw err;
    console.error(err); throw new ExtratoError('pdferro');
  }
  ultimoPdf = lines;
  try {
    conferirExtrato(parsePdfLines(lines, { anoPadrao: Number(thisMonth().slice(0, 4)) }));
  } catch (err) {
    if (err instanceof ExtratoError && err.message === 'cartao') {
      // se o app se enganou, dá para ler mesmo assim
      avisoExtrato(EXT_ERROS.cartao[0], EXT_ERROS.cartao[1], '<button type="button" class="btn block" data-act="forcePdf" style="margin-top:12px">Não é fatura, ler mesmo assim</button>');
      return;
    }
    throw err;
  }
}
let ultimoPdf = null;
function lerPdfMesmoAssim() {
  if (!ultimoPdf) return;
  closeSheet();
  try { conferirExtrato(parsePdfLines(ultimoPdf, { anoPadrao: Number(thisMonth().slice(0, 4)), ignorarFatura: true })); }
  catch (err) { erroExtrato(err); }
}
function pedirSenhaPdf(bytes, errada) {
  openSheet({
    title: 'PDF com senha',
    submitLabel: 'Abrir extrato',
    headLabel: 'Abrir',
    focus: 'pdfSenha',
    body: `<p class="note">${errada ? '<b class="neg">Senha errada.</b> Tente de novo.' : 'Esse extrato está protegido por senha.'} Muitos bancos usam parte do seu CPF. A senha costuma aparecer no e-mail ou no app do banco.</p>
      <label for="pdfSenha">Senha do PDF<input id="pdfSenha" type="password" autocomplete="off" autocapitalize="off"></label>`,
    onSubmit() {
      const senha = val('pdfSenha');
      if (!senha) { toast('Digite a senha.'); return false; }
      return () => importarPdf(bytes, senha).catch(erroExtrato);
    },
  });
}
function conferirExtrato(st) {
  const mes = thisMonth(); // só o mês atual
  const r = entradasDoMes(st.itens, mes);
  // já importados, ou já conferidos por você numa importação anterior
  const ja = new Set([...data.lancamentos.filter(t => t.ref).map(t => t.ref), ...((data.extratos[mes] && data.extratos[mes].ignorados) || [])]);
  const novasE = r.entradas.filter(x => !ja.has(x.ref));
  const novasS = r.saidasLista.filter(x => !ja.has(x.ref));
  const repetidas = r.entradas.length + r.saidasLista.length - novasE.length - novasS.length;
  if (!novasE.length && !novasS.length) {
    if (repetidas) {
      avisoExtrato('Esse extrato já foi importado', `Os ${repetidas} lançamentos de ${esc(monthName(mes))} desse arquivo já foram conferidos antes.`);
    } else {
      // mostra o período que o app encontrou no arquivo, para ver se o extrato é do mês certo
      const datas = st.itens.map(i => i.data).sort();
      const dBR = iso => iso.split('-').reverse().join('/');
      const porMes = Object.entries(st.itens.reduce((a, i) => { const m = i.data.slice(0, 7); a[m] = (a[m] || 0) + 1; return a; }, {}))
        .map(([m, n]) => `${monthName(m)}: ${n}`).join(' · ');
      avisoExtrato(`Nenhum lançamento de ${monthName(mes)} nesse extrato`,
        `O arquivo tem ${st.itens.length} lançamentos, de <b>${esc(dBR(datas[0]))}</b> a <b>${esc(dBR(datas[datas.length - 1]))}</b> (${esc(porMes)}). Baixe de novo escolhendo um período que inclua ${esc(monthName(mes))}.`);
    }
    return;
  }
  // casa com o que já existe no app: contas do mês a pagar e lançamentos que você digitou
  const contasAbertas = contasDoMes(mes).filter(b => !b.pago);
  const digitados = data.lancamentos.filter(t => t.origem !== 'extrato' && t.data.slice(0, 7) === mes);
  const c = conciliar({ entradas: novasE, saidas: novasS, contas: contasAbertas, lancamentos: digitados, categorias: catNames() });
  // entrada com o mesmo valor da renda fixa é o salário, mesmo que o banco não escreva "salário"
  const ehSalario = x => data.renda > 0 && Math.abs(x.valor - data.renda) <= Math.max(1, data.renda * 0.01);
  extPreview = { st, mes, itens: [...c.entradas.map(x => ({ ...x, tipo: 'receita', categoria: ehSalario(x) ? 'Salário' : x.categoria })), ...c.saidas.map(x => ({ ...x, tipo: 'despesa' }))] };
  $('toast').hidden = true;
  openExtratoPreview(r, repetidas);
}
function marcados() {
  return [...$('sheet').querySelectorAll('input[name="ext"]:checked')].map(i => extPreview.itens[Number(i.value)]);
}
function atualizarTotaisExtrato() {
  const m = marcados();
  const ent = m.filter(x => x.tipo === 'receita'), sai = m.filter(x => x.tipo === 'despesa');
  $('extIn').textContent = BRL.format(ent.reduce((s, x) => s + x.valor, 0));
  $('extOut').textContent = BRL.format(sai.reduce((s, x) => s + x.valor, 0));
  $('extInN').textContent = `${ent.length} marcada${ent.length === 1 ? '' : 's'}`;
  $('extOutN').textContent = `${sai.length} marcado${sai.length === 1 ? '' : 's'}`;
}
function openExtratoPreview(r, repetidas) {
  const { st, mes, itens } = extPreview;
  const fmt = v => BRL.format(v); // valores reais aqui, para você conferir
  const dm = x => esc(x.data.slice(8, 10) + '/' + x.data.slice(5, 7));
  const linha = (x, i) => {
    const out = x.tipo === 'despesa';
    let info;
    if (x.acao === 'pagar') info = `${dm(x)} · <span class="pay-tag">marca como paga: ${esc(x.conta.nome)}</span>`;
    else if (out) info = `${dm(x)} · <select class="ext-cat" data-i="${i}" aria-label="Categoria">${options(catNames(), x.categoria)}</select>`;
    else info = `${dm(x)} · ${esc(x.categoria)}`;
    return `<div class="ext-item${x.marcado ? '' : ' is-off'}">
      <input type="checkbox" name="ext" id="ext${i}" value="${i}" ${x.marcado ? 'checked' : ''}>
      <span class="ext-txt"><label for="ext${i}"><b>${esc(x.descricao)}</b></label><small>${info}${x.motivo ? `<br><span class="warn-txt">${esc(x.motivo)}</span>` : ''}</small></span>
      <label for="ext${i}" class="num ${out ? '' : 'pos'}">${out ? '− ' : '+ '}${esc(fmt(x.valor))}</label></div>`;
  };
  const ent = itens.map((x, i) => (x.tipo === 'receita' ? linha(x, i) : '')).join('');
  const sai = itens.map((x, i) => (x.tipo === 'despesa' ? linha(x, i) : '')).join('');
  const nE = itens.filter(x => x.tipo === 'receita').length, nS = itens.length - nE;
  const ign = [r.outrosMeses ? `${r.outrosMeses} lançamento(s) de outros meses` : '', repetidas ? `${repetidas} já conferido(s) antes` : ''].filter(Boolean).join(', ');
  const temEntrada = itens.some(x => x.tipo === 'receita' && x.marcado);
  openSheet({
    title: st.formato === 'PDF' ? 'Extrato (PDF)' : 'Extrato',
    submitLabel: 'Importar marcados',
    headLabel: 'Importar',
    body: `<p class="note">${esc(monthName(mes))}${st.banco ? ' · ' + esc(st.banco) : ''}. Confira e desmarque o que não quiser importar.</p>
      <div class="kpis">
        <div class="kpi"><span class="label">Entradas</span><span class="v num pos" id="extIn"></span><small id="extInN"></small></div>
        <div class="kpi"><span class="label">Saídas</span><span class="v num" id="extOut"></span><small id="extOutN"></small></div>
      </div>
      ${nE ? `<p class="sec-title">Entradas (${nE})</p><div class="panel flush ext-list">${ent}</div>` : ''}
      ${nE && data.renda > 0 ? `<label class="ext-item ext-renda"><input type="checkbox" id="extSemRenda" ${temEntrada ? 'checked' : ''}><span class="ext-txt"><b>O salário já está neste extrato</b><small>Não somar a renda fixa de ${esc(fmt(data.renda))} em ${esc(monthName(mes))}, para não contar duas vezes.</small></span></label>` : ''}
      ${nS ? `<p class="sec-title">Saídas (${nS})</p>
      <p class="note">Pagamentos das suas contas do mês só marcam a conta como paga. O resto vira gasto, com a categoria que você escolher.</p>
      <div class="panel flush ext-list">${sai}</div>` : ''}
      ${ign ? `<p class="note">Ignorados: ${esc(ign)}.</p>` : ''}`,
    onSubmit() {
      const m = marcados();
      if (!m.length) { toast('Marque pelo menos um lançamento.'); return false; }
      const prev = data.extratos[mes] || { pagou: [], ignorados: [] };
      const pagou = [...(prev.pagou || [])];
      let nRec = 0, nDesp = 0, nPag = 0;
      m.forEach(x => {
        if (x.tipo === 'despesa' && x.acao === 'pagar') {
          if (x.conta.kind === 'avulsa') { const c = data.contas.find(k => k.id === x.conta.id); if (c && !c.pago) { c.pago = true; pagou.push({ kind: 'avulsa', id: c.id }); nPag++; } }
          else { const p = { ...(data.pagos[mes] || {}) }; if (!p[x.conta.id]) { p[x.conta.id] = true; data.pagos[mes] = p; pagou.push({ kind: 'fixa', id: x.conta.id }); nPag++; } }
          return;
        }
        data.lancamentos.push({ id: uid(), tipo: x.tipo, descricao: x.descricao.slice(0, 120), valor: x.valor, data: x.data, categoria: x.categoria, origem: 'extrato', ref: x.ref });
        if (x.tipo === 'receita') nRec++; else nDesp++;
      });
      // tudo que apareceu nesta conferência não aparece de novo numa próxima importação
      const ignorados = [...(prev.ignorados || []), ...itens.map(x => x.ref)].slice(-800);
      data.extratos[mes] = { banco: st.banco || prev.banco || '', em: new Date().toISOString(), semRenda: $('extSemRenda') ? $('extSemRenda').checked : !!prev.semRenda, ignorados, pagou };
      extPreview = null;
      if (ui.month !== mes) ui.month = mes;
      commit();
      toast([nRec ? `${nRec} entrada${nRec === 1 ? '' : 's'}` : '', nDesp ? `${nDesp} gasto${nDesp === 1 ? '' : 's'}` : '', nPag ? `${nPag} conta${nPag === 1 ? '' : 's'} paga${nPag === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') + ' importado' + (nRec + nDesp + nPag === 1 ? '' : 's'));
    },
  });
  atualizarTotaisExtrato();
}
function undoExtrato() {
  const mes = thisMonth();
  const ext = data.extratos[mes];
  const n = data.lancamentos.filter(t => t.origem === 'extrato' && t.data.slice(0, 7) === mes).length;
  data.lancamentos = data.lancamentos.filter(t => !(t.origem === 'extrato' && t.data.slice(0, 7) === mes));
  // desmarca as contas que a importação tinha marcado como pagas
  (ext && ext.pagou || []).forEach(({ kind, id }) => {
    if (kind === 'avulsa') { const c = data.contas.find(k => k.id === id); if (c) c.pago = false; }
    else if (data.pagos[mes]) { const p = { ...data.pagos[mes] }; delete p[id]; data.pagos[mes] = p; }
  });
  delete data.extratos[mes];
  commit(); toast(`Importação desfeita (${n} lançamento${n === 1 ? '' : 's'} removido${n === 1 ? '' : 's'})`);
}

// ---------------------------------------------------------------- lembretes (notificações no celular)
const reminders = { count: null, denied: false };
let scheduleT = null;
function scheduleSoon() { if (!isNative) return; clearTimeout(scheduleT); scheduleT = setTimeout(scheduleReminders, 1200); }
async function scheduleReminders() {
  try {
    const pend = await LocalNotifications.getPending();
    if (pend.notifications.length) await LocalNotifications.cancel({ notifications: pend.notifications.map(n => ({ id: n.id })) });
    if (!data.prefs.lembretes.on) { reminders.count = 0; return; }
    const tm = thisMonth();
    const bills = [tm, shiftMonth(tm, 1), shiftMonth(tm, 2)].flatMap(contasDoMes); // próximos 3 meses
    const list = buildReminders(bills, { ...data.prefs.lembretes, ocultar: data.prefs.ocultar, fmt: v => BRL.format(v) });
    const notifications = list.map((n, i) => ({ id: 1000 + i, title: n.title, body: n.body, schedule: { at: n.at }, extra: { tab: 'contas' } }));
    const [hh, mi] = data.prefs.lembretes.hora.split(':').map(Number);
    [tm, shiftMonth(tm, 1), shiftMonth(tm, 2)].forEach((m, i) => {
      const at = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, daysInMonth(m), hh, mi);
      if (at.getTime() > Date.now() + 30000 && !data.fechamentos[m]) {
        notifications.push({ id: 900 + i, title: `Último dia de ${nomeMes(m)}`, body: 'Veja o fechamento do mês e guarde a sobra numa meta.', schedule: { at }, extra: { acao: 'fechamento', mes: m } });
      }
    });
    if (notifications.length) await LocalNotifications.schedule({ notifications });
    reminders.count = notifications.length;
    const perm = await LocalNotifications.checkPermissions();
    reminders.denied = perm.display !== 'granted';
  } catch (e) { console.error(e); }
  if (ui.tab === 'ajustes') renderSettings();
}
async function askNotifPermission() {
  try {
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') perm = await LocalNotifications.requestPermissions();
    reminders.denied = perm.display !== 'granted';
  } catch { reminders.denied = true; }
  return !reminders.denied;
}
async function toggleReminders() {
  if (!isNative) { toast('Os lembretes funcionam só no app instalado.'); return; }
  if (data.prefs.lembretes.on) { data.prefs.lembretes.on = false; commit(); toast('Lembretes desligados'); return; }
  if (!(await askNotifPermission())) { render(); toast(`Permita as notificações em ${ONDE_NOTIF}.`); return; }
  data.prefs.lembretes.on = true; commit(); toast('Lembretes ligados');
}
async function testReminder() {
  if (!isNative) { toast('Os lembretes funcionam só no app instalado.'); return; }
  if (!(await askNotifPermission())) { render(); toast(`Permita as notificações em ${ONDE_NOTIF}.`); return; }
  await LocalNotifications.schedule({ notifications: [{ id: 999, title: 'Lembrete de teste', body: 'É assim que a Caderneta avisa quando uma conta vai vencer.', schedule: { at: new Date(Date.now() + 5000) }, extra: { tab: 'contas' } }] });
  toast('Lembrete de teste em 5 segundos');
}
if (isNative) {
  LocalNotifications.addListener('localNotificationActionPerformed', ev => {
    const ex = (ev && ev.notification && ev.notification.extra) || {};
    carregado.then(() => { if (ex.acao === 'fechamento') { setTab('resumo'); openFechamento(ex.mes || thisMonth()); } else setTab('contas'); });
  });
  App.addListener('appStateChange', ({ isActive }) => { if (isActive) { render(); scheduleSoon(); } }); // virou o dia/mês: atualiza
}
$('remSwitch').onclick = () => toggleReminders();
$('remDias').addEventListener('change', e => { data.prefs.lembretes.dias = Number(e.target.value); commit(); toast('Lembretes atualizados'); });
$('remHora').addEventListener('change', e => {
  if (!/^\d{2}:\d{2}$/.test(e.target.value)) return;
  data.prefs.lembretes.hora = e.target.value; commit(); toast(`Lembretes às ${e.target.value}`);
});

// ---------------------------------------------------------------- metas
function openGoal(g) {
  openSheet({
    title: g ? 'Editar meta' : 'Nova meta',
    submitLabel: g ? 'Salvar alterações' : 'Criar meta',
    focus: g ? null : 'gNome',
    body: `<label for="gNome">Meta<input id="gNome" value="${esc(g ? g.nome : '')}" placeholder="Reserva de emergência" autocomplete="off"></label>
      <div class="grid2"><label for="gAlvo">Valor alvo (R$)<input id="gAlvo" inputmode="decimal" value="${esc(g ? fmtInput(g.alvo) : '')}" placeholder="10.000,00"></label>
      <label for="gGuardado">Já guardado (R$)<input id="gGuardado" inputmode="decimal" value="${esc(g ? fmtInput(g.guardado) : '')}" placeholder="0,00"></label></div>
      <label for="gPrazo">Prazo (opcional)<input id="gPrazo" type="month" value="${esc(g && g.prazo ? g.prazo : '')}"></label>
      ${g ? `<div class="danger-zone"><button type="button" class="btn danger" data-act="delGoal" data-id="${esc(g.id)}">Excluir meta</button></div>` : ''}`,
    onSubmit() {
      const nome = val('gNome').trim();
      const alvo = parseMoney(val('gAlvo'));
      const guardado = parseMoney(val('gGuardado')) || 0;
      if (!nome) { toast('Dê um nome para a meta.'); return false; }
      if (!(alvo > 0)) { toast('Informe o valor alvo.'); return false; }
      const novoGuardado = Math.max(0, r2(guardado));
      const fields = { nome, alvo, prazo: val('gPrazo') || null };
      if (g) {
        const meta = data.metas.find(x => x.id === g.id);
        const dif = r2(novoGuardado - meta.guardado);
        Object.assign(meta, fields);
        if (Math.abs(dif) >= 0.01) {
          meta.movs.push({ id: uid(), tipo: dif > 0 ? 'guardar' : 'retirar', valor: Math.abs(dif), data: todayISO(), descricao: 'Ajuste no valor guardado', origem: 'ajuste', mes: null });
          meta.guardado = novoGuardado;
        }
      } else {
        data.metas.push({ id: uid(), ...fields, guardado: novoGuardado, movs: novoGuardado > 0 ? [{ id: uid(), tipo: 'guardar', valor: novoGuardado, data: todayISO(), descricao: 'Valor inicial', origem: 'inicial', mes: null }] : [] });
      }
      commit(); toast(g ? 'Meta atualizada' : 'Meta criada');
    },
  });
}
const PH_MOV = { guardar: 'Sobra do mês, 13º, presente…', retirar: 'Emergência, compra, conserto…' };
function openMove(g, dir, mov) {
  const tipo = mov ? mov.tipo : dir < 0 ? 'retirar' : 'guardar';
  const rotulo = t => (mov ? 'Salvar alterações' : t === 'guardar' ? 'Guardar' : 'Retirar');
  openSheet({
    title: mov ? 'Editar movimentação' : g.nome,
    submitLabel: rotulo(tipo),
    focus: mov ? null : 'mValor',
    body: `<div class="seg" role="radiogroup" aria-label="Tipo">
        <label><input type="radio" name="mTipo" value="guardar" ${tipo === 'guardar' ? 'checked' : ''}>Guardar</label>
        <label><input type="radio" name="mTipo" value="retirar" ${tipo === 'retirar' ? 'checked' : ''}>Retirar</label></div>
      <div class="grid2"><label for="mValor">Valor (R$)<input id="mValor" inputmode="decimal" value="${esc(mov ? fmtInput(mov.valor) : '')}" placeholder="0,00"></label>
      <label for="mData">Data<input id="mData" type="date" value="${esc(mov ? mov.data : todayISO())}"></label></div>
      <label for="mDesc">Descrição (opcional)<input id="mDesc" value="${esc(mov ? mov.descricao : '')}" placeholder="${esc(PH_MOV[tipo])}" autocomplete="off" maxlength="80"></label>
      <p class="note">${mov ? `Meta ${esc(g.nome)}: ` : 'Guardado até agora: '}<b class="num">${esc(money(g.guardado))}</b> de ${esc(money(g.alvo))}.</p>
      ${mov ? `<input type="hidden" id="mEdit" value="1"><div class="danger-zone"><button type="button" class="btn danger" data-act="delMov" data-id="${esc(g.id)}" data-mov="${esc(mov.id)}">Excluir movimentação</button></div>` : ''}`,
    onSubmit(form) {
      const t = form.querySelector('input[name="mTipo"]:checked').value === 'retirar' ? 'retirar' : 'guardar';
      const v = r2(parseMoney(val('mValor')));
      const dataISO = val('mData');
      if (!(v > 0)) { toast('Informe um valor maior que zero.'); return false; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dataISO)) { toast('Escolha a data.'); return false; }
      const meta = data.metas.find(x => x.id === g.id);
      if (!meta) return;
      const atual = mov ? meta.movs.find(x => x.id === mov.id) : null;
      const novo = { tipo: t, valor: v, data: dataISO, descricao: val('mDesc').trim().slice(0, 80) };
      const saldo = r2(meta.guardado - (atual ? sinalMov(atual) : 0) + sinalMov(novo));
      if (saldo < -0.004) { toast(`Não dá para retirar mais do que está guardado (${money(r2(meta.guardado - (atual ? sinalMov(atual) : 0)))}).`); return false; }
      meta.guardado = Math.max(0, saldo);
      if (atual) {
        Object.assign(atual, novo);
        if (atual.origem === 'fechamento' && atual.mes && data.fechamentos[atual.mes]) data.fechamentos[atual.mes].guardado = t === 'guardar' ? v : 0;
      } else meta.movs.push({ id: uid(), ...novo, origem: null, mes: null });
      commit();
      toast(atual ? 'Movimentação atualizada' : t === 'guardar' ? `${money(v)} guardado em ${meta.nome}` : `${money(v)} retirado de ${meta.nome}`);
    },
  });
}

// ---------------------------------------------------------------- categorias
function usosCat(nome) {
  return data.fixos.filter(f => f.categoria === nome).length + data.contas.filter(c => c.categoria === nome).length + data.lancamentos.filter(t => t.tipo === 'despesa' && t.categoria === nome).length;
}
function openCats() {
  const rows = data.categorias.map((c, i) => {
    const n = usosCat(c.nome);
    return `<button type="button" class="cat-row" data-act="editCat" data-i="${i}"><span class="dot" style="background:var(--${c.cor})"></span><b>${esc(c.nome)}</b><small>${n} ${n === 1 ? 'uso' : 'usos'}</small><span class="chev" aria-hidden="true">›</span></button>`;
  }).join('');
  openSheet({
    title: 'Categorias',
    readOnly: true,
    body: `<button type="button" class="btn primary block" data-act="newCat">+ Nova categoria</button>
      <div class="panel flush">${rows}</div>
      <p class="note">Categorias de despesa. Toque em uma para renomear, trocar a cor ou excluir.</p>`,
  });
}
function openCat(i) {
  const c = i === null ? null : data.categorias[i];
  const used = new Set(data.categorias.map(x => x.cor));
  const cor = c ? c.cor : (COLORS.find(x => !used.has(x)) || 'c1');
  const isFallback = c && c.nome === FALLBACK_CAT;
  openSheet({
    title: c ? 'Editar categoria' : 'Nova categoria',
    submitLabel: c ? 'Salvar alterações' : 'Criar categoria',
    focus: c ? null : 'cNome',
    body: `<label for="cNome">Nome<input id="cNome" maxlength="30" value="${esc(c ? c.nome : '')}" placeholder="Pet, Filhos, Mercado…" autocomplete="off" ${isFallback ? 'readonly' : ''}></label>
      ${isFallback ? '<p class="note">“Outros” não pode ser renomeada nem excluída: é para onde vão os gastos de categorias excluídas.</p>' : ''}
      <div class="stack"><span class="label">Cor</span><div class="swatches" role="radiogroup" aria-label="Cor">
        ${COLORS.map(k => `<label style="background:var(--${k})" aria-label="Cor ${k.slice(1)}"><input type="radio" name="cCor" value="${k}" ${k === cor ? 'checked' : ''}></label>`).join('')}
      </div></div>
      ${c && !isFallback ? `<p class="note">Ao renomear, todos os gastos desta categoria passam para o nome novo.</p>
      <div class="danger-zone"><button type="button" class="btn danger" data-act="delCat" data-i="${i}">Excluir categoria</button>
      <p class="note" style="margin-top:8px">${usosCat(c.nome)} gasto(s) desta categoria vão para “Outros”.</p></div>` : ''}`,
    onSubmit(form) {
      const nome = val('cNome').trim().slice(0, 30);
      const novaCor = form.querySelector('input[name="cCor"]:checked').value;
      if (!nome) { toast('Dê um nome para a categoria.'); return false; }
      if (data.categorias.some((x, j) => j !== i && x.nome.toLowerCase() === nome.toLowerCase())) { toast('Já existe uma categoria com esse nome.'); return false; }
      if (c) {
        if (c.nome !== nome) renameCat(c.nome, nome);
        c.cor = novaCor;
        toast('Categoria atualizada');
      } else {
        data.categorias.push({ nome, cor: novaCor });
        toast('Categoria criada');
      }
      commit();
      return openCats;
    },
  });
}
function renameCat(old, nome) {
  data.fixos.forEach(f => { if (f.categoria === old) f.categoria = nome; });
  data.contas.forEach(c => { if (c.categoria === old) c.categoria = nome; });
  data.lancamentos.forEach(t => { if (t.tipo === 'despesa' && t.categoria === old) t.categoria = nome; });
  if (data.limites[old]) { data.limites[nome] = data.limites[old]; delete data.limites[old]; }
  data.categorias.find(c => c.nome === old).nome = nome;
}
function deleteCat(i) {
  const c = data.categorias[i];
  if (!c || c.nome === FALLBACK_CAT) return;
  data.fixos.forEach(f => { if (f.categoria === c.nome) f.categoria = FALLBACK_CAT; });
  data.contas.forEach(x => { if (x.categoria === c.nome) x.categoria = FALLBACK_CAT; });
  data.lancamentos.forEach(t => { if (t.tipo === 'despesa' && t.categoria === c.nome) t.categoria = FALLBACK_CAT; });
  delete data.limites[c.nome];
  data.categorias.splice(i, 1);
  closeSheet(); commit(); toast('Categoria excluída'); openCats();
}

// ---------------------------------------------------------------- limites e renda
function openLimits() {
  openSheet({
    title: 'Limites por categoria',
    body: `<p class="note">Deixe em branco a categoria sem limite.</p>` + catNames().map((k, i) =>
      `<label for="lim${i}"><span><span class="dot" style="background:${catColor(k)}"></span>${esc(k)}</span><input id="lim${i}" data-cat="${esc(k)}" inputmode="decimal" placeholder="sem limite" value="${esc(fmtInput(data.limites[k] || 0))}"></label>`).join(''),
    onSubmit(form) {
      const lim = {};
      form.querySelectorAll('input[data-cat]').forEach(inp => { const v = parseMoney(inp.value); if (v > 0) lim[inp.dataset.cat] = v; });
      data.limites = lim; commit(); toast('Limites salvos');
    },
  });
}
$('incomeForm').addEventListener('submit', e => {
  e.preventDefault();
  if (data.prefs.ocultar) return;
  const v = parseMoney($('incomeInput').value);
  if (isNaN(v) || v < 0) { toast('Valor inválido.'); return; }
  data.renda = v; $('incomeInput').blur(); commit(); toast('Renda salva');
});

// ---------------------------------------------------------------- relatório
function openReport() {
  const m = ui.month;
  const c = calc(m);
  const prevM = shiftMonth(m, -1);
  const p = prevM >= inicio() ? calc(prevM) : null;
  const ant = mesesAntes(m, 3).map(calc);
  const avg = f => (ant.length ? ant.reduce((s, x) => s + f(x), 0) / ant.length : null);

  const dias = m === thisMonth() ? new Date().getDate() : (m < thisMonth() ? daysInMonth(m) : 0);
  const taxa = c.entradas > 0 ? c.sobra / c.entradas : null;
  const maior = c.desp.slice().sort((a, b) => b.valor - a.valor)[0];
  const kpi = (t, v, s, cls = '') => `<div class="kpi"><span class="label">${esc(t)}</span><span class="v num ${cls}">${esc(v)}</span><small>${esc(s)}</small></div>`;
  const kpis = [
    kpi('Taxa de economia', taxa === null ? '—' : pctFmt(taxa), 'quanto sobrou das entradas', taxa !== null && taxa < 0 ? 'neg' : 'pos'),
    kpi('Dia a dia', dias ? money(c.varTotal / dias) + '/dia' : '—', dias ? `gastos variáveis em ${dias} dia(s)` : 'mês ainda não começou'),
    kpi('Maior despesa', maior ? money(maior.valor) : '—', maior ? maior.descricao : 'nenhuma despesa'),
    kpi('Contas pagas', `${c.pagosN} de ${c.contas.length}`, `falta ${money(c.fixTotal - c.fixPago)}`),
  ].join('');

  const ult = ant.length === 1 ? 'último mês' : `últimos ${ant.length} meses`;
  const dAvg = ant.length ? delta(c.gastos, avg(x => x.gastos)) : null;
  const avgBlock = ant.length ? `<div class="kpis">
      ${kpi('Média de entradas', money(avg(x => x.entradas)), ult)}
      ${kpi('Média de gastos', money(avg(x => x.gastos)), ult)}
      ${kpi('Média de sobra', money(avg(x => x.sobra)), 'por mês', avg(x => x.sobra) < 0 ? 'neg' : 'pos')}
      ${kpi('Este mês vs média', dAvg.txt, 'nos gastos', dAvg.cls === 'up' ? 'neg' : dAvg.cls === 'down' ? 'pos' : '')}
    </div>` : '<p class="note">As médias aparecem quando você tiver meses anteriores registrados.</p>';

  const cats = [...new Set([...Object.keys(c.porCat), ...(p ? Object.keys(p.porCat) : []), ...ant.flatMap(x => Object.keys(x.porCat))])]
    .map(k => ({ k, cur: c.porCat[k] || 0, prev: p ? p.porCat[k] || 0 : null, med: ant.length ? avg(x => x.porCat[k] || 0) : null }))
    .sort((a, b) => b.cur - a.cur || (b.med || 0) - (a.med || 0));
  const tdM = v => (v === null ? '<td class="muted">—</td>' : `<td class="num">${esc(money(v))}</td>`);
  const rows = cats.map(r => {
    const d = r.prev === null ? null : delta(r.cur, r.prev);
    return `<tr><td><span class="dot" style="background:${catColor(r.k)}"></span>${esc(r.k)}</td>${tdM(r.cur)}${tdM(r.prev)}<td>${d ? `<span class="delta ${d.cls}">${esc(d.txt)}</span>` : '—'}</td>${tdM(r.med)}</tr>`;
  }).join('');
  const dTot = p ? delta(c.gastos, p.gastos) : null;
  const table = cats.length ? `<div class="table-wrap"><table class="rep">
      <thead><tr><th>Categoria</th><th>${esc(monthName(m, 'short'))}</th><th>${esc(monthName(prevM, 'short'))}</th><th>Variação</th><th>Média 3m</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td>Total</td>${tdM(c.gastos)}${tdM(p ? p.gastos : null)}<td>${dTot ? `<span class="delta ${dTot.cls}">${esc(dTot.txt)}</span>` : '—'}</td>${tdM(ant.length ? avg(x => x.gastos) : null)}</tr></tfoot>
    </table></div>` : '<p class="note">Sem gastos neste mês.</p>';

  openSheet({
    title: `Relatório de ${monthName(m, 'header')}`,
    readOnly: true,
    body: `<p class="sec-title">${esc(monthName(m))}</p><div class="kpis">${kpis}</div>
      <p class="sec-title">Médias dos meses anteriores</p>${avgBlock}
      <p class="sec-title">Por categoria</p>${table}
      <p class="note">▲ gastou mais que no mês anterior · ▼ gastou menos.</p>
      ${m <= thisMonth() ? `<button type="button" class="btn block primary" data-act="openFechamento" data-m="${m}">Fechamento do mês</button>` : ''}
      <button type="button" class="btn block" data-act="exportExcel">Exportar tudo para Excel</button>`,
  });
}

// ---------------------------------------------------------------- arquivos (backup e Excel)
function u8ToBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
async function shareFile(name, content, mime, title) {
  // content: string (texto) ou Uint8Array (binário)
  if (isNative) {
    const isText = typeof content === 'string';
    const r = await Filesystem.writeFile({ path: name, data: isText ? content : u8ToBase64(content), directory: Directory.Cache, ...(isText ? { encoding: Encoding.UTF8 } : {}) });
    await Share.share({ title, files: [r.uri] });
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
}
const isCancel = e => /cancel/i.test((e && e.message) || '');

async function exportBackup() {
  const json = JSON.stringify({ app: 'caderneta', exportadoEm: new Date().toISOString(), dados: data }, null, 2);
  try {
    await shareFile(`caderneta-backup-${todayISO()}.json`, json, 'application/json', 'Backup da Caderneta');
    data.ultimoBackup = new Date().toISOString();
    commit(); toast('Backup gerado');
  } catch (e) { if (!isCancel(e)) { console.error(e); toast('Não foi possível gerar o backup.'); } }
}

function planilha() {
  const ultimoTx = data.lancamentos.map(t => t.data.slice(0, 7)).sort().pop() || thisMonth();
  const fim = ultimoTx > thisMonth() ? ultimoTx : thisMonth();
  const meses = [];
  for (let m = inicio(); m <= fim; m = shiftMonth(m, 1)) meses.push(m);
  const resumo = meses.map(m => { const c = calc(m); return [monthName(m, 'header'), c.entradas, c.fixTotal, c.varTotal, c.sobra, c.entradas > 0 ? c.sobra / c.entradas : null]; });
  const lanc = data.lancamentos.slice().sort((a, b) => a.data.localeCompare(b.data))
    .map(t => [excelDate(t.data), t.tipo === 'despesa' ? 'Despesa' : 'Receita', t.descricao, t.categoria, t.tipo === 'despesa' ? -t.valor : t.valor, t.origem === 'extrato' ? 'Extrato do banco' : 'Digitado']);
  const fixos = data.fixos.slice().sort((a, b) => a.nome.localeCompare(b.nome))
    .map(f => [f.nome, f.categoria, f.dia, f.valor, f.desde ? monthName(f.desde, 'header') : '', f.ate ? monthName(f.ate, 'header') : 'ativo']);
  const hoje = todayISO();
  const avulsas = data.contas.slice().sort((a, b) => a.vencimento.localeCompare(b.vencimento))
    .map(c => [c.nome, c.categoria, excelDate(c.vencimento), c.valor, c.pago ? 'Paga' : c.vencimento < hoje ? 'Atrasada' : 'A pagar']);
  const metas = data.metas.map(g => [g.nome, g.alvo, g.guardado, Math.max(0, g.alvo - g.guardado), g.alvo ? Math.min(g.guardado / g.alvo, 1) : 0, g.prazo ? monthName(g.prazo, 'header') : 'sem prazo']);
  const movsMetas = data.metas.flatMap(g => g.movs.map(x => ({ g, x }))).sort((a, b) => a.x.data.localeCompare(b.x.data))
    .map(({ g, x }) => [excelDate(x.data), g.nome, x.tipo === 'guardar' ? 'Guardado' : 'Retirado', x.descricao, sinalMov(x)]);
  return [
    { name: 'Resumo mensal', cols: [{ h: 'Mês', w: 12 }, { h: 'Entradas', t: 'money' }, { h: 'Contas', t: 'money' }, { h: 'Gastos variáveis', t: 'money', w: 16 }, { h: 'Sobra', t: 'money' }, { h: 'Economia', t: 'pct', w: 11 }], rows: resumo },
    { name: 'Lançamentos', cols: [{ h: 'Data', t: 'date', w: 12 }, { h: 'Tipo', w: 10 }, { h: 'Descrição', w: 30 }, { h: 'Categoria', w: 16 }, { h: 'Valor', t: 'money' }, { h: 'Origem', w: 16 }], rows: lanc },
    { name: 'Contas avulsas', cols: [{ h: 'Conta', w: 28 }, { h: 'Categoria', w: 16 }, { h: 'Vencimento', t: 'date', w: 12 }, { h: 'Valor', t: 'money' }, { h: 'Situação', w: 11 }], rows: avulsas },
    { name: 'Contas fixas', cols: [{ h: 'Nome', w: 26 }, { h: 'Categoria', w: 16 }, { h: 'Vence dia', t: 'int', w: 10 }, { h: 'Valor', t: 'money' }, { h: 'Desde', w: 12 }, { h: 'Até', w: 12 }], rows: fixos },
    { name: 'Metas', cols: [{ h: 'Meta', w: 26 }, { h: 'Alvo', t: 'money' }, { h: 'Guardado', t: 'money' }, { h: 'Falta', t: 'money' }, { h: 'Progresso', t: 'pct', w: 11 }, { h: 'Prazo', w: 12 }], rows: metas },
    { name: 'Movimentações das metas', cols: [{ h: 'Data', t: 'date', w: 12 }, { h: 'Meta', w: 24 }, { h: 'Tipo', w: 10 }, { h: 'Descrição', w: 30 }, { h: 'Valor', t: 'money' }], rows: movsMetas },
  ];
}
async function exportExcel() {
  try {
    const bytes = buildXlsx(planilha());
    await shareFile(`caderneta-${todayISO()}.xlsx`, bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Planilha da Caderneta');
    toast('Planilha gerada');
  } catch (e) { if (!isCancel(e)) { console.error(e); toast('Não foi possível gerar a planilha.'); } }
}

$('importFile').addEventListener('change', e => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try { parsed = JSON.parse(reader.result); } catch { toast('Esse arquivo não é um backup da Caderneta.'); return; }
    const raw = parsed && parsed.app === 'caderneta' ? parsed.dados : parsed;
    if (!isObj(raw) || !('fixos' in raw || 'contas' in raw || 'lancamentos' in raw || 'metas' in raw)) { toast('Esse arquivo não é um backup da Caderneta.'); return; }
    const novo = normalize(raw);
    novo.prefs = { ...data.prefs }; // bloqueio e olho são do aparelho, não do backup
    const quando = parsed.exportadoEm ? new Date(parsed.exportadoEm).toLocaleDateString('pt-BR') : 'data desconhecida';
    openSheet({
      title: 'Restaurar backup',
      submitLabel: 'Restaurar',
      body: `<p>Backup de <b>${esc(quando)}</b> com ${novo.fixos.length + novo.contas.length} contas, ${novo.lancamentos.length} lançamentos e ${novo.metas.length} metas.</p>
        <p class="note">Os dados atuais deste ${APARELHO} serão substituídos pelos do backup.</p>`,
      onSubmit() { data = novo; commit(); toast('Backup restaurado'); },
    });
  };
  reader.onerror = () => toast('Não foi possível ler o arquivo.');
  reader.readAsText(file);
});

// ---------------------------------------------------------------- Face ID
let bioInfo = null;
const lockState = { locked: false, authenticating: false, awayAt: null };
async function checkBio() {
  try {
    const r = await BiometricAuth.checkBiometry();
    const label = r.biometryType === BiometryType.faceId ? 'Face ID'
      : r.biometryType === BiometryType.touchId ? 'Touch ID'
      : r.biometryType === BiometryType.fingerprintAuthentication ? 'digital'
      : r.biometryType === BiometryType.faceAuthentication ? 'reconhecimento facial'
      : r.biometryType === BiometryType.irisAuthentication ? 'íris'
      : isAndroid ? 'bloqueio de tela' : 'código do iPhone';
    bioInfo = { ok: !!(r.isAvailable || r.deviceIsSecure), label };
  } catch { bioInfo = { ok: false, label: 'Face ID' }; }
  return bioInfo;
}
// artigo certo para o nome do bloqueio: "o Face ID", "a digital", "a íris"…
const bioArt = () => (bioInfo && ['digital', 'íris'].includes(bioInfo.label) ? 'a' : 'o');
function showLock(msg) {
  $('lockMsg').textContent = msg || `Use ${bioArt()} ${bioInfo ? bioInfo.label : 'Face ID'} para abrir.`;
  $('lock').hidden = false;
}
const hideLock = () => { $('lock').hidden = true; };
const authOpts = reason => ({ reason, cancelTitle: 'Cancelar', allowDeviceCredential: true, iosFallbackTitle: 'Usar código', androidTitle: 'Caderneta', androidSubtitle: reason, androidConfirmationRequired: false });
async function unlock() {
  if (lockState.authenticating) return;
  lockState.authenticating = true;
  try {
    await BiometricAuth.authenticate(authOpts('Desbloquear a Caderneta'));
    lockState.locked = false; hideLock();
  } catch (e) {
    const code = e && e.code;
    if (['passcodeNotSet', 'noDeviceCredential', 'biometryNotAvailable'].includes(code)) {
      // sem biometria e sem código/PIN no aparelho: não dá para travar, então libera e desliga o bloqueio
      data.prefs.bio = false; lockState.locked = false; hideLock(); commit();
      toast(isAndroid ? 'Bloqueio desligado: cadastre uma digital ou um bloqueio de tela no celular.' : 'Bloqueio desligado: ative o Face ID ou um código no iPhone.');
    } else {
      showLock(code === 'biometryLockout' ? `Muitas tentativas. Toque em Desbloquear para usar ${isAndroid ? 'o PIN/padrão do celular' : 'o código do iPhone'}.` : 'Toque em Desbloquear para tentar de novo.');
    }
  } finally { lockState.authenticating = false; }
}
async function toggleBio() {
  if (!isNative) return;
  if (data.prefs.bio) { data.prefs.bio = false; commit(); toast('Bloqueio desligado'); return; }
  const info = await checkBio();
  if (!info.ok) { toast(isAndroid ? 'Cadastre uma digital ou um bloqueio de tela nas configurações do celular primeiro.' : 'Ative o Face ID ou um código nos Ajustes do iPhone primeiro.'); return; }
  lockState.authenticating = true;
  try {
    await BiometricAuth.authenticate(authOpts('Ativar o bloqueio da Caderneta'));
    data.prefs.bio = true; commit(); toast(`Bloqueio com ${info.label} ligado`);
  } catch (e) { if (e && e.code !== 'userCancel') toast('Não foi possível ligar o bloqueio.'); }
  finally { lockState.authenticating = false; }
}
if (isNative) {
  App.addListener('appStateChange', ({ isActive }) => {
    if (!data.prefs.bio || lockState.authenticating) return; // o próprio Face ID deixa o app "inativo": ignora
    if (!isActive) { lockState.awayAt = Date.now(); showLock(); return; } // cobre a tela na troca de apps
    const away = lockState.awayAt; lockState.awayAt = null;
    if (away === null) return;
    if (lockState.locked || Date.now() - away > LOCK_GRACE_MS) { lockState.locked = true; unlock(); }
    else hideLock();
  });
}
$('unlockBtn').onclick = () => unlock();
$('catEvoSel').addEventListener('change', e => { ui.catEvo = e.target.value; renderCatEvo(); });
if (isAndroid) {
  App.addListener('backButton', () => {
    if (!$('lock').hidden) { App.minimizeApp(); return; }
    if (!$('sheetBackdrop').hidden) { closeSheet(); return; }
    if (ui.tab !== 'resumo') { setTab('resumo'); return; }
    App.minimizeApp();
  });
}

// ---------------------------------------------------------------- confirmação em dois toques
const armed = new WeakMap();
function confirmTap(btn, label) {
  if (armed.get(btn)) { armed.delete(btn); return true; }
  const orig = btn.textContent;
  armed.set(btn, true); btn.textContent = label; btn.classList.add('armed');
  setTimeout(() => { if (armed.get(btn)) { armed.delete(btn); btn.textContent = orig; btn.classList.remove('armed'); } }, 3500);
  return false;
}

// ---------------------------------------------------------------- tema claro/escuro
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const isDark = () => data.prefs.tema === 'escuro' || (data.prefs.tema === 'auto' && systemDark.matches);
function applyTheme() {
  const t = data.prefs.tema;
  const root = document.documentElement;
  if (t === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', t === 'escuro' ? 'dark' : 'light');
  document.querySelector('meta[name=color-scheme]').content = t === 'auto' ? 'light dark' : t === 'escuro' ? 'dark' : 'light';
  try { localStorage.setItem('caderneta_tema', t); } catch { /* sem localStorage: só pisca ao abrir */ }
  // versão pelo link: a barra de status (hora, bateria) acompanha a cor do fundo
  $('themeColor').setAttribute('content', isDark() ? '#070C0A' : '#EDF2EF');
  // texto da barra de status (hora, bateria) claro no tema escuro e escuro no tema claro
  if (isAndroid) SystemBars.setStyle({ style: t === 'auto' ? SystemBarsStyle.Default : t === 'escuro' ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
  else if (isNative) StatusBar.setStyle({ style: t === 'auto' ? Style.Default : t === 'escuro' ? Style.Dark : Style.Light }).catch(() => {});
}
function setTheme(t) {
  data.prefs.tema = t; applyTheme(); commit();
  toast(t === 'auto' ? `Tema automático (segue o ${APARELHO})` : t === 'escuro' ? 'Tema escuro' : 'Tema claro');
}
systemDark.addEventListener('change', () => { if (data.prefs.tema === 'auto') { applyTheme(); render(); } });
$('themeBtn').onclick = () => setTheme(isDark() ? 'claro' : 'escuro');
$('themeSeg').addEventListener('change', e => { if (e.target.name === 'tema') setTheme(e.target.value); });

// ---------------------------------------------------------------- navegação e ações
function setTab(t) { if (!TABS[t]) return; ui.tab = t; window.scrollTo(0, 0); render(); }
function toggleHide() { data.prefs.ocultar = !data.prefs.ocultar; commit(); toast(data.prefs.ocultar ? 'Valores escondidos' : 'Valores visíveis'); }
$('prevMonth').onclick = () => { ui.month = shiftMonth(ui.month, -1); render(); };
$('nextMonth').onclick = () => { ui.month = shiftMonth(ui.month, 1); render(); };
$('eyeBtn').onclick = toggleHide;
$('hideSwitch').onclick = toggleHide;
$('bioSwitch').onclick = () => toggleBio();
$('fab').onclick = () => {
  if (ui.tab === 'contas') openNovaConta();
  else if (ui.tab === 'metas') openGoal(null);
  else openTx(null);
};

document.addEventListener('click', e => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { setTab(tabBtn.dataset.tab); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  const i = b.dataset.i !== undefined ? Number(b.dataset.i) : null;
  switch (b.dataset.act) {
    case 'closeSheet': closeSheet(); break;
    case 'installOk': try { localStorage.setItem('caderneta_instalar_ok', '1'); } catch { /* sem localStorage */ } render(); break;
    case 'txFilter': ui.txFilter = b.dataset.f; render(); break;
    case 'togglePago': {
      if (b.dataset.kind === 'avulsa') { const c = data.contas.find(x => x.id === id); if (c) { c.pago = !c.pago; commit(); } break; }
      const m = ui.month;
      const p = { ...(data.pagos[m] || {}) };
      if (p[id]) delete p[id]; else p[id] = true;
      data.pagos[m] = p; commit(); break;
    }
    case 'editFix': openFix(data.fixos.find(f => f.id === id)); break;
    case 'editConta': openConta(data.contas.find(c => c.id === id)); break;
    case 'delConta': if (confirmTap(b, 'Toque de novo para excluir')) removeConta(id, false); break;
    case 'delContaGrupo': if (confirmTap(b, 'Toque de novo para excluir')) removeConta(id, true); break;
    case 'enableReminders': toggleReminders(); break;
    case 'importExtrato': closeSheet(); $('extratoFile').click(); break;
    case 'forcePdf': lerPdfMesmoAssim(); break;
    case 'undoExtrato': if (confirmTap(b, 'Toque de novo para desfazer')) undoExtrato(); break;
    case 'testReminder': testReminder(); break;
    case 'delFix': if (confirmTap(b, 'Toque de novo para remover')) removeFix(id); break;
    case 'editTx': openTx(data.lancamentos.find(t => t.id === id)); break;
    case 'delTx': if (confirmTap(b, 'Toque de novo para excluir')) { data.lancamentos = data.lancamentos.filter(t => t.id !== id); closeSheet(); commit(); toast('Lançamento excluído'); } break;
    case 'editGoal': openGoal(data.metas.find(g => g.id === id)); break;
    case 'delGoal': if (confirmTap(b, 'Toque de novo para excluir')) { data.metas = data.metas.filter(g => g.id !== id); closeSheet(); commit(); toast('Meta excluída'); } break;
    case 'deposit': openMove(data.metas.find(g => g.id === id), 1); break;
    case 'withdraw': openMove(data.metas.find(g => g.id === id), -1); break;
    case 'editMov': { const g = data.metas.find(x => x.id === id); const mv = g && g.movs.find(x => x.id === b.dataset.mov); if (mv) openMove(g, 0, mv); break; }
    case 'delMov': if (confirmTap(b, 'Toque de novo para excluir')) removerMov(id, b.dataset.mov); break;
    case 'verMovs': { const g = data.metas.find(x => x.id === id); if (g) openMovs(g); break; }
    case 'openLimits': openLimits(); break;
    case 'openCats': openCats(); break;
    case 'newCat': openCat(null); break;
    case 'editCat': openCat(i); break;
    case 'delCat': if (confirmTap(b, 'Toque de novo para excluir')) deleteCat(i); break;
    case 'openReport': openReport(); break;
    case 'range': ui.range = Number(b.dataset.n) === 12 ? 12 : 6; lembrarGraficos(); renderHistory(); renderCatEvo(); break;
    case 'histMode': ui.hist = b.dataset.m === 'sobra' ? 'sobra' : 'barras'; lembrarGraficos(); renderHistory(); break;
    case 'openFechamento': closeSheet(); openFechamento(b.dataset.m); break;
    case 'dispensarFechamento': data.fechamentos[b.dataset.m] = { em: new Date().toISOString(), guardado: 0, metaId: null, dispensado: true }; commit(); toast('Tudo bem. O fechamento continua no Relatório.'); break;
    case 'fecharSemGuardar': if (!data.fechamentos[b.dataset.m] || data.fechamentos[b.dataset.m].dispensado) data.fechamentos[b.dataset.m] = { em: new Date().toISOString(), guardado: 0, metaId: null, dispensado: false }; closeSheet(); commit(); toast(`${nomeMes(b.dataset.m)} fechado`); break;
    case 'verContasMes': closeSheet(); ui.month = b.dataset.m; setTab('contas'); break;
    case 'novaMetaFecha': closeSheet(); setTab('metas'); openGoal(null); break;
    case 'exportExcel': exportExcel(); break;
    case 'exportBackup': exportBackup(); break;
    case 'importBackup': $('importFile').click(); break;
    case 'wipe': if (confirmTap(b, 'Toque de novo para apagar tudo')) { const prefs = data.prefs; data = empty(); data.prefs = prefs; commit(); toast('Todos os dados foram apagados'); } break;
  }
});

// volta para o mês atual quando o app reabre num mês novo
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

if (!isNative) {
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

// número da versão em Ajustes (para saber qual está instalada)
(async () => {
  let txt = 'Caderneta · versão pelo link';
  if (isNative) { try { const i = await App.getInfo(); txt = `Caderneta · versão ${i.version}`; } catch { txt = 'Caderneta'; } }
  $('aboutTxt').textContent = txt;
})();

(async function start() {
  render();
  await load();
  avisarCarregado();
  applyTheme();
  if (isNative) await checkBio();
  if (data.prefs.bio && isNative) { lockState.locked = true; showLock(); }
  render();
  scheduleSoon(); // refaz os lembretes com os dados atuais
  if (lockState.locked) unlock();
})();
