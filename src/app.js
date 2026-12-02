import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

// ---------------------------------------------------------------- constantes
const KEY = 'caderneta_v1';
const CATS = ['Moradia', 'Contas', 'Alimentação', 'Transporte', 'Saúde', 'Educação', 'Lazer', 'Assinaturas', 'Compras', 'Outros'];
const INCOME_CATS = ['Salário', 'Freela', 'Investimentos', 'Outros'];
const TABS = { resumo: 'Resumo', fixos: 'Gastos fixos', lancamentos: 'Lançamentos', metas: 'Metas', ajustes: 'Ajustes' };
const BACKUP_DIAS = 30;

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = v => BRL.format(Number(v) || 0);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const catColor = c => { const i = CATS.indexOf(c); return 'var(--c' + ((i < 0 ? 9 : i) + 1) + ')'; };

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
function monthName(m, short) {
  const [y, mo] = m.split('-').map(Number);
  const dt = new Date(y, mo - 1, 1);
  const s = short
    ? dt.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') + ' ' + String(y).slice(2)
    : dt.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const monthsBetween = (a, b) => { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); };

// ---------------------------------------------------------------- dados
const empty = () => ({ versao: 1, renda: 0, limites: {}, fixos: [], pagos: {}, lancamentos: [], metas: [], ultimoBackup: null });
const num = v => (isFinite(Number(v)) ? Number(v) : 0);
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
function normalize(d) {
  if (!isObj(d)) return empty();
  const str = v => (typeof v === 'string' ? v : '');
  return {
    versao: 1,
    renda: num(d.renda),
    limites: isObj(d.limites) ? Object.fromEntries(Object.entries(d.limites).map(([k, v]) => [k, num(v)]).filter(e => e[1] > 0)) : {},
    fixos: (Array.isArray(d.fixos) ? d.fixos : []).filter(isObj).map(f => ({
      id: str(f.id) || uid(), nome: str(f.nome), valor: num(f.valor), dia: f.dia ? num(f.dia) : null,
      categoria: str(f.categoria) || 'Outros', desde: str(f.desde) || null, ate: str(f.ate) || null,
    })),
    pagos: isObj(d.pagos) ? Object.fromEntries(Object.entries(d.pagos).filter(e => isObj(e[1]))) : {},
    lancamentos: (Array.isArray(d.lancamentos) ? d.lancamentos : []).filter(isObj).map(t => ({
      id: str(t.id) || uid(), tipo: t.tipo === 'receita' ? 'receita' : 'despesa', descricao: str(t.descricao),
      valor: num(t.valor), data: /^\d{4}-\d{2}-\d{2}$/.test(t.data) ? t.data : todayISO(), categoria: str(t.categoria) || 'Outros',
    })),
    metas: (Array.isArray(d.metas) ? d.metas : []).filter(isObj).map(g => ({
      id: str(g.id) || uid(), nome: str(g.nome), alvo: num(g.alvo), guardado: Math.max(0, num(g.guardado)),
      prazo: /^\d{4}-\d{2}$/.test(g.prazo) ? g.prazo : null,
    })),
    ultimoBackup: str(d.ultimoBackup) || null,
  };
}

let data = empty();
const ui = { month: thisMonth(), tab: 'resumo', txFilter: 'todos' };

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
}
const hasData = () => data.fixos.length || data.lancamentos.length || data.metas.length || data.renda > 0;

// ---------------------------------------------------------------- cálculos
function fixosDoMes(m) {
  return data.fixos
    .filter(f => (!f.desde || f.desde <= m) && (!f.ate || f.ate >= m))
    .sort((a, b) => (a.dia || 99) - (b.dia || 99) || a.nome.localeCompare(b.nome));
}
const txDoMes = m => data.lancamentos.filter(t => t.data.slice(0, 7) === m);
function calc(m) {
  const fixos = fixosDoMes(m);
  const pagos = data.pagos[m] || {};
  const fixTotal = fixos.reduce((s, f) => s + f.valor, 0);
  const pagosList = fixos.filter(f => pagos[f.id]);
  const fixPago = pagosList.reduce((s, f) => s + f.valor, 0);
  const tx = txDoMes(m);
  const desp = tx.filter(t => t.tipo === 'despesa');
  const varTotal = desp.reduce((s, t) => s + t.valor, 0);
  const recTotal = tx.filter(t => t.tipo === 'receita').reduce((s, t) => s + t.valor, 0);
  const entradas = data.renda + recTotal;
  const porCat = {};
  fixos.forEach(f => { porCat[f.categoria] = (porCat[f.categoria] || 0) + f.valor; });
  desp.forEach(t => { porCat[t.categoria] = (porCat[t.categoria] || 0) + t.valor; });
  return { fixos, pagos, fixTotal, fixPago, pagosN: pagosList.length, varTotal, recTotal, entradas, despN: desp.length, porCat, sobra: entradas - fixTotal - varTotal };
}
function sugestao(g) {
  const falta = Math.max(0, g.alvo - g.guardado);
  if (!falta || !g.prazo) return 0;
  const n = monthsBetween(thisMonth(), g.prazo) + 1;
  return n > 0 ? falta / n : falta;
}

// ---------------------------------------------------------------- render
function render() {
  $('monthLabel').textContent = monthName(ui.month);
  $('screenTitle').textContent = TABS[ui.tab];
  for (const t of Object.keys(TABS)) $('view-' + t).hidden = t !== ui.tab;
  document.querySelectorAll('.tabbar button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === ui.tab ? 'page' : 'false'));
  $('fab').hidden = ui.tab === 'ajustes';
  $('top').querySelector('.month').hidden = ui.tab === 'ajustes' || ui.tab === 'metas';

  const c = calc(ui.month);
  renderSummary(c);
  if (ui.tab === 'resumo') { renderNudge(); renderDonut(c); renderLimits(c); renderUpcoming(c); renderHistory(); }
  if (ui.tab === 'fixos') renderFixos(c);
  if (ui.tab === 'lancamentos') renderTx();
  if (ui.tab === 'metas') renderGoals();
  if (ui.tab === 'ajustes') renderSettings();
}

function renderSummary(c) {
  $('sumIn').textContent = money(c.entradas);
  $('sumInSub').textContent = c.recTotal ? `+ ${money(c.recTotal)} extras` : data.renda ? 'renda mensal' : 'defina em Ajustes';
  $('sumFix').textContent = money(c.fixTotal);
  $('sumFixSub').textContent = `${c.pagosN} de ${c.fixos.length} pagos`;
  $('sumVar').textContent = money(c.varTotal);
  $('sumVarSub').textContent = `${c.despN} ${c.despN === 1 ? 'despesa' : 'despesas'}`;
  const left = $('sumLeft');
  left.textContent = money(c.sobra);
  left.className = 'big num ' + (c.sobra < 0 ? 'neg' : 'pos');
  const metaMensal = data.metas.reduce((s, g) => s + sugestao(g), 0);
  $('sumLeftSub').textContent = metaMensal ? `metas: ${money(metaMensal)}/mês` : 'entradas − gastos';

  const base = Math.max(c.entradas, c.fixTotal + c.varTotal, 1);
  const parts = [['Fixos', c.fixTotal, 'var(--c2)'], ['Variáveis', c.varTotal, 'var(--c3)'], ['Sobra', Math.max(0, c.sobra), 'var(--accent)']];
  $('alloc').innerHTML = parts.map(p => `<i style="width:${(p[1] / base * 100).toFixed(2)}%;background:${p[2]}"></i>`).join('');
  $('allocLegend').innerHTML = parts.map(p => `<span><span class="dot" style="background:${p[2]}"></span>${esc(p[0])} <span class="num">${Math.round(p[1] / base * 100)}%</span></span>`).join('')
    + (c.sobra < 0 ? `<span class="neg">Gastos passam das entradas em ${esc(money(-c.sobra))}</span>` : '');
}

function renderNudge() {
  const el = $('backupNudge');
  const dias = data.ultimoBackup ? Math.floor((Date.now() - new Date(data.ultimoBackup).getTime()) / 864e5) : null;
  if (!hasData() || (dias !== null && dias < BACKUP_DIAS)) { el.innerHTML = ''; return; }
  const msg = dias === null ? 'Você ainda não fez backup. Os dados ficam só neste iPhone.' : `Último backup há ${dias} dias.`;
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
  const legend = entries.map(([cat, v]) => `<div class="cat-top"><span><span class="dot" style="background:${catColor(cat)}"></span>${esc(cat)}</span><span class="num">${esc(money(v))}</span></div>`).join('');
  $('donut').innerHTML = `<div class="donut-wrap"><svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label="Gastos por categoria"><circle r="${R}" cx="70" cy="70" fill="none" stroke="var(--line)" stroke-width="22"></circle>${arcs}</svg><div class="cat-list">${legend}</div></div>`;
}

function renderLimits(c) {
  const cats = CATS.filter(k => data.limites[k] > 0 || c.porCat[k] > 0);
  if (!cats.length) { $('catLimits').innerHTML = `<div class="empty"><b>Sem limites definidos</b>Defina quanto quer gastar no máximo por categoria.</div>`; return; }
  $('catLimits').innerHTML = cats.map(k => {
    const gasto = c.porCat[k] || 0, lim = data.limites[k] || 0;
    const pct = lim ? gasto / lim : 0;
    const color = !lim ? catColor(k) : pct > 1 ? 'var(--bad)' : pct > 0.85 ? 'var(--warn)' : 'var(--ok)';
    const right = lim ? `${esc(money(gasto))} <span class="muted">/ ${esc(money(lim))}</span>` : `${esc(money(gasto))}`;
    return `<div class="cat-item"><div class="cat-top"><span>${esc(k)}${lim && pct > 1 ? ' <span class="chip late">estourou</span>' : ''}</span><span class="num">${right}</span></div><div class="bar"><i style="width:${lim ? Math.min(pct * 100, 100) : 100}%;background:${color};${lim ? '' : 'opacity:.35'}"></i></div></div>`;
  }).join('');
}

function isLate(f, pagos) {
  const now = new Date();
  return ui.month === thisMonth() && f.dia && f.dia < now.getDate() && !pagos[f.id];
}
function fixRow(f, pagos) {
  const on = !!pagos[f.id];
  const tag = on ? ' <span class="chip">pago</span>' : isLate(f, pagos) ? ' <span class="chip late">atrasado</span>' : '';
  return `<div class="row tappable" data-act="editFix" data-id="${esc(f.id)}">
    <button class="check ${on ? 'on' : ''}" data-act="togglePago" data-id="${esc(f.id)}" aria-pressed="${on}" aria-label="Marcar ${esc(f.nome)} como pago">${on ? '✓' : ''}</button>
    <button class="name" data-act="editFix" data-id="${esc(f.id)}"><b>${esc(f.nome)}</b><small>${f.dia ? `dia ${esc(f.dia)} · ` : ''}${esc(f.categoria)}</small>${tag}</button>
    <div class="amount num">${esc(money(f.valor))}</div><span class="chev" aria-hidden="true">›</span></div>`;
}
function renderUpcoming(c) {
  const pend = c.fixos.filter(f => !c.pagos[f.id]).slice(0, 4);
  if (!c.fixos.length) { $('upcoming').innerHTML = `<div class="empty"><b>Nenhum gasto fixo</b>Cadastre aluguel, contas e assinaturas na aba Fixos.</div>`; return; }
  if (!pend.length) { $('upcoming').innerHTML = `<div class="empty"><b>Tudo pago neste mês</b>Nenhuma conta fixa pendente.</div>`; return; }
  $('upcoming').innerHTML = pend.map(f => fixRow(f, c.pagos)).join('');
}
function renderFixos(c) {
  const falta = c.fixTotal - c.fixPago;
  const head = c.fixos.length ? `<div class="row" style="min-height:0"><div class="name"><small>Total ${esc(money(c.fixTotal))} · falta pagar <b style="display:inline" class="num">${esc(money(falta))}</b></small></div></div>` : '';
  $('fixList').innerHTML = c.fixos.length ? head + c.fixos.map(f => fixRow(f, c.pagos)).join('')
    : `<div class="empty"><b>Nenhum gasto fixo neste mês</b>Toque em + para cadastrar aluguel, luz, internet, academia…</div>`;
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
      <button class="name" data-act="editTx" data-id="${esc(t.id)}"><b>${esc(t.descricao)}</b><small><span class="num">${esc(d)}</span> · ${esc(t.categoria)}</small></button>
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
    </div>`;
  }).join('');
}

function renderHistory() {
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(shiftMonth(ui.month, -i));
  // o histórico começa no primeiro mês com registros (a renda não conta para meses antes de você usar o app)
  const inicio = [thisMonth(), ...data.fixos.map(f => f.desde).filter(Boolean), ...data.lancamentos.map(t => t.data.slice(0, 7))].sort()[0];
  const rows = months.map(m => {
    if (m < inicio) return { m, ent: 0, gas: 0 };
    const c = calc(m); return { m, ent: c.entradas, gas: c.fixTotal + c.varTotal };
  });
  const max = Math.max(1, ...rows.map(r => Math.max(r.ent, r.gas)));
  if (!rows.some(r => r.ent || r.gas)) { $('history').innerHTML = '<div class="empty">O histórico aparece aqui conforme você usa o app.</div>'; return; }
  const W = 320, H = 150, top = 10, bottom = 24, left = 4, colW = (W - left) / 6, bw = 14, ch = H - top - bottom;
  const bars = rows.map((r, i) => {
    const x = left + i * colW + colW / 2;
    const he = r.ent / max * ch, hg = r.gas / max * ch;
    const cur = r.m === ui.month;
    return `<rect x="${x - bw - 1}" y="${top + ch - he}" width="${bw}" height="${Math.max(he, 0)}" rx="3" fill="var(--accent)" opacity="${cur ? 1 : 0.55}"></rect>
      <rect x="${x + 1}" y="${top + ch - hg}" width="${bw}" height="${Math.max(hg, 0)}" rx="3" fill="${r.gas > r.ent ? 'var(--bad)' : 'var(--c3)'}" opacity="${cur ? 1 : 0.55}"></rect>
      <text x="${x}" y="${H - 6}" text-anchor="middle" font-size="11" fill="${cur ? 'var(--ink)' : 'var(--muted)'}" font-weight="${cur ? 700 : 400}">${esc(monthName(r.m, true))}</text>`;
  }).join('');
  $('history').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Entradas e gastos dos últimos 6 meses"><line x1="0" x2="${W}" y1="${top + ch}" y2="${top + ch}" stroke="var(--line)"></line>${bars}</svg>
    <div class="alloc-legend" style="margin:6px 0 0"><span><span class="dot" style="background:var(--accent)"></span>Entradas</span><span><span class="dot" style="background:var(--c3)"></span>Gastos</span><span><span class="dot" style="background:var(--bad)"></span>Gastos acima das entradas</span></div>`;
}

function renderSettings() {
  const inc = $('incomeInput');
  if (document.activeElement !== inc) inc.value = fmtInput(data.renda);
  $('backupInfo').textContent = data.ultimoBackup
    ? `Último backup: ${new Date(data.ultimoBackup).toLocaleDateString('pt-BR')}. Os dados ficam salvos só neste iPhone.`
    : 'Você ainda não fez backup. Os dados ficam salvos só neste iPhone.';
}

// ---------------------------------------------------------------- toast
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }

// ---------------------------------------------------------------- sheet (formulários)
let sheetSubmit = null;
function openSheet({ title, body, submitLabel = 'Salvar', headLabel, onSubmit, focus }) {
  // botão grande de salvar no fim do formulário: fica visível mesmo com o teclado aberto
  const saveBtn = `<button type="submit" class="btn primary block">${esc(submitLabel)}</button>`;
  const cut = body.indexOf('<div class="danger-zone">');
  const fullBody = cut >= 0 ? body.slice(0, cut) + saveBtn + body.slice(cut) : body + saveBtn;
  $('sheet').innerHTML = `<form id="sheetForm" novalidate>
    <div class="sheet-head"><button type="button" class="link" data-act="closeSheet">Cancelar</button><h2>${esc(title)}</h2><button type="submit" class="link right">${esc(headLabel || (submitLabel.length <= 10 ? submitLabel : 'Salvar'))}</button></div>
    <div class="sheet-body">${fullBody}</div></form>`;
  sheetSubmit = onSubmit;
  $('sheetBackdrop').hidden = false;
  document.body.style.overflow = 'hidden';
  if (focus) setTimeout(() => { const el = $(focus); if (el) el.focus(); }, 60);
}
function closeSheet() { $('sheetBackdrop').hidden = true; $('sheet').innerHTML = ''; sheetSubmit = null; document.body.style.overflow = ''; }
$('sheet').addEventListener('submit', e => {
  e.preventDefault();
  if (sheetSubmit && sheetSubmit(e.target) !== false) closeSheet();
});
$('sheetBackdrop').addEventListener('click', e => { if (e.target === $('sheetBackdrop')) closeSheet(); });

const options = (list, sel) => list.map(c => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('');
const val = id => ($(id) ? $(id).value : '');

// ---------------------------------------------------------------- gastos fixos
function openFix(f) {
  openSheet({
    title: f ? 'Editar gasto fixo' : 'Novo gasto fixo',
    submitLabel: f ? 'Salvar alterações' : 'Adicionar gasto fixo',
    focus: f ? null : 'fNome',
    body: `<label for="fNome">Nome<input id="fNome" value="${esc(f ? f.nome : '')}" placeholder="Aluguel, internet…" autocomplete="off"></label>
      <div class="grid2"><label for="fValor">Valor (R$)<input id="fValor" inputmode="decimal" value="${esc(f ? fmtInput(f.valor) : '')}" placeholder="0,00"></label>
      <label for="fDia">Vence dia<input id="fDia" inputmode="numeric" value="${esc(f && f.dia ? f.dia : '')}" placeholder="10"></label></div>
      <label for="fCat">Categoria<select id="fCat">${options(CATS, f ? f.categoria : 'Moradia')}</select></label>
      ${f ? `<p class="note">Alterar o valor muda todos os meses em que este gasto aparece.</p>
      <div class="danger-zone"><button type="button" class="btn danger" data-act="delFix" data-id="${esc(f.id)}">Remover gasto fixo</button>
      <p class="note" style="margin-top:8px">Ele deixa de aparecer a partir de ${esc(monthName(ui.month))}. Os meses anteriores continuam como estavam.</p></div>` : ''}`,
    onSubmit() {
      const nome = val('fNome').trim();
      const valor = parseMoney(val('fValor'));
      const dia = parseInt(val('fDia'), 10);
      if (!nome) { toast('Dê um nome para o gasto.'); return false; }
      if (!(valor > 0)) { toast('Informe um valor maior que zero.'); return false; }
      const fields = { nome, valor, dia: dia >= 1 && dia <= 31 ? dia : null, categoria: val('fCat') };
      if (f) { Object.assign(data.fixos.find(x => x.id === f.id), fields); toast('Gasto fixo atualizado'); }
      else { data.fixos.push({ id: uid(), ...fields, desde: ui.month, ate: null }); toast('Gasto fixo adicionado'); }
      commit();
    },
  });
}
function removeFix(id) {
  const f = data.fixos.find(x => x.id === id);
  if (!f) return;
  if (!f.desde || f.desde >= ui.month) data.fixos = data.fixos.filter(x => x.id !== id);
  else f.ate = shiftMonth(ui.month, -1);
  closeSheet(); commit(); toast('Gasto fixo removido');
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
      <label for="tCat">Categoria<select id="tCat">${options(tipo === 'despesa' ? CATS : INCOME_CATS, t ? t.categoria : null)}</select></label>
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
  if (e.target.name === 'tTipo') { const sel = $('tCat'); sel.innerHTML = options(e.target.value === 'despesa' ? CATS : INCOME_CATS); }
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
      const fields = { nome, alvo, guardado: Math.max(0, guardado), prazo: val('gPrazo') || null };
      if (g) Object.assign(data.metas.find(x => x.id === g.id), fields);
      else data.metas.push({ id: uid(), ...fields });
      commit(); toast(g ? 'Meta atualizada' : 'Meta criada');
    },
  });
}
function openMove(g, dir) {
  openSheet({
    title: dir > 0 ? `Guardar em ${g.nome}` : `Retirar de ${g.nome}`,
    submitLabel: dir > 0 ? 'Guardar' : 'Retirar',
    focus: 'mValor',
    body: `<label for="mValor">Valor (R$)<input id="mValor" inputmode="decimal" placeholder="0,00"></label>
      <p class="note">Guardado até agora: ${esc(money(g.guardado))} de ${esc(money(g.alvo))}.</p>`,
    onSubmit() {
      const v = parseMoney(val('mValor'));
      if (!(v > 0)) { toast('Informe um valor maior que zero.'); return false; }
      const meta = data.metas.find(x => x.id === g.id);
      meta.guardado = Math.max(0, Math.round((meta.guardado + dir * v) * 100) / 100);
      commit(); toast(dir > 0 ? `${money(v)} guardado` : `${money(v)} retirado`);
    },
  });
}

// ---------------------------------------------------------------- limites e renda
function openLimits() {
  openSheet({
    title: 'Limites por categoria',
    body: `<p class="note">Deixe em branco a categoria sem limite.</p>` + CATS.map((k, i) =>
      `<label for="lim${i}">${esc(k)}<input id="lim${i}" data-cat="${esc(k)}" inputmode="decimal" placeholder="sem limite" value="${esc(fmtInput(data.limites[k] || 0))}"></label>`).join(''),
    onSubmit(form) {
      const lim = {};
      form.querySelectorAll('input[data-cat]').forEach(i => { const v = parseMoney(i.value); if (v > 0) lim[i.dataset.cat] = v; });
      data.limites = lim; commit(); toast('Limites salvos');
    },
  });
}
$('incomeForm').addEventListener('submit', e => {
  e.preventDefault();
  const v = parseMoney($('incomeInput').value);
  if (isNaN(v) || v < 0) { toast('Valor inválido.'); return; }
  data.renda = v; $('incomeInput').blur(); commit(); toast('Renda salva');
});

// ---------------------------------------------------------------- backup
async function exportBackup() {
  const json = JSON.stringify({ app: 'caderneta', exportadoEm: new Date().toISOString(), dados: data }, null, 2);
  const name = `caderneta-backup-${todayISO()}.json`;
  try {
    if (Capacitor.isNativePlatform()) {
      const r = await Filesystem.writeFile({ path: name, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: 'Backup da Caderneta', files: [r.uri] });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    data.ultimoBackup = new Date().toISOString();
    commit(); toast('Backup gerado');
  } catch (e) {
    if (/cancel/i.test((e && e.message) || '')) return;
    console.error(e); toast('Não foi possível gerar o backup.');
  }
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
    if (!isObj(raw) || !('fixos' in raw || 'lancamentos' in raw || 'metas' in raw)) { toast('Esse arquivo não é um backup da Caderneta.'); return; }
    const novo = normalize(raw);
    const quando = parsed.exportadoEm ? new Date(parsed.exportadoEm).toLocaleDateString('pt-BR') : 'data desconhecida';
    openSheet({
      title: 'Restaurar backup',
      submitLabel: 'Restaurar',
      body: `<p>Backup de <b>${esc(quando)}</b> com ${novo.fixos.length} gastos fixos, ${novo.lancamentos.length} lançamentos e ${novo.metas.length} metas.</p>
        <p class="note">Os dados atuais deste iPhone serão substituídos pelos do backup.</p>`,
      onSubmit() { data = novo; commit(); toast('Backup restaurado'); },
    });
  };
  reader.onerror = () => toast('Não foi possível ler o arquivo.');
  reader.readAsText(file);
});

// ---------------------------------------------------------------- confirmação em dois toques
const armed = new WeakMap();
function confirmTap(btn, label) {
  if (armed.get(btn)) { armed.delete(btn); return true; }
  const orig = btn.textContent;
  armed.set(btn, true); btn.textContent = label; btn.classList.add('armed');
  setTimeout(() => { if (armed.get(btn)) { armed.delete(btn); btn.textContent = orig; btn.classList.remove('armed'); } }, 3500);
  return false;
}

// ---------------------------------------------------------------- navegação e ações
function setTab(t) { if (!TABS[t]) return; ui.tab = t; window.scrollTo(0, 0); render(); }
$('prevMonth').onclick = () => { ui.month = shiftMonth(ui.month, -1); render(); };
$('nextMonth').onclick = () => { ui.month = shiftMonth(ui.month, 1); render(); };
$('fab').onclick = () => {
  if (ui.tab === 'fixos') openFix(null);
  else if (ui.tab === 'metas') openGoal(null);
  else openTx(null);
};

document.addEventListener('click', e => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { setTab(tabBtn.dataset.tab); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  switch (b.dataset.act) {
    case 'closeSheet': closeSheet(); break;
    case 'txFilter': ui.txFilter = b.dataset.f; render(); break;
    case 'togglePago': {
      const m = ui.month;
      const p = { ...(data.pagos[m] || {}) };
      if (p[id]) delete p[id]; else p[id] = true;
      data.pagos[m] = p; commit(); break;
    }
    case 'editFix': openFix(data.fixos.find(f => f.id === id)); break;
    case 'delFix': if (confirmTap(b, 'Toque de novo para remover')) removeFix(id); break;
    case 'editTx': openTx(data.lancamentos.find(t => t.id === id)); break;
    case 'delTx': if (confirmTap(b, 'Toque de novo para excluir')) { data.lancamentos = data.lancamentos.filter(t => t.id !== id); closeSheet(); commit(); toast('Lançamento excluído'); } break;
    case 'editGoal': openGoal(data.metas.find(g => g.id === id)); break;
    case 'delGoal': if (confirmTap(b, 'Toque de novo para excluir')) { data.metas = data.metas.filter(g => g.id !== id); closeSheet(); commit(); toast('Meta excluída'); } break;
    case 'deposit': openMove(data.metas.find(g => g.id === id), 1); break;
    case 'withdraw': openMove(data.metas.find(g => g.id === id), -1); break;
    case 'openLimits': openLimits(); break;
    case 'exportBackup': exportBackup(); break;
    case 'importBackup': $('importFile').click(); break;
    case 'wipe': if (confirmTap(b, 'Toque de novo para apagar tudo')) { data = empty(); commit(); toast('Todos os dados foram apagados'); } break;
  }
});

// volta para o mês atual quando o app reabre num mês novo
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });

(async function start() {
  render();
  await load();
  render();
})();
