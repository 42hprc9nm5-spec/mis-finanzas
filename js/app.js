import * as db from './db.js';
import { formatEUR, parseAmount, parseDate, todayISO, words, matchesPattern } from './money.js';
import { readFile } from './parse.js';
import { analyzeTable, rowAmount, tableSignature, FORMAT_NAMES } from './smartimport.js';
import { schedule, summary, pendingAt } from './loans.js';
import { groupedColumns, stackedBar, lineChart, ring, donut, legend, setPrivacy } from './charts.js';
import { DEFAULT_FAMILIES, guessFamilyKey, groupByFamily, ASSET_TYPES, pensionStats, assetValue, txDateRange, lastDayOfMonth, isInvestment, assetClass, investmentStats, parsePrice, parseUnits } from './wealth.js';
import { parseExpenseText } from './voice.js';
import { parseReceiptText } from './receipt.js';
import { simulatePayoff, defaultNeed } from './plan.js';
import { encryptJSON, decryptJSON } from './crypto.js';
import { loadLockConfig, lockEnabled, lockInfo, biometricAvailable, enableLock, disableLock, setDelay, confirmIdentity, showLock, watchVisibility, PIN_LEN } from './lock.js';

// ---------------------------------------------------------------- estado

const state = {
  tab: 'resumen',
  accounts: [], transactions: [], categories: [], rules: [], loans: [], families: [], assets: [], meta: {},
  month: todayISO().slice(0, 7),
  period: 'mes', // mes | 3m | 12m | anio
  // Movimientos: categoryId puede ser '', 'none' (sin categoría), 'wants' (prescindibles), 'fam:<id>' o el id de una categoría.
  filter: { accountId: '', categoryId: '', text: '' },
  txPeriod: 'mes', // mes | todos | rango
  txFrom: '', txTo: '',
  txLimit: 100,
  openFamilies: new Set(), // familias desplegadas en el resumen
  openDebtFamilies: new Set(), // familias de deuda desplegadas
  openLoanId: null,
  openAssetId: null,
  planExtra: 100,
  debtFilter: 'todas', // todas | hipoteca | prestamos
  hidden: (() => { try { return localStorage.getItem('ocultarImportes') === '1'; } catch { return false; } })(),
  theme: (() => { try { return localStorage.getItem('tema') || 'system'; } catch { return 'system'; } })(), // system | light | dark
  importDraft: null,
  flash: null,
};

const uid = () => crypto.randomUUID();
// Importe visible u oculto con asteriscos (botón del ojo).
const eur = (cents) => (state.hidden ? '**** €' : formatEUR(cents));

const DEFAULT_CATEGORIES = [
  ['Supermercado', 'gasto'], ['Restaurantes', 'gasto'], ['Transporte', 'gasto'], ['Combustible', 'gasto'],
  ['Vivienda', 'gasto'], ['Suministros', 'gasto'], ['Teléfono e internet', 'gasto'], ['Salud', 'gasto'],
  ['Seguros', 'gasto'], ['Ocio', 'gasto'], ['Ropa', 'gasto'], ['Suscripciones', 'gasto'],
  ['Compras online', 'gasto'], ['Educación', 'gasto'], ['Préstamos e hipoteca', 'gasto'],
  ['Comisiones bancarias', 'gasto'], ['Impuestos', 'gasto'], ['Efectivo', 'gasto'], ['Otros gastos', 'gasto'],
  ['Nómina', 'ingreso'], ['Otros ingresos', 'ingreso'], ['Traspasos entre cuentas', 'traspaso'],
  ['Plan de pensiones', 'traspaso'],
];

const DEFAULT_RULES = {
  'Supermercado': ['mercadona', 'carrefour', 'lidl', 'alcampo', 'eroski', 'consum', 'aldi', 'supermercados dia', 'hipercor', 'ahorramas'],
  'Combustible': ['repsol', 'cepsa', 'galp', 'moeve', 'ballenoil', 'plenoil'],
  'Transporte': ['renfe', 'uber', 'cabify', 'metro de madrid', 'emt', 'bolt', 'iryo', 'ouigo'],
  'Suscripciones': ['netflix', 'spotify', 'hbo', 'max', 'disney', 'amazon prime', 'apple com bill', 'icloud', 'youtube'],
  'Compras online': ['amazon', 'aliexpress', 'paypal'],
  'Suministros': ['iberdrola', 'endesa', 'naturgy', 'holaluz', 'totalenergies', 'canal de isabel ii', 'aguas de'],
  'Teléfono e internet': ['movistar', 'vodafone', 'orange', 'digi', 'masmovil', 'pepephone', 'jazztel', 'yoigo', 'lowi'],
  'Nómina': ['nomina'],
  'Efectivo': ['cajero', 'retirada de efectivo', 'reintegro'],
  'Comisiones bancarias': ['comision'],
  'Traspasos entre cuentas': ['traspaso'],
  'Plan de pensiones': ['plan de pensiones', 'plan pensiones', 'aportacion plan'],
  'Préstamos e hipoteca': ['prestamo', 'hipoteca', 'recibo prestamo'],
  'Seguros': ['mapfre', 'mutua madrilena', 'allianz', 'axa', 'sanitas', 'adeslas', 'linea directa'],
};

async function load() {
  for (const s of ['accounts', 'transactions', 'categories', 'rules', 'loans', 'families', 'assets']) state[s] = await db.getAll(s);
  const meta = await db.getAll('meta');
  state.meta = Object.fromEntries(meta.map((m) => [m.id, m.value]));
  if (!state.meta.seeded) {
    const cats = DEFAULT_CATEGORIES.map(([name, kind]) => ({ id: uid(), name, kind }));
    const byName = Object.fromEntries(cats.map((c) => [c.name, c.id]));
    const rules = [];
    for (const [cat, patterns] of Object.entries(DEFAULT_RULES)) {
      for (const pattern of patterns) rules.push({ id: uid(), pattern, categoryId: byName[cat], builtin: true });
    }
    await db.putMany('categories', cats);
    await db.putMany('rules', rules);
    await setMeta('seeded', true);
    state.categories = cats;
    state.rules = rules;
  }
  await migrate();
}

// Migraciones de datos. Se ejecutan al arrancar y también tras restaurar una copia antigua,
// porque dependen de marcas en 'meta' que las copias antiguas no tienen. Nunca borran nada.
async function migrate() {
  if (!state.meta.familiesV1) {
    // 1) Familias por defecto (solo si no hay ninguna) y asignación de cada categoría existente.
    if (!state.families.length) {
      state.families = DEFAULT_FAMILIES.map((f, i) => ({ id: uid(), key: f.key, name: f.name, icon: f.icon, order: i }));
      await db.putMany('families', state.families);
    }
    const byKey = Object.fromEntries(state.families.filter((f) => f.key).map((f) => [f.key, f.id]));
    const changed = [];
    for (const c of state.categories) {
      if (c.familyId) continue;
      const fid = byKey[guessFamilyKey(c.name, c.kind)];
      if (fid) { c.familyId = fid; changed.push(c); }
    }
    await db.putMany('categories', changed);
    // 2) Categoría y reglas para las aportaciones al plan de pensiones (no cuentan como gasto).
    if (!state.categories.some((c) => words(c.name) === 'plan de pensiones')) {
      const c = { id: uid(), name: 'Plan de pensiones', kind: 'traspaso', familyId: byKey.traspasos || null };
      await db.put('categories', c);
      state.categories.push(c);
      const rules = ['plan de pensiones', 'plan pensiones', 'aportacion plan'].map((pattern) => ({ id: uid(), pattern, categoryId: c.id, builtin: true }));
      await db.putMany('rules', rules);
      state.rules.push(...rules);
    }
    await setMeta('familiesV1', true);
  }
}

async function setMeta(id, value) {
  await db.put('meta', { id, value });
  state.meta[id] = value;
}

// ---------------------------------------------------------------- lógica

const catById = (id) => state.categories.find((c) => c.id === id) || null;
const accById = (id) => state.accounts.find((a) => a.id === id) || null;

function sortedRules() {
  // Patrones más largos primero: "amazon prime" gana a "amazon".
  return [...state.rules].sort((a, b) => words(b.pattern).length - words(a.pattern).length);
}

function categorize(description, rules = sortedRules()) {
  const r = rules.find((rule) => matchesPattern(description, rule.pattern));
  return r ? r.categoryId : null;
}

// Prioridad: reglas creadas por ti > categoría que trae el banco > reglas de ejemplo de la app.
function resolveCategory(t, rules = sortedRules()) {
  return categorize(t.description, rules.filter((r) => !r.builtin))
    || (t.bankCategoryId && catById(t.bankCategoryId) ? t.bankCategoryId : null)
    || categorize(t.description, rules.filter((r) => r.builtin));
}

function inferKind(topCategory, subCategory, amount) {
  const txt = words(`${topCategory} ${subCategory}`);
  if (/excluid|traspaso|ahorro/.test(txt)) return 'traspaso';
  if (/ingreso|nomina|pension|prestacion/.test(txt) && amount >= 0) return 'ingreso';
  return amount < 0 ? 'gasto' : 'ingreso';
}

// Busca o crea la categoría equivalente a la del banco (usa la subcategoría si existe).
async function bankCategory(top, sub, amount) {
  const name = (sub || top || '').trim();
  if (!name) return null;
  const existing = state.categories.find((c) => words(c.name) === words(name) || (c.aliases || []).some((a) => words(a) === words(name)));
  if (existing) return existing.id;
  const kind = inferKind(top, sub, amount);
  // Familia: primero por la subcategoría; si no encaja, por la categoría principal del banco.
  let key = guessFamilyKey(name, kind);
  if (key === 'otros' && top && sub) key = guessFamilyKey(top, kind);
  const fam = state.families.find((f) => f.key === key);
  const c = { id: uid(), name, kind, fromBank: true, familyId: fam ? fam.id : null };
  await db.put('categories', c);
  state.categories.push(c);
  return c.id;
}

function txKind(t) {
  const c = catById(t.categoryId);
  if (c) return c.kind;
  return t.amount < 0 ? 'gasto' : 'ingreso';
}

function accountBalance(acc) {
  const ref = acc.balanceRef || { cents: 0, date: '0000-00-00' };
  return ref.cents + state.transactions
    .filter((t) => t.accountId === acc.id && t.date > ref.date)
    .reduce((s, t) => s + t.amount, 0);
}

// Rango de meses 'YYYY-MM' (ambos incluidos) según el periodo elegido, terminando en el mes seleccionado.
function periodRange(month, period) {
  const [y, m] = month.split('-').map(Number);
  const shift = (n) => { const d = new Date(Date.UTC(y, m - 1 - n, 1)); return d.toISOString().slice(0, 7); };
  if (period === '3m') return { from: shift(2), to: month, months: 3 };
  if (period === '12m') return { from: shift(11), to: month, months: 12 };
  if (period === 'anio') return { from: `${y}-01`, to: `${y}-12`, months: 12 };
  return { from: month, to: month, months: 1 };
}

const inRange = (dateISO, r) => dateISO.slice(0, 7) >= r.from && dateISO.slice(0, 7) <= r.to;

// Parte del préstamo que te corresponde (p. ej. hipoteca al 50 % con tu pareja).
const shareOf = (l) => (l.sharePct == null ? 100 : l.sharePct) / 100;
const mine = (l, cents) => Math.round(cents * shareOf(l));

// Cuotas previstas de cada préstamo dentro del rango, ya multiplicadas por tu parte.
function loanPayments(range) {
  return state.loans.map((l) => {
    const rows = schedule(l).filter((r) => inRange(r.date, range));
    return {
      loan: l,
      count: rows.length,
      months: new Set(rows.map((r) => r.date.slice(0, 7))),
      payment: mine(l, rows.reduce((s, r) => s + r.payment, 0)),
      interest: mine(l, rows.reduce((s, r) => s + r.interest, 0)),
      principal: mine(l, rows.reduce((s, r) => s + r.principal, 0)),
    };
  }).filter((x) => x.count > 0);
}

function monthStats(range) {
  const txs = state.transactions.filter((t) => inRange(t.date, range));
  const byCat = new Map();
  let income = 0, expense = 0;
  for (const t of txs) {
    const kind = txKind(t);
    if (kind === 'traspaso') continue;
    if (kind === 'ingreso') { income += t.amount; continue; }
    expense += -t.amount;
    const key = t.categoryId || '';
    byCat.set(key, (byCat.get(key) || 0) + -t.amount);
  }
  const cats = [...byCat.entries()]
    .map(([id, cents]) => ({ id, name: id ? catById(id)?.name || 'Categoría borrada' : 'Sin categoría', cents }))
    .sort((a, b) => b.cents - a.cents);
  // Meses con movimientos: la media se calcula sobre ellos para no diluirla con meses sin datos importados.
  const monthsWithData = new Set(txs.map((t) => t.date.slice(0, 7))).size;
  return { income, expense, cats, count: txs.length, monthsWithData };
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const monthLong = (ym) => `${MONTHS_LONG[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5)) - 1]}${ym.slice(2, 4) !== todayISO().slice(2, 4) ? ' ' + ym.slice(2, 4) : ''}`;

// Ingresos y gastos de los n meses que terminan en `month`.
function monthlySeries(month, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const ym = shiftMonth(month, -i);
    const st = monthStats({ from: ym, to: ym, months: 1 });
    out.push({ ym, label: monthLabel(ym), income: st.income, expense: st.expense, count: st.count });
  }
  return out;
}

const isMortgage = (l) => l.kind === 'hipoteca';
const DEBT_FILTERS = { todas: 'Hipoteca y préstamos', hipoteca: 'Solo hipoteca', prestamos: 'Solo préstamos y otras deudas' };
const filteredLoans = () => state.loans.filter((l) => state.debtFilter === 'todas' || (state.debtFilter === 'hipoteca') === isMortgage(l));
function debtFilterSelect() {
  return field('Ver', h('select', { onchange: (e) => { state.debtFilter = e.target.value; render(); } },
    Object.entries(DEBT_FILTERS).map(([k, v]) => h('option', { value: k, selected: state.debtFilter === k }, v))));
}
function debtSplit(dateISO, list = state.loans) {
  let mortgage = 0, loans = 0;
  for (const l of list) {
    const v = mine(l, pendingAt(l, dateISO));
    if (isMortgage(l)) mortgage += v; else loans += v;
  }
  return { mortgage, loans, total: mortgage + loans };
}

const isNeed = (c) => (c && c.need != null ? c.need : defaultNeed(c ? c.name : ''));

const famById = (id) => state.families.find((f) => f.id === id) || null;
const sortedFamilies = () => [...state.families].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name, 'es'));
// Color estable por familia (según su posición en la lista de familias).
const famColor = (id) => {
  const i = sortedFamilies().findIndex((f) => f.id === id);
  return `--c${i < 0 ? 8 : (i % 8) + 1}`;
};

// ¿Encaja el movimiento con el filtro de categoría de Movimientos?
function matchesCategoryFilter(t, f) {
  if (!f) return true;
  if (f === 'none') return !t.categoryId;
  if (f === 'wants') return txKind(t) === 'gasto' && !!t.categoryId && !isNeed(catById(t.categoryId));
  if (f.startsWith('fam:')) {
    const id = f.slice(4);
    const c = catById(t.categoryId);
    return id ? !!c && c.familyId === id : !c || !c.familyId || !famById(c.familyId);
  }
  return t.categoryId === f;
}

// Patrimonio a una fecha: cuentas + bienes + planes de pensiones − deudas (todo en tu parte).
function netWorth(dateISO) {
  const cash = state.accounts.reduce((s, a) => s + accountBalance(a), 0);
  let props = 0, pensions = 0, invest = 0;
  for (const a of state.assets) {
    const v = assetValue(a, dateISO);
    const k = assetClass(a);
    if (k === 'pension') pensions += v; else if (k === 'inversion') invest += v; else props += v;
  }
  const debt = debtSplit(dateISO).total;
  return { cash, props, pensions, invest, debt, net: cash + props + pensions + invest - debt };
}

// Abre Movimientos con un filtro de categoría y el mismo periodo que se está viendo en el resumen.
function showMovements(categoryId, range) {
  state.filter = { accountId: '', categoryId, text: '' };
  if (range.from === range.to) { state.txPeriod = 'mes'; state.month = range.from; }
  else { state.txPeriod = 'rango'; state.txFrom = `${range.from}-01`; state.txTo = lastDayOfMonth(range.to); }
  state.txLimit = 100;
  go('movimientos');
}

// Medias mensuales de los últimos 3 meses completos con datos (si no hay, el mes actual).
function recentAverages() {
  const cur = todayISO().slice(0, 7);
  let months = [1, 2, 3].map((i) => shiftMonth(cur, -i));
  let withData = months.filter((ym) => state.transactions.some((t) => t.date.startsWith(ym)));
  if (!withData.length) withData = state.transactions.some((t) => t.date.startsWith(cur)) ? [cur] : [];
  const n = Math.max(1, withData.length);
  let income = 0, needs = 0, wants = 0;
  const byCat = new Map();
  for (const t of state.transactions) {
    if (!withData.includes(t.date.slice(0, 7))) continue;
    const kind = txKind(t);
    if (kind === 'traspaso') continue;
    if (kind === 'ingreso') { income += t.amount; continue; }
    const c = catById(t.categoryId);
    if (isNeed(c)) needs += -t.amount; else wants += -t.amount;
    const key = t.categoryId || '';
    byCat.set(key, (byCat.get(key) || 0) + -t.amount);
  }
  const cats = [...byCat.entries()].map(([id, cents]) => ({ id, cat: catById(id), name: id ? catById(id)?.name || 'Categoría borrada' : 'Sin categoría', avg: Math.round(cents / n) }));
  return { months: withData, income: Math.round(income / n), needs: Math.round(needs / n), wants: Math.round(wants / n), cats };
}

// ---------------------------------------------------------------- DOM

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const money = (cents, cls = '') => h('span', { class: `money ${cents < 0 ? 'neg' : 'pos'} ${cls}` }, eur(cents));
const card = (...children) => h('section', { class: 'card' }, ...children);
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
// Igual que field pero sin <label>: para controles con varios botones dentro.
const fieldBox = (label, el) => h('div', { class: 'field' }, h('span', {}, label), el);

// Selector de mes con flechas para ir al anterior/siguiente.
function monthStepper() {
  const set = (ym) => { state.month = ym || todayISO().slice(0, 7); state.txLimit = 100; render(); };
  return h('div', { class: 'stepper' },
    h('button', { class: 'step', type: 'button', 'aria-label': 'Mes anterior', onclick: () => set(shiftMonth(state.month, -1)) }, '‹'),
    h('input', { type: 'month', value: state.month, 'aria-label': 'Mes', onchange: (e) => set(e.target.value) }),
    h('button', { class: 'step', type: 'button', 'aria-label': 'Mes siguiente', onclick: () => set(shiftMonth(state.month, 1)) }, '›'));
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function flash(text, kind = 'ok') {
  state.flash = { text, kind };
  render();
}

function render() {
  const main = document.getElementById('main');
  const scroll = window.scrollY;
  main.replaceChildren();
  if (state.flash) {
    const f = state.flash;
    main.append(h('div', { class: `flash ${f.kind}`, role: 'status', onclick: () => { state.flash = null; render(); } }, f.text));
  }
  const views = { resumen: viewResumen, movimientos: viewMovimientos, patrimonio: viewPatrimonio, deudas: viewDeudas, plan: viewPlan, ajustes: viewAjustes };
  main.append(...[views[state.tab]()].flat(Infinity).filter((x) => x != null && x !== false));
  for (const b of document.querySelectorAll('nav button')) {
    b.classList.toggle('active', b.dataset.tab === state.tab);
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  document.getElementById('fab').hidden = state.tab === 'ajustes';
  window.scrollTo(0, scroll);
}

function go(tab) {
  state.tab = tab;
  state.openLoanId = null;
  state.openAssetId = null;
  state.flash = null;
  render();
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- Resumen

function viewResumen() {
  const today = todayISO();
  const range = periodRange(state.month, state.period);
  const stats = monthStats(range);
  const divisor = Math.max(1, stats.monthsWithData);
  const avg = (c) => Math.round(c / divisor);
  const multi = range.months > 1;
  const out = [];

  const lastBackup = state.meta.lastBackup;
  const daysSince = lastBackup ? Math.floor((Date.now() - Date.parse(lastBackup)) / 86400000) : null;
  if ((state.transactions.length || state.loans.length) && (daysSince === null || daysSince > 7)) {
    out.push(h('div', { class: 'flash warn' },
      daysSince === null ? 'Aún no tienes copia de seguridad. Si borras Safari o pierdes el móvil, pierdes los datos. ' :
        `Última copia hace ${daysSince} días. `,
      getBackupPass() ? quickBackupButton('Copiar a iCloud') : h('button', { class: 'link', onclick: () => go('ajustes') }, 'Hacer copia')));
  }

  const split = debtSplit(today);
  const nw = netWorth(today);
  const heroItem = (icon, label, cents) => h('div', {}, h('small', {}, `${icon} ${label}`), h('strong', { class: 'money' }, eur(cents)));
  out.push(h('section', { class: 'hero', role: 'button', tabindex: '0', onclick: () => go('patrimonio') },
    h('div', { class: 'row' }, h('small', {}, 'Patrimonio neto'), h('small', {}, 'Ver detalle ›')),
    h('div', { class: 'hero-amount money' }, eur(nw.net)),
    h('div', { class: 'hero-grid' },
      heroItem('💳', 'Cuentas', nw.cash),
      heroItem('📈', 'Inversiones', nw.invest),
      heroItem('🏠', 'Bienes', nw.props),
      heroItem('🧓', 'Pensiones', nw.pensions),
      h('div', { class: 'wide' }, h('small', {}, '📉 Deudas'), h('strong', { class: 'money' }, eur(-nw.debt))))));

  if (state.loans.length) {
    out.push(card(
      h('div', { class: 'row' }, h('h2', {}, 'Deuda total (tu parte)'), money(-split.total, 'big')),
      stackedBar([
        { label: 'Hipoteca', value: split.mortgage, color: '--s1' },
        { label: 'Préstamos y otras deudas', value: split.loans, color: '--s2' },
      ], { fmt: eur }),
      h('div', { class: 'split' },
        h('div', {}, h('small', {}, h('span', { class: 'sw', style: 'background:var(--s1)' }), 'Hipoteca'), h('strong', {}, eur(split.mortgage))),
        h('div', {}, h('small', {}, h('span', { class: 'sw', style: 'background:var(--s2)' }), 'Préstamos y otras'), h('strong', {}, eur(split.loans)))),
      h('p', { class: 'muted' }, 'Estimada con el cuadro de amortización de cada préstamo. ', h('button', { class: 'link', onclick: () => go('deudas') }, 'Ver deudas'))));
  }

  // Último mes con movimientos (normalmente el actual; si aún no has importado este mes, el anterior).
  const lastTx = state.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  const cur = lastTx ? lastTx.slice(0, 7) : todayISO().slice(0, 7);
  const thisMonth = monthStats({ from: cur, to: cur, months: 1 });
  const rate = thisMonth.income > 0 ? (thisMonth.income - thisMonth.expense) / thisMonth.income : 0;
  out.push(card(
    h('h2', {}, `Último mes: ${MONTHS[Number(cur.slice(5)) - 1]} ${cur.slice(0, 4)}${lastTx && lastTx.slice(0, 7) === todayISO().slice(0, 7) ? ' (en curso)' : ''}`),
    h('div', { class: 'month' },
      h('div', { class: 'ringwrap' }, ring(Math.max(0, rate), { color: rate >= 0 ? '--s3' : '--s2' }),
        h('div', { class: 'ringlabel' }, h('strong', {}, thisMonth.income > 0 ? `${Math.round(rate * 100)} %` : '—'), h('small', {}, 'ahorro'))),
      h('div', { class: 'kpis' },
        h('div', {}, h('small', {}, 'Ingresos'), money(thisMonth.income)),
        h('div', {}, h('small', {}, 'Gastos'), money(-thisMonth.expense)),
        h('div', {}, h('small', {}, 'Ahorro'), money(thisMonth.income - thisMonth.expense)))),
    state.accounts.length ? null : h('p', {}, 'Empieza creando una cuenta en ', h('button', { class: 'link', onclick: () => go('ajustes') }, 'Ajustes'), '.')));

  const series = monthlySeries(state.month, 12);
  const firstWithData = series.findIndex((x) => x.count > 0);
  const shown = firstWithData < 0 ? series.slice(-6) : series.slice(Math.min(firstWithData, series.length - 6));
  out.push(card(
    h('h2', {}, 'Ingresos y gastos por mes'),
    legend([{ label: 'Ingresos', color: '--s1' }, { label: 'Gastos', color: '--s2' }]),
    groupedColumns(shown.map((x) => ({ label: x.label, values: [x.income / 100, x.expense / 100] })),
      [{ label: 'Ingresos', color: '--s1' }, { label: 'Gastos', color: '--s2' }], { fmt: (v) => eur(Math.round(v * 100)) }),
    h('details', {}, h('summary', {}, 'Ver tabla'),
      h('div', { class: 'tablewrap' }, h('table', { class: 'loanpay' },
        h('thead', {}, h('tr', {}, ['Mes', 'Ingresos', 'Gastos', 'Ahorro'].map((x) => h('th', {}, x)))),
        h('tbody', {}, shown.map((x) => h('tr', {}, h('td', { class: 'left' }, x.label), h('td', {}, eur(x.income)), h('td', {}, eur(x.expense)), h('td', {}, eur(x.income - x.expense))))))))));

  if (state.accounts.length > 1) {
    out.push(card(h('h2', {}, 'Cuentas'), h('ul', { class: 'plain' }, state.accounts.map((a) =>
      h('li', { class: 'row' }, h('span', {}, a.name), money(accountBalance(a)))))));
  }

  const PERIODS = { mes: 'Mes', '3m': 'Últimos 3 meses', '12m': 'Últimos 12 meses', anio: 'Año completo' };
  const label = range.from === range.to ? monthLong(range.from) : `${monthLong(range.from)} a ${monthLong(range.to)}`;
  const pctOf = (c) => `${stats.expense ? Math.round((c / stats.expense) * 100) : 0} %`;
  const catLi = (c, color) => h('li', { onclick: () => showMovements(c.id || 'none', range) },
    h('div', { class: 'row' }, h('span', {}, c.name),
      h('span', {}, eur(c.cents), h('small', { class: 'muted' }, ` · ${pctOf(c.cents)}`), multi ? h('small', { class: 'muted' }, ` · ${eur(avg(c.cents))}/mes`) : null)),
    h('div', { class: 'bar' }, h('div', { style: `width:${Math.max(0, (c.cents / Math.max(1, stats.expense)) * 100).toFixed(1)}%;background:var(${color})` })));
  const groups = groupByFamily(stats.cats, state.categories, state.families);
  out.push(card(
    h('div', { class: 'stack' },
      field('Periodo', h('select', { onchange: (e) => { state.period = e.target.value; render(); } },
        Object.entries(PERIODS).map(([k, v]) => h('option', { value: k, selected: state.period === k }, v)))),
      fieldBox(state.period === 'anio' ? 'Año (elige cualquier mes)' : 'Hasta el mes', monthStepper())),
    h('p', { class: 'muted' }, label, multi ? ` · total y media al mes (sobre ${divisor} ${divisor === 1 ? 'mes' : 'meses'} con movimientos)` : ''),
    h('div', { class: 'kpis' },
      h('div', {}, h('small', {}, 'Ingresos'), money(stats.income), multi ? h('small', {}, `${eur(avg(stats.income))}/mes`) : null),
      h('div', {}, h('small', {}, 'Gastos'), money(-stats.expense), multi ? h('small', {}, `${eur(avg(stats.expense))}/mes`) : null),
      h('div', {}, h('small', {}, 'Ahorro'), money(stats.income - stats.expense), multi ? h('small', {}, `${eur(avg(stats.income - stats.expense))}/mes`) : null))));

  out.push(card(
    h('h2', {}, 'Gastos por familia'),
    groups.length ? [
      h('div', { class: 'donutwrap' }, donut(groups.map((g) => ({ label: `${g.icon} ${g.name}`, value: g.cents, color: famColor(g.id) })),
        { fmt: eur, center: eur(stats.expense), sub: multi ? 'en el periodo' : 'este mes' })),
      h('p', { class: 'muted small' }, 'Toca una familia para ver sus categorías, y una categoría para ver sus movimientos.'),
      h('ul', { class: 'fams' }, groups.map((g) => {
        const open = state.openFamilies.has(g.id);
        const color = famColor(g.id);
        return h('li', { class: `fam${open ? ' open' : ''}` },
          h('button', { class: 'fam-head', type: 'button', 'aria-expanded': String(open), onclick: () => {
            if (open) state.openFamilies.delete(g.id); else state.openFamilies.add(g.id);
            render();
          } },
          h('span', { class: 'fam-icon', style: `--fc:var(${color})` }, g.icon || '•'),
          h('span', { class: 'fam-name' }, g.name, h('small', {}, `${g.cats.length} ${g.cats.length === 1 ? 'categoría' : 'categorías'}`)),
          h('span', { class: 'fam-amt' }, h('span', { class: 'money' }, eur(g.cents)), h('small', {}, multi ? `${pctOf(g.cents)} · ${eur(avg(g.cents))}/mes` : pctOf(g.cents))),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
          h('div', { class: 'bar' }, h('div', { style: `width:${Math.max(0, (g.cents / Math.max(1, stats.expense)) * 100).toFixed(1)}%;background:var(${color})` })),
          open ? h('div', { class: 'fam-body' },
            h('ul', { class: 'bars' }, g.cats.map((c) => catLi(c, color))),
            h('button', { class: 'link', type: 'button', onclick: () => showMovements(`fam:${g.id}`, range) }, `Ver movimientos de ${g.name} ›`)) : null);
      }))]
      : h('p', { class: 'muted' }, 'Sin gastos en este periodo.')));

  // Detalle de gastos prescindibles del periodo.
  const wants = stats.cats.filter((c) => c.id && catById(c.id) && !isNeed(catById(c.id)) && c.cents > 0);
  const wantsTotal = wants.reduce((a, c) => a + c.cents, 0);
  out.push(card(
    h('div', { class: 'row' }, h('h2', {}, '✂️ Gastos prescindibles'), money(-wantsTotal, 'big')),
    stats.expense ? h('div', { class: 'meter' },
      h('div', { style: `width:${Math.min(100, (wantsTotal / stats.expense) * 100).toFixed(1)}%` })) : null,
    h('p', { class: 'muted' }, stats.expense
      ? `${pctOf(wantsTotal)} de tus gastos${stats.income > 0 ? ` y ${Math.round((wantsTotal / stats.income) * 100)} % de tus ingresos` : ''}${multi ? ` · ${eur(avg(wantsTotal))}/mes` : ''}.`
      : 'Sin gastos en este periodo.'),
    wants.length ? [
      h('ul', { class: 'bars' }, wants.map((c) => catLi(c, '--s2'))),
      h('p', {}, `Recortando un 20 % ahorrarías ${eur(Math.round(avg(wantsTotal) * 0.2))} al mes (${eur(Math.round(avg(wantsTotal) * 0.2) * 12)} al año).`),
      h('button', { class: 'secondary', type: 'button', onclick: () => showMovements('wants', range) }, 'Ver todos los movimientos prescindibles'),
    ] : null,
    h('p', { class: 'muted small' }, 'Qué cuenta como prescindible se decide por categoría en ', h('button', { class: 'link', onclick: () => go('ajustes') }, 'Ajustes → Categorías'), '.')));

  const lp = loanPayments(range);
  if (lp.length) {
    const tot = lp.reduce((a, x) => ({ payment: a.payment + x.payment, interest: a.interest + x.interest, principal: a.principal + x.principal }), { payment: 0, interest: 0, principal: 0 });
    const loanMonths = Math.max(1, new Set(lp.flatMap((x) => [...x.months])).size);
    const lavg = (c) => Math.round(c / loanMonths);
    out.push(card(
      h('h2', {}, 'Cuotas de préstamos (tu parte)'),
      h('p', { class: 'muted' }, 'Según el cuadro de cada préstamo. Los intereses son el coste real; el capital reduce tu deuda. Las cuotas que se cargan en una cuenta importada ya aparecen también en los gastos de arriba.'),
      h('div', { class: 'tablewrap' }, h('table', { class: 'loanpay' },
        h('thead', {}, h('tr', {}, ['Préstamo', 'Cuota', 'Intereses', 'Capital'].map((x) => h('th', {}, x)))),
        h('tbody', {},
          lp.map((x) => h('tr', {}, h('td', { class: 'left' }, x.loan.name), h('td', {}, eur(x.payment)), h('td', {}, eur(x.interest)), h('td', {}, eur(x.principal)))),
          lp.length > 1 ? h('tr', { class: 'total' }, h('td', { class: 'left' }, 'Total'), h('td', {}, eur(tot.payment)), h('td', {}, eur(tot.interest)), h('td', {}, eur(tot.principal))) : null,
          multi ? h('tr', { class: 'muted' }, h('td', { class: 'left' }, 'Media al mes'), h('td', {}, eur(lavg(tot.payment))), h('td', {}, eur(lavg(tot.interest))), h('td', {}, eur(lavg(tot.principal)))) : null))),
    ));
  }
  return out;
}

// ---------------------------------------------------------------- Movimientos

function categorySelect(value, onchange, { includeEmpty = 'Sin categoría', name } = {}) {
  const groups = { gasto: 'Gastos', ingreso: 'Ingresos', traspaso: 'Traspasos' };
  return h('select', { name, onchange },
    h('option', { value: '' }, includeEmpty),
    Object.entries(groups).map(([kind, label]) => h('optgroup', { label },
      state.categories.filter((c) => c.kind === kind).sort((a, b) => a.name.localeCompare(b.name, 'es'))
        .map((c) => h('option', { value: c.id, selected: c.id === value }, c.name)))));
}

// Selector del filtro de categoría de Movimientos: todas, grupos especiales, familias y categorías.
function categoryFilterSelect(value, onchange) {
  const s = categorySelect(value, onchange, { includeEmpty: 'Todas las categorías' });
  const special = h('optgroup', { label: 'Grupos' },
    h('option', { value: 'none', selected: value === 'none' }, 'Sin categoría'),
    h('option', { value: 'wants', selected: value === 'wants' }, '✂️ Gastos prescindibles'));
  const fams = h('optgroup', { label: 'Familias' },
    sortedFamilies().map((f) => h('option', { value: `fam:${f.id}`, selected: value === `fam:${f.id}` }, `${f.icon || ''} ${f.name}`.trim())),
    h('option', { value: 'fam:', selected: value === 'fam:' }, 'Sin familia'));
  s.insertBefore(fams, s.children[1]);
  s.insertBefore(special, s.children[1]);
  return s;
}

function viewMovimientos() {
  const f = state.filter;
  const text = words(f.text);
  const range = txDateRange(state.txPeriod, state.month, state.txFrom, state.txTo);
  const list = state.transactions
    .filter((t) => !range || (t.date >= range.from && t.date <= range.to))
    .filter((t) => !f.accountId || t.accountId === f.accountId)
    .filter((t) => matchesCategoryFilter(t, f.categoryId))
    .filter((t) => !text || words(t.description).includes(text))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.seq || 0) - (a.seq || 0));
  let inc = 0, exp = 0;
  for (const t of list) { if (t.amount >= 0) inc += t.amount; else exp += t.amount; }
  const reset = () => { state.txLimit = 100; render(); };
  const MODES = { mes: 'Mes', rango: 'Fechas', todos: 'Todos' };

  const filters = card(
    h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Periodo' }, Object.entries(MODES).map(([k, v]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.txPeriod === k), class: state.txPeriod === k ? 'on' : '', onclick: () => {
        state.txPeriod = k;
        if (k === 'rango' && !state.txFrom) { state.txFrom = `${state.month}-01`; state.txTo = lastDayOfMonth(state.month); }
        reset();
      } }, v))),
    state.txPeriod === 'mes' ? fieldBox('Mes', monthStepper()) : null,
    state.txPeriod === 'rango' ? h('div', { class: 'grid2' },
      field('Desde', h('input', { type: 'date', value: state.txFrom, onchange: (e) => { state.txFrom = e.target.value; reset(); } })),
      field('Hasta', h('input', { type: 'date', value: state.txTo, onchange: (e) => { state.txTo = e.target.value; reset(); } }))) : null,
    h('div', { class: 'grid2' },
      field('Cuenta', h('select', { onchange: (e) => { f.accountId = e.target.value; reset(); } },
        h('option', { value: '' }, 'Todas las cuentas'),
        state.accounts.map((a) => h('option', { value: a.id, selected: a.id === f.accountId }, a.name)))),
      field('Categoría', categoryFilterSelect(f.categoryId, (e) => { f.categoryId = e.target.value; reset(); })),
      field('Buscar', h('input', { type: 'search', value: f.text, placeholder: 'mercadona…', onchange: (e) => { f.text = e.target.value; reset(); } }))),
    (f.accountId || f.categoryId || f.text) ? h('button', { class: 'link', type: 'button', onclick: () => { state.filter = { accountId: '', categoryId: '', text: '' }; reset(); } }, 'Quitar filtros') : null,
    h('div', { class: 'kpis' },
      h('div', {}, h('small', {}, `${list.length} movimientos`), money(inc + exp)),
      h('div', {}, h('small', {}, 'Entradas'), money(inc)),
      h('div', {}, h('small', {}, 'Salidas'), money(exp))),
  );

  const shown = list.slice(0, state.txLimit);
  const items = h('ul', { class: 'txs' }, shown.map(txItem));
  const more = list.length > shown.length
    ? h('button', { class: 'secondary wide', type: 'button', onclick: () => { state.txLimit += 200; render(); } }, `Mostrar más (quedan ${list.length - shown.length})`)
    : null;
  return [filters,
    list.length ? [items, more] : card(h('p', { class: 'muted' }, 'No hay movimientos con estos filtros.')),
    card(h('h2', {}, 'Añadir movimiento'), quickAddButtons())];
}

function txItem(t) {
  const li = h('li', { class: 'tx' });
  const ruleBox = h('div', { class: 'rulebox', hidden: true });
  const sel = categorySelect(t.categoryId, async (e) => {
    t.categoryId = e.target.value || null;
    t.manualCategory = true;
    await db.put('transactions', t);
    if (t.categoryId) {
      ruleBox.hidden = false;
      ruleBox.replaceChildren(...reclassifyOptions(t));
    }
  });
  let confirmDel = false;
  const del = h('button', { class: 'icon', title: 'Borrar', onclick: async () => {
    if (!confirmDel) { confirmDel = true; del.textContent = '¿Borrar?'; return; }
    await db.remove('transactions', t.id);
    if (t.receiptId) await db.remove('receipts', t.receiptId);
    state.transactions = state.transactions.filter((x) => x.id !== t.id);
    render();
  } }, '×');
  li.append(
    h('div', { class: 'row' }, h('span', { class: 'date' }, t.date.split('-').reverse().join('/')), money(t.amount)),
    h('div', { class: 'desc' }, t.description,
      t.receiptId ? h('button', { class: 'icon clip', type: 'button', title: 'Ver tique', 'aria-label': 'Ver foto del tique', onclick: () => showReceipt(t) }, '📎') : null,
      t.source === 'voz' ? h('span', { class: 'tag', title: 'Añadido por voz' }, '🎤') : null),
    t.note ? h('small', { class: 'muted' }, t.note) : '',
    h('div', { class: 'row' }, h('small', { class: 'muted' }, accById(t.accountId)?.name || ''), sel, del),
    ruleBox);
  return li;
}

// Tras cambiar la categoría de un movimiento: aplicar a los que tienen el mismo concepto y/o crear regla.
function reclassifyOptions(t) {
  const key = words(t.description);
  const same = state.transactions.filter((x) => x.id !== t.id && words(x.description) === key && x.categoryId !== t.categoryId);
  return [
    same.length ? h('button', { class: 'secondary', type: 'button', onclick: async () => {
      for (const x of same) { x.categoryId = t.categoryId; x.manualCategory = true; }
      await db.putMany('transactions', same);
      flash(`${same.length + 1} movimientos con el mismo concepto pasan a ${catById(t.categoryId)?.name}.`);
    } }, `Aplicar a los otros ${same.length} con el mismo concepto`) : h('small', { class: 'muted' }, 'Ningún otro movimiento tiene exactamente este concepto. '),
    ruleQuickForm(t),
  ];
}

function ruleQuickForm(t) {
  const input = h('input', { name: 'pattern', value: words(t.description).split(' ').slice(0, 3).join(' ') });
  return h('form', { class: 'inline', onsubmit: async (e) => {
    e.preventDefault();
    const pattern = words(input.value);
    if (!pattern) return;
    const rule = { id: uid(), pattern, categoryId: t.categoryId };
    await db.put('rules', rule);
    state.rules.push(rule);
    const n = await applyRules(true);
    flash(`Regla creada. ${n} movimientos recategorizados (los que cambiaste a mano no se tocan).`);
  } },
  h('small', {}, `Crear regla: si contiene`), input, h('button', { type: 'submit' }, `→ ${catById(t.categoryId)?.name}`));
}

// ---------------------------------------------------------------- Añadir movimiento (a mano, voz, tique)

// Hoja inferior (bottom sheet) sobre la pantalla actual. Solo hay una abierta a la vez.
let sheetEl = null;
function closeSheet() {
  if (sheetEl) { sheetEl.remove(); sheetEl = null; document.body.classList.remove('sheet-open'); }
  stopListening();
}
function openSheet(title, ...content) {
  closeSheet();
  const body = h('div', { class: 'sheet-body' }, ...content);
  sheetEl = h('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === sheetEl) closeSheet(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'sheet-grip', 'aria-hidden': 'true' }),
      h('div', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'icon close', type: 'button', 'aria-label': 'Cerrar', onclick: closeSheet }, '✕')),
      body));
  document.body.append(sheetEl);
  document.body.classList.add('sheet-open');
  return body;
}

function quickAddButtons() {
  return h('div', { class: 'quick' },
    h('button', { type: 'button', class: 'quick-btn', onclick: () => openManual() }, h('span', { class: 'qi' }, '✍️'), h('span', {}, 'A mano')),
    h('button', { type: 'button', class: 'quick-btn', onclick: () => openVoice() }, h('span', { class: 'qi' }, '🎤'), h('span', {}, 'Por voz')),
    h('button', { type: 'button', class: 'quick-btn', onclick: () => openReceipt() }, h('span', { class: 'qi' }, '📷'), h('span', {}, 'Foto de tique')));
}

function openQuickAdd() {
  if (!state.accounts.length) {
    openSheet('Añadir movimiento', h('p', {}, 'Primero crea una cuenta (puede ser "Efectivo" o "Tarjeta").'),
      h('button', { class: 'wide', type: 'button', onclick: () => { closeSheet(); go('ajustes'); } }, 'Ir a Ajustes'));
    return;
  }
  openSheet('Añadir movimiento', quickAddButtons(),
    h('p', { class: 'muted small' }, 'Todo se procesa en tu iPhone: ni las fotos ni el audio se envían a ningún servicio de esta app.'));
}

function openManual(draft = {}) { openSheet('Nuevo movimiento', txReviewForm(draft)); }

// Categoría sugerida: primero tus reglas; si ninguna encaja, la categoría que más has usado
// en movimientos con la misma primera palabra significativa (aprende de lo que ya has clasificado).
function suggestCategory(description) {
  const byRule = resolveCategory({ description });
  if (byRule) return byRule;
  const key = words(description).split(' ').find((w) => w.length > 3 && !/^\d+$/.test(w));
  if (!key) return null;
  const count = new Map();
  for (const t of state.transactions) {
    if (!t.categoryId || !(' ' + words(t.description) + ' ').includes(' ' + key + ' ')) continue;
    count.set(t.categoryId, (count.get(t.categoryId) || 0) + 1);
  }
  let best = null, n = 0;
  for (const [id, c] of count) if (c > n && catById(id)) { best = id; n = c; }
  if (best) return best;
  // Por último, si el concepto contiene literalmente el nombre de una categoría ("cena restaurantes" -> Restaurantes).
  const c = state.categories.find((x) => x.kind !== 'traspaso' && words(description).includes(words(x.name)));
  return c ? c.id : null;
}

/**
 * Formulario de revisión antes de guardar. draft: { date, description, amount (céntimos, positivo), kind, note,
 *   unsure: { campo: true }, receipt: { dataUrl, text } }
 */
function txReviewForm(draft = {}) {
  const unsure = draft.unsure || {};
  const lastAcc = state.meta.lastAccountId && accById(state.meta.lastAccountId) ? state.meta.lastAccountId : state.accounts[0]?.id;
  const catSel = categorySelect(draft.categoryId || (draft.description ? suggestCategory(draft.description) || '' : ''), null, { includeEmpty: 'Automática', name: 'categoryId' });
  let catTouched = !!draft.categoryId;
  catSel.addEventListener('change', () => { catTouched = true; });
  const desc = h('input', { name: 'description', required: true, value: draft.description || '', placeholder: 'Mercadona, gasolina…', autocomplete: 'off',
    oninput: (e) => { if (!catTouched) catSel.value = suggestCategory(e.target.value) || ''; } });
  const mark = (k, el) => (unsure[k] ? h('div', { class: 'unsure' }, el, h('small', {}, 'Revisa este dato')) : el);
  const kind = draft.kind || 'gasto';
  const form = h('form', { class: 'grid2 review', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const amount = parseAmount(d.amount);
    const date = parseDate(d.date);
    if (amount === null || amount === 0 || !date || !d.description.trim()) return sheetMsg(form, 'Revisa fecha, concepto e importe.');
    const signed = d.sign === 'gasto' ? -Math.abs(amount) : Math.abs(amount);
    const t = { id: uid(), accountId: d.accountId, date, description: d.description.trim(), amount: signed,
      categoryId: d.categoryId || suggestCategory(d.description) || null, manualCategory: !!d.categoryId, hash: 'manual:' + uid(), seq: Date.now() };
    if (d.note && d.note.trim()) t.note = d.note.trim();
    if (draft.source) t.source = draft.source;
    if (draft.receipt) {
      const r = { id: uid(), txId: t.id, dataUrl: draft.receipt.dataUrl, text: draft.receipt.text || '', createdAt: new Date().toISOString() };
      await db.put('receipts', r);
      t.receiptId = r.id;
    }
    await db.put('transactions', t);
    state.transactions.push(t);
    await setMeta('lastAccountId', d.accountId);
    closeSheet();
    flash(`${signed < 0 ? 'Gasto' : 'Ingreso'} de ${formatEUR(Math.abs(signed))} añadido${catById(t.categoryId) ? ` en ${catById(t.categoryId).name}` : ''}.`);
  } },
  h('div', { class: 'seg span2', role: 'radiogroup', 'aria-label': 'Tipo' },
    ['gasto', 'ingreso'].map((k) => h('label', { class: 'segopt' }, h('input', { type: 'radio', name: 'sign', value: k, checked: kind === k }), h('span', {}, k === 'gasto' ? 'Gasto' : 'Ingreso')))),
  h('label', { class: 'field span2' }, h('span', {}, 'Importe (€)'), mark('amount', h('input', { name: 'amount', inputmode: 'decimal', required: true, placeholder: '12,50', class: 'amount-input',
    value: draft.amount != null ? fmtCents(Math.abs(draft.amount)) : '' }))),
  field('Fecha', mark('date', h('input', { type: 'date', name: 'date', value: draft.date || todayISO(), required: true }))),
  field('Concepto', mark('description', desc)),
  field('Categoría', catSel),
  field('Cuenta', h('select', { name: 'accountId' }, state.accounts.map((a) => h('option', { value: a.id, selected: a.id === lastAcc }, a.name)))),
  field('Nota (opcional)', h('input', { name: 'note', value: draft.note || '', placeholder: 'NIF, nº de factura…' })),
  draft.receipt ? h('details', { class: 'span2' }, h('summary', {}, 'Ver foto y texto leído'),
    h('img', { class: 'receipt-img', src: draft.receipt.dataUrl, alt: 'Foto del tique' }),
    draft.receipt.text ? h('pre', { class: 'ocrtext' }, draft.receipt.text) : null) : null,
  h('div', { class: 'msg span2', role: 'alert' }),
  h('button', { type: 'submit', class: 'span2 primary' }, 'Guardar'));
  return form;
}
function sheetMsg(form, text) {
  const m = form.querySelector('.msg');
  m.textContent = text; m.className = 'msg span2 flash err';
}

// --- Voz. Usa el reconocimiento de voz del navegador si existe (en el iPhone lo hace Apple/Siri, puede requerir conexión
// y fallar en la app instalada en la pantalla de inicio). Siempre queda el micrófono del teclado del iPhone, que funciona en cualquier campo.
let recognition = null;
function stopListening() { if (recognition) { try { recognition.abort(); } catch { /* ya parado */ } recognition = null; } }

function openVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const out = h('div', { class: 'voice-out' });
  const status = h('p', { class: 'muted small center' }, SR ? 'Pulsa el micrófono y di, por ejemplo: «25 euros de gasolina ayer».' : '');
  const text = h('textarea', { rows: 2, placeholder: 'Ej.: 12,50 en Mercadona · cobré 300 de la venta del sofá el lunes', 'aria-label': 'Frase' });
  const interpret = () => {
    const v = text.value.trim();
    if (!v) return;
    const p = parseExpenseText(v, todayISO());
    out.replaceChildren(
      h('p', { class: 'heard' }, '«', v, '»'),
      txReviewForm({ amount: p.amount, date: p.date, kind: p.kind, description: p.description, source: 'voz',
        unsure: { amount: p.amount == null, description: !p.description } }));
  };
  let mic = null;
  if (SR) {
    mic = h('button', { type: 'button', class: 'mic', 'aria-label': 'Dictar', onclick: () => {
      if (recognition) { stopListening(); mic.classList.remove('on'); return; }
      recognition = new SR();
      recognition.lang = 'es-ES';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;
      let finalText = '';
      recognition.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
        }
        text.value = (finalText + interim).trim();
      };
      recognition.onerror = (e) => {
        const why = { 'not-allowed': 'No hay permiso para el micrófono.', 'service-not-allowed': 'El dictado no está disponible aquí (activa Siri y Dictado en Ajustes del iPhone, o ábrela en Safari).',
          network: 'El dictado del navegador necesita conexión.', 'no-speech': 'No te he oído.' }[e.error] || `Error de dictado (${e.error}).`;
        status.textContent = `${why} Usa el micrófono del teclado: toca el cuadro de texto y pulsa 🎙️.`;
      };
      recognition.onend = () => { recognition = null; mic.classList.remove('on'); if (text.value.trim()) interpret(); };
      try { recognition.start(); mic.classList.add('on'); status.textContent = 'Escuchando…'; }
      catch (err) { recognition = null; status.textContent = `No se pudo iniciar el dictado: ${err.message}. Usa el micrófono del teclado.`; }
    } }, h('svg', { viewBox: '0 0 24 24', width: 34, height: 34, 'aria-hidden': 'true' }));
    mic.firstChild.innerHTML = '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  }
  openSheet('Añadir por voz',
    mic ? h('div', { class: 'center' }, mic) : null,
    status,
    field(SR ? 'O escribe / dicta con el teclado' : 'Toca el cuadro y pulsa el micrófono 🎙️ del teclado', text),
    h('button', { type: 'button', class: 'wide secondary', onclick: interpret }, 'Interpretar'),
    out);
  if (!SR) setTimeout(() => text.focus(), 50);
}

// --- Foto de tique con OCR local.
function openReceipt() {
  const out = h('div', {});
  const input = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', id: 'receipt-file', onchange: async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    const bar = h('div', {});
    const label = h('p', { class: 'muted small center' }, 'Preparando…');
    out.replaceChildren(h('div', { class: 'meter' }, bar), label);
    try {
      const ocr = await import('./ocr.js');
      const [dataUrl, res] = await Promise.all([
        ocr.thumbnail(file),
        ocr.recognize(file, (m) => {
          const names = { 'loading tesseract core': 'Cargando el lector', 'loading language traineddata': 'Cargando español', 'initializing api': 'Iniciando', 'recognizing text': 'Leyendo el tique' };
          label.textContent = `${names[m.status] || m.status}…`;
          if (typeof m.progress === 'number') bar.style.width = `${Math.round(m.progress * 100)}%`;
        }),
      ]);
      const r = parseReceiptText(res.text, todayISO());
      const low = res.confidence != null && res.confidence < 60;
      const note = [r.nif && `NIF ${r.nif}`, r.number && `Nº ${r.number}`].filter(Boolean).join(' · ');
      out.replaceChildren(
        h('div', { class: `flash ${low || !r.confident.total || !r.confident.date ? 'warn' : ''}` },
          low ? 'La foto se ha leído con poca seguridad. ' : '',
          r.total == null ? 'No he encontrado el total: escríbelo tú. ' : 'Comprueba los datos marcados antes de guardar.'),
        txReviewForm({ amount: r.total, date: r.date || todayISO(), description: r.vendor, kind: 'gasto', note, source: 'tique',
          unsure: { amount: !r.confident.total || low, date: !r.confident.date, description: !r.confident.vendor },
          receipt: { dataUrl, text: res.text } }));
    } catch (err) {
      out.replaceChildren(h('div', { class: 'flash err' }, `No se pudo leer la foto: ${err.message}. `,
        navigator.onLine ? '' : 'Sin conexión: el lector se descarga la primera vez (Ajustes → Sin conexión). ',
        h('button', { class: 'link', type: 'button', onclick: () => openManual({ source: 'tique' }) }, 'Añadir a mano')));
    }
  } });
  openSheet('Foto de tique o factura',
    h('label', { for: 'receipt-file', class: 'bigpick', role: 'button' }, h('span', { class: 'qi' }, '📷'), h('strong', {}, 'Hacer foto o elegir imagen'),
      h('small', { class: 'muted' }, 'Tique entero, plano y con buena luz')),
    input,
    out,
    h('p', { class: 'muted small' }, 'El texto se lee en tu iPhone, sin enviar la foto a nadie. La foto se guarda con el movimiento y va dentro de la copia cifrada, que puedes guardar en iCloud.'));
}

async function showReceipt(t) {
  const r = t.receiptId ? await db.get('receipts', t.receiptId) : null;
  if (!r) return flash('No se encuentra la foto de este movimiento.', 'err');
  openSheet(t.description, h('img', { class: 'receipt-img', src: r.dataUrl, alt: 'Foto del tique' }),
    t.note ? h('p', { class: 'small' }, t.note) : null,
    r.text ? h('details', {}, h('summary', {}, 'Texto leído'), h('pre', { class: 'ocrtext' }, r.text)) : null);
}

async function applyRules(all) {
  const rules = sortedRules();
  const changed = [];
  for (const t of state.transactions) {
    if (t.manualCategory) continue;
    if (!all && t.categoryId) continue;
    const c = resolveCategory(t, rules);
    if (c && c !== t.categoryId) { t.categoryId = c; changed.push(t); }
  }
  await db.putMany('transactions', changed);
  return changed.length;
}

// ---------------------------------------------------------------- Deudas

const fmtPct = (n) => String(n == null ? 100 : n).replace('.', ',');

const LOAN_KINDS = { hipoteca: 'Hipoteca', prestamo: 'Préstamo', tarjeta: 'Tarjeta / crédito', otro: 'Otra deuda' };

function loanFields(l = {}) {
  return [
    field('Nombre', h('input', { name: 'name', required: true, value: l.name || '', placeholder: 'Hipoteca casa' })),
    field('Entidad', h('input', { name: 'lender', value: l.lender || '', placeholder: 'ING, Cofidis, un familiar…' })),
    field('Tipo', h('select', { name: 'kind' }, Object.entries(LOAN_KINDS).map(([k, v]) => h('option', { value: k, selected: l.kind === k }, v)))),
    field('Capital inicial (€)', h('input', { name: 'principal', inputmode: 'decimal', required: true, value: l.principal != null ? (l.principal / 100).toFixed(2).replace('.', ',') : '' })),
    field('Interés nominal anual, TIN (%)', h('input', { name: 'annualRate', inputmode: 'decimal', required: true, value: l.annualRate != null ? String(l.annualRate).replace('.', ',') : '', placeholder: '3,25 (0 si no tiene)' })),
    field('Plazo (meses)', h('input', { name: 'termMonths', inputmode: 'numeric', required: true, value: l.termMonths || '', placeholder: '360 = 30 años' })),
    field('Fecha de la primera cuota', h('input', { type: 'date', name: 'firstPaymentDate', required: true, value: l.firstPaymentDate || '' })),
    field('Tu parte (%)', h('input', { name: 'sharePct', inputmode: 'decimal', value: fmtPct(l.sharePct == null ? 100 : l.sharePct), placeholder: '100 (50 si es a medias)' })),
  ];
}

function readLoanForm(d) {
  const principal = parseAmount(d.principal);
  const rate = parseAmount(d.annualRate); // en céntimos de punto: 3,25 -> 325
  const term = parseInt(d.termMonths, 10);
  const first = parseDate(d.firstPaymentDate);
  const share = parseAmount(d.sharePct || '100'); // 50 -> 5000
  if (!d.name.trim() || principal === null || principal <= 0 || rate === null || rate < 0 || !(term > 0) || !first) return null;
  if (share === null || share <= 0 || share > 10000) return null;
  return { name: d.name.trim(), lender: (d.lender || '').trim(), kind: d.kind, principal, annualRate: rate / 100, termMonths: term, firstPaymentDate: first, sharePct: share / 100 };
}

function viewDeudas() {
  const today = todayISO();
  if (state.openLoanId) {
    const l = state.loans.find((x) => x.id === state.openLoanId);
    if (l) return loanDetail(l, today);
    state.openLoanId = null;
  }
  const out = [];
  const list = filteredLoans();
  if (state.loans.length) out.push(card(debtFilterSelect()));
  const total = list.reduce((s, l) => s + mine(l, summary(l, today).pending), 0);
  const split = debtSplit(today, list);
  const proj = [];
  if (list.length) {
    for (let y = 0; y <= 40; y++) {
      const d = `${Number(today.slice(0, 4)) + y}${today.slice(4)}`;
      const v = list.reduce((a, l) => a + mine(l, pendingAt(l, d)), 0);
      proj.push({ label: d.slice(0, 4), value: v / 100 });
      if (v === 0) break;
    }
  }
  out.push(card(h('div', { class: 'row' }, h('h2', {}, 'Tu deuda pendiente'), money(-total, 'big')),
    list.length ? [
      state.debtFilter !== 'todas' ? null : h('div', { class: 'split' },
        h('div', {}, h('small', {}, h('span', { class: 'sw', style: 'background:var(--s1)' }), 'Hipoteca'), h('strong', {}, eur(split.mortgage))),
        h('div', {}, h('small', {}, h('span', { class: 'sw', style: 'background:var(--s2)' }), 'Préstamos y otras'), h('strong', {}, eur(split.loans)))),
      h('h2', {}, 'Cómo bajará si pagas solo las cuotas'),
      lineChart(proj, { fmt: (v) => eur(Math.round(v * 100)) }),
      h('p', { class: 'muted' }, `Sin amortizar de más, terminas de pagar en ${proj.length ? proj[proj.length - 1].label : '-'}. En la pestaña Plan puedes ver cómo adelantarlo.`),
    ] : null,
    h('p', { class: 'muted' }, 'Estimación a partir de las condiciones de cada préstamo. Compárala de vez en cuando con lo que te diga cada entidad.')));
  if (state.loans.length && !list.length) out.push(card(h('p', { class: 'muted' }, 'No tienes deudas de este tipo.')));
  // Familias de deuda: hipotecas por un lado, préstamos y demás deudas por otro.
  const DEBT_FAMILIES = [
    { id: 'hipoteca', name: 'Hipotecas', icon: '🏠', color: '--s1', test: isMortgage },
    { id: 'prestamos', name: 'Préstamos y otras deudas', icon: '💳', color: '--s2', test: (l) => !isMortgage(l) },
  ];
  for (const fam of DEBT_FAMILIES) {
    const loans = list.filter(fam.test);
    if (!loans.length) continue;
    const sums = loans.map((l) => ({ l, s: summary(l, today) }));
    const pending = sums.reduce((a, x) => a + mine(x.l, x.s.pending), 0);
    const principal = loans.reduce((a, l) => a + mine(l, l.principal), 0);
    const monthly = sums.reduce((a, x) => a + (x.s.next ? mine(x.l, x.s.next.payment) : 0), 0);
    const paidPct = principal ? (1 - pending / principal) * 100 : 0;
    const open = state.openDebtFamilies.has(fam.id);
    out.push(h('section', { class: `card fam debtfam${open ? ' open' : ''}` },
      h('button', { class: 'fam-head', type: 'button', 'aria-expanded': String(open), onclick: () => {
        if (open) state.openDebtFamilies.delete(fam.id); else state.openDebtFamilies.add(fam.id);
        render();
      } },
      h('span', { class: 'fam-icon', style: `--fc:var(${fam.color})` }, fam.icon),
      h('span', { class: 'fam-name' }, fam.name, h('small', {}, `${loans.length} ${loans.length === 1 ? 'deuda' : 'deudas'} · cuotas ${eur(monthly)}/mes`)),
      h('span', { class: 'fam-amt' }, money(-pending), h('small', {}, `${Math.round(Math.min(100, Math.max(0, paidPct)))} % pagado`)),
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
      h('div', { class: 'bar' }, h('div', { style: `width:${Math.min(100, Math.max(0, paidPct)).toFixed(1)}%;background:var(${fam.color})` })),
      open ? h('div', { class: 'fam-body' }, sums.map(({ l, s }) => {
        const pct = l.principal ? (1 - s.pending / l.principal) * 100 : 0;
        return h('div', { class: 'loanitem', role: 'button', tabindex: '0', onclick: () => { state.openLoanId = l.id; render(); window.scrollTo(0, 0); } },
          h('div', { class: 'row' }, h('strong', {}, l.name), money(-mine(l, s.pending))),
          h('div', { class: 'row muted' }, h('small', {}, `${LOAN_KINDS[l.kind] || ''}${l.lender ? ' · ' + l.lender : ''}${shareOf(l) < 1 ? ` · tu parte ${fmtPct(l.sharePct)} %` : ''}`),
            h('small', {}, s.next ? `Próxima ${eur(mine(l, s.next.payment))} el ${s.next.date.split('-').reverse().join('/')}` : 'Pagado')),
          h('div', { class: 'bar' }, h('div', { style: `width:${Math.min(100, Math.max(0, pct)).toFixed(1)}%;background:var(${fam.color})` })),
          h('small', { class: 'muted' }, `${s.paidCount} de ${s.totalCount} cuotas · termina ${s.endDate ? s.endDate.slice(0, 7) : '-'} · ver detalle ›`));
      })) : h('p', { class: 'muted small' }, 'Toca para ver el detalle de cada préstamo.')));
  }
  out.push(card(h('h2', {}, 'Añadir préstamo o deuda'),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const data = readLoanForm(formData(e.target));
      if (!data) return flash('Revisa los datos del préstamo: capital, interés, plazo, fecha y tu parte (entre 0 y 100 %).', 'err');
      const loan = { id: uid(), ...data, revisions: [], extraPayments: [] };
      await db.put('loans', loan);
      state.loans.push(loan);
      flash('Préstamo añadido.');
    } }, loanFields(), h('button', { type: 'submit' }, 'Añadir'))));
  return out;
}

function loanDetail(l, today) {
  const s = summary(l, today);
  const rows = schedule(l);
  const save = async () => { await db.put('loans', l); render(); };
  const out = [];
  out.push(h('button', { class: 'link', onclick: () => { state.openLoanId = null; render(); } }, '← Volver'));
  out.push(card(
    h('h2', {}, l.name),
    h('p', { class: 'muted' }, `${LOAN_KINDS[l.kind] || ''}${l.lender ? ' · ' + l.lender : ''}`),
    shareOf(l) < 1 ? h('p', {}, `Tu parte: ${fmtPct(l.sharePct)} %. Las cifras de abajo son tu parte; el cuadro muestra el préstamo completo.`) : null,
    h('div', { class: 'kpis' },
      h('div', {}, h('small', {}, 'Pendiente (estimado)'), money(-mine(l, s.pending), 'big'),
        shareOf(l) < 1 ? h('small', {}, `Total préstamo: ${eur(s.pending)}`) : null),
      h('div', {}, h('small', {}, 'Próxima cuota'), s.next ? money(-mine(l, s.next.payment)) : '—'),
      h('div', {}, h('small', {}, 'Intereses pagados / totales'), h('span', {}, `${eur(mine(l, s.interestPaid))} / ${eur(mine(l, s.interestTotal))}`))),
    l.bankBalance ? h('p', {}, `Según la entidad: ${eur(l.bankBalance.cents)} a ${l.bankBalance.date.split('-').reverse().join('/')}. `,
      h('span', { class: 'muted' }, `Diferencia con la estimación a esa fecha: ${eur(l.bankBalance.cents - summary(l, l.bankBalance.date).pending)}.`)) : null,
  ));

  out.push(card(h('h2', {}, 'Saldo real según la entidad'),
    h('p', { class: 'muted' }, 'Opcional. Sirve para comprobar si la estimación se desvía.'),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const cents = parseAmount(d.cents); const date = parseDate(d.date);
      if (cents === null || !date) return flash('Importe o fecha no válidos.', 'err');
      l.bankBalance = { cents: Math.abs(cents), date };
      await save();
    } },
    field('Capital pendiente (€)', h('input', { name: 'cents', inputmode: 'decimal', required: true })),
    field('A fecha', h('input', { type: 'date', name: 'date', value: today, required: true })),
    h('button', { type: 'submit' }, 'Guardar'))));

  out.push(card(h('h2', {}, 'Revisiones de tipo (variable)'),
    h('p', { class: 'muted' }, 'Indica desde qué número de cuota aplica el nuevo tipo; la cuota se recalcula.'),
    h('ul', { class: 'plain' }, (l.revisions || []).sort((a, b) => a.fromPayment - b.fromPayment).map((r) =>
      h('li', { class: 'row' }, `Desde cuota ${r.fromPayment} (${rows[r.fromPayment - 1]?.date || '?'}): ${String(r.annualRate).replace('.', ',')} %`,
        h('button', { class: 'icon', onclick: async () => { l.revisions = l.revisions.filter((x) => x !== r); await save(); } }, '×')))),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const n = parseInt(d.fromPayment, 10); const rate = parseAmount(d.rate);
      if (!(n >= 1 && n <= l.termMonths) || rate === null || rate < 0) return flash('Revisión no válida.', 'err');
      l.revisions = (l.revisions || []).filter((x) => x.fromPayment !== n).concat({ fromPayment: n, annualRate: rate / 100 });
      await save();
    } },
    field('Desde la cuota nº', h('input', { name: 'fromPayment', inputmode: 'numeric', required: true })),
    field('Nuevo TIN (%)', h('input', { name: 'rate', inputmode: 'decimal', required: true })),
    h('button', { type: 'submit' }, 'Añadir revisión'))));

  out.push(card(h('h2', {}, 'Amortizaciones anticipadas'),
    h('p', { class: 'muted' }, 'Se calculan reduciendo plazo y manteniendo la cuota.'),
    h('ul', { class: 'plain' }, (l.extraPayments || []).map((x) =>
      h('li', { class: 'row' }, `${x.date.split('-').reverse().join('/')}: ${eur(x.amount)}`,
        h('button', { class: 'icon', onclick: async () => { l.extraPayments = l.extraPayments.filter((y) => y !== x); await save(); } }, '×')))),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const cents = parseAmount(d.amount); const date = parseDate(d.date);
      if (!cents || cents <= 0 || !date) return flash('Amortización no válida.', 'err');
      l.extraPayments = (l.extraPayments || []).concat({ date, amount: cents });
      await save();
    } },
    field('Importe (€)', h('input', { name: 'amount', inputmode: 'decimal', required: true })),
    field('Fecha', h('input', { type: 'date', name: 'date', value: today, required: true })),
    h('button', { type: 'submit' }, 'Añadir'))));

  out.push(card(h('details', {}, h('summary', {}, `Cuadro de amortización (${rows.length} cuotas)`),
    h('div', { class: 'tablewrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Nº', 'Fecha', 'Cuota', 'Intereses', 'Capital', 'Pendiente'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((r) => h('tr', { class: r.date <= today ? 'paid' : '' },
        h('td', {}, r.n), h('td', {}, r.date.split('-').reverse().join('/')), h('td', {}, eur(r.payment)),
        h('td', {}, eur(r.interest)), h('td', {}, eur(r.principal)), h('td', {}, eur(r.balance))))))))));

  let confirmDel = false;
  out.push(card(h('details', {}, h('summary', {}, 'Editar o borrar'),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const data = readLoanForm(formData(e.target));
      if (!data) return flash('Revisa los datos del préstamo.', 'err');
      Object.assign(l, data);
      await save();
      flash('Préstamo actualizado.');
    } }, loanFields(l), h('button', { type: 'submit' }, 'Guardar cambios')),
    h('button', { class: 'danger', onclick: async (e) => {
      if (!confirmDel) { confirmDel = true; e.target.textContent = 'Pulsa otra vez para borrar definitivamente'; return; }
      await db.remove('loans', l.id);
      state.loans = state.loans.filter((x) => x.id !== l.id);
      state.openLoanId = null;
      flash('Préstamo borrado.');
    } }, 'Borrar préstamo'))));
  return out;
}

// ---------------------------------------------------------------- Patrimonio (bienes y planes de pensiones)

const fmtCents = (c) => (c / 100).toFixed(2).replace('.', ',');

function viewPatrimonio() {
  const today = todayISO();
  if (state.openAssetId) {
    const a = state.assets.find((x) => x.id === state.openAssetId);
    if (a) return a.type === 'pension' ? pensionDetail(a, today) : isInvestment(a) ? investmentDetail(a, today) : propertyDetail(a, today);
    state.openAssetId = null;
  }
  const nw = netWorth(today);
  const out = [];
  const assetsTotal = nw.cash + nw.props + nw.pensions + nw.invest;
  out.push(h('section', { class: 'hero' },
    h('small', {}, 'Patrimonio neto'),
    h('div', { class: 'hero-amount money' }, eur(nw.net)),
    h('small', {}, 'Lo que tienes menos lo que debes (tu parte de cada bien y deuda).')));
  out.push(card(
    h('h2', {}, 'Lo que tienes'),
    assetsTotal > 0 ? stackedBar([
      { label: 'Cuentas', value: nw.cash, color: '--s1' },
      { label: 'Inversiones', value: nw.invest, color: '--c4' },
      { label: 'Bienes', value: nw.props, color: '--s3' },
      { label: 'Pensiones', value: nw.pensions, color: '--c5' },
    ], { fmt: eur }) : null,
    h('ul', { class: 'plain' },
      h('li', { class: 'row' }, h('span', {}, h('span', { class: 'sw', style: 'background:var(--s1)' }), '💳 Saldo en cuentas'), money(nw.cash)),
      h('li', { class: 'row' }, h('span', {}, h('span', { class: 'sw', style: 'background:var(--c4)' }), '📈 Fondos y acciones'), money(nw.invest)),
      h('li', { class: 'row' }, h('span', {}, h('span', { class: 'sw', style: 'background:var(--s3)' }), '🏠 Propiedades y bienes'), money(nw.props)),
      h('li', { class: 'row' }, h('span', {}, h('span', { class: 'sw', style: 'background:var(--c5)' }), '🧓 Planes de pensiones'), money(nw.pensions)),
      h('li', { class: 'row' }, h('strong', {}, 'Total activos'), money(assetsTotal)),
      h('li', { class: 'row clickable', onclick: () => go('deudas') }, h('span', {}, '📉 Deudas (tu parte) ›'), money(-nw.debt)),
      h('li', { class: 'row total' }, h('strong', {}, 'Patrimonio neto'), money(nw.net, 'big')))));

  // --- Fondos de inversión y acciones
  out.push(investmentsCard(today, nw.invest));

  // --- Propiedades
  const props = state.assets.filter((a) => assetClass(a) === 'bien');
  out.push(card(
    h('div', { class: 'row' }, h('h2', {}, '🏠 Propiedades y bienes'), h('strong', { class: 'money' }, eur(nw.props))),
    props.length ? h('div', { class: 'assetlist' }, props.map((a) => {
      const v = assetValue(a, today);
      const loan = a.loanId ? state.loans.find((l) => l.id === a.loanId) : null;
      const owed = loan ? mine(loan, pendingAt(loan, today)) : 0;
      const last = [...(a.valuations || [])].sort((x, y) => y.date.localeCompare(x.date))[0];
      return h('div', { class: 'loanitem', role: 'button', tabindex: '0', onclick: () => { state.openAssetId = a.id; render(); window.scrollTo(0, 0); } },
        h('div', { class: 'row' }, h('strong', {}, `${ASSET_TYPES[a.type]?.icon || '💎'} ${a.name}`), money(v)),
        h('small', { class: 'muted' }, [
          ASSET_TYPES[a.type]?.label,
          (a.sharePct ?? 100) < 100 ? `tu parte ${fmtPct(a.sharePct)} %` : null,
          last ? `valorado el ${last.date.split('-').reverse().join('/')}` : null,
          loan ? `libre de deuda: ${eur(v - owed)}` : null,
        ].filter(Boolean).join(' · ')));
    })) : h('p', { class: 'muted' }, 'Añade tu vivienda, coche u otros bienes con su valor aproximado de mercado. Cuentan en tu patrimonio.'),
    h('details', {}, h('summary', {}, '➕ Añadir propiedad o bien'), assetForm())));

  // --- Planes de pensiones
  const plans = state.assets.filter((a) => a.type === 'pension');
  const year = today.slice(0, 4);
  out.push(card(
    h('div', { class: 'row' }, h('h2', {}, '🧓 Planes de pensiones'), h('strong', { class: 'money' }, eur(nw.pensions))),
    plans.length ? h('div', { class: 'assetlist' }, plans.map((p) => {
      const st = pensionStats(p, today);
      return h('div', { class: 'loanitem', role: 'button', tabindex: '0', onclick: () => { state.openAssetId = p.id; render(); window.scrollTo(0, 0); } },
        h('div', { class: 'row' }, h('strong', {}, p.name), money(st.value)),
        h('div', { class: 'row muted' }, h('small', {}, `Invertido ${eur(st.invested)}`),
          h('small', {}, st.valuation ? `Rentabilidad ${eur(st.gain)}` : 'Sin valoración de la gestora')),
        h('small', { class: 'muted' }, `En ${year}: ${eur(st.contributedYear)} aportados · ver detalle y añadir aportación ›`));
    })) : h('p', { class: 'muted' }, 'Crea tu plan y ve añadiendo las aportaciones. Si de vez en cuando apuntas el valor que te dice la gestora, verás la rentabilidad.'),
    h('details', {}, h('summary', {}, '➕ Añadir plan de pensiones'), pensionForm())));
  return out;
}

// ---------------------------------------------------------------- Fondos y acciones

const fmtUnits = (n) => (state.hidden ? '****' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: 6 }).format(n));
const fmtPrice = (pu) => (state.hidden ? '**** €' : new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(pu / 10000));
const fmtGainPct = (x) => (x == null ? '' : ` (${x >= 0 ? '+' : ''}${(x * 100).toFixed(1).replace('.', ',')} %)`);
const openAsset = (id) => { state.openAssetId = id; render(); window.scrollTo(0, 0); };

function investmentsCard(today, total) {
  const list = state.assets.filter(isInvestment);
  const stats = list.map((a) => ({ a, st: investmentStats(a, today) }));
  const cost = stats.reduce((s, x) => s + x.st.cost, 0);
  return card(
    h('div', { class: 'row' }, h('h2', {}, '📈 Fondos y acciones'), h('strong', { class: 'money' }, eur(total))),
    list.length ? h('p', { class: 'small' }, 'Rentabilidad latente: ', money(total - cost), h('span', { class: 'muted' }, fmtGainPct(cost > 0 ? (total - cost) / cost : null))) : null,
    list.length ? h('div', { class: 'assetlist' }, stats.map(({ a, st }) =>
      h('div', { class: 'loanitem', role: 'button', tabindex: '0', onclick: () => openAsset(a.id) },
        h('div', { class: 'row' }, h('strong', {}, `${ASSET_TYPES[a.type].icon} ${a.name}`), money(st.value)),
        h('div', { class: 'row muted' },
          h('small', {}, `${fmtUnits(st.units)} ${a.type === 'fondo' ? 'part.' : 'acc.'}${st.pu != null ? ` × ${fmtPrice(st.pu)}` : ''}`),
          h('small', { class: st.gain >= 0 ? 'pos' : 'neg' }, `${st.gain >= 0 ? '+' : ''}${eur(st.gain)}${fmtGainPct(st.gainPct)}`)),
        st.priceDate && st.priceDate < shiftDays(today, -31) ? h('small', { class: 'warntext' }, `Precio del ${dmy(st.priceDate)}: actualízalo`) : null)))
      : h('p', { class: 'muted' }, 'Apunta tus fondos de inversión, acciones o ETF con las compras y ventas. Actualiza el precio de vez en cuando (lo ves en la app de tu banco o bróker) y verás el valor y la rentabilidad.'),
    h('details', {}, h('summary', {}, '➕ Añadir fondo o acción'), investmentForm()));
}

const dmy = (iso) => iso.split('-').reverse().join('/');
function shiftDays(iso, n) { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

function investmentFields(a = {}) {
  return [
    field('Tipo', h('select', { name: 'type' },
      h('option', { value: 'fondo', selected: a.type !== 'accion' }, '📈 Fondo de inversión'),
      h('option', { value: 'accion', selected: a.type === 'accion' }, '📊 Acciones / ETF'))),
    field('Nombre', h('input', { name: 'name', required: true, value: a.name || '', placeholder: 'Fondo indexado MSCI World, Iberdrola…' })),
    field('ISIN o ticker (opcional)', h('input', { name: 'code', value: a.code || '', placeholder: 'IE00B03HCZ61 · IBE', autocapitalize: 'characters' })),
    field('Entidad (opcional)', h('input', { name: 'broker', value: a.broker || '', placeholder: 'MyInvestor, ING…' })),
  ];
}

function investmentForm() {
  return h('form', { class: 'grid2', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (!d.name.trim()) return flash('Ponle un nombre.', 'err');
    const units = parseUnits(d.units); const cents = parseAmount(d.cents); const date = parseDate(d.date);
    const a = { id: uid(), type: d.type === 'accion' ? 'accion' : 'fondo', name: d.name.trim(), code: (d.code || '').trim().toUpperCase(), broker: (d.broker || '').trim(), ops: [], prices: [] };
    if (d.units || d.cents) {
      if (!units || cents === null || cents <= 0 || !date) return flash('Revisa la primera compra: participaciones, importe y fecha.', 'err');
      a.ops.push({ id: uid(), date, kind: 'compra', units, cents });
    }
    await db.put('assets', a);
    state.assets.push(a);
    state.openAssetId = a.id;
    flash(a.ops.length ? 'Inversión añadida. Apunta el precio actual para ver la rentabilidad.' : 'Inversión creada. Añade tus compras.');
  } },
  investmentFields(),
  h('p', { class: 'muted small span2' }, 'Primera compra (o lo que tienes hoy, si no recuerdas el detalle):'),
  field('Participaciones / acciones', h('input', { name: 'units', inputmode: 'decimal', placeholder: '25,1234' })),
  field('Importe pagado (€)', h('input', { name: 'cents', inputmode: 'decimal', placeholder: '3.000' })),
  field('Fecha', h('input', { type: 'date', name: 'date', value: todayISO() })),
  h('button', { type: 'submit' }, 'Añadir'));
}

function investmentDetail(a, today) {
  const save = async () => { await db.put('assets', a); render(); };
  const st = investmentStats(a, today);
  const unitName = a.type === 'fondo' ? 'participaciones' : 'acciones';
  const ops = [...(a.ops || [])].sort((x, y) => y.date.localeCompare(x.date));
  const prices = [...(a.prices || [])].sort((x, y) => y.date.localeCompare(x.date));
  // Evolución del valor de la posición con cada precio apuntado.
  const points = [...new Set([...prices.map((p) => p.date), ...ops.map((o) => o.date)])].sort()
    .map((d) => ({ label: dmy(d).slice(0, 5), value: investmentStats(a, d).value / 100 }));
  return [
    h('button', { class: 'link', onclick: () => { state.openAssetId = null; render(); } }, '← Volver'),
    card(h('h2', {}, `${ASSET_TYPES[a.type].icon} ${a.name}`),
      (a.code || a.broker) ? h('p', { class: 'muted small' }, [a.code, a.broker].filter(Boolean).join(' · ')) : null,
      h('div', { class: 'bigvalue' }, h('small', { class: 'muted' }, 'Valor actual'), money(st.value, 'big')),
      h('div', { class: 'kpis' },
        h('div', {}, h('small', {}, 'Invertido'), money(st.cost)),
        h('div', {}, h('small', {}, 'Rentabilidad'), money(st.gain), h('small', {}, fmtGainPct(st.gainPct)))),
      h('div', { class: 'kpis' },
        h('div', {}, h('small', {}, unitName[0].toUpperCase() + unitName.slice(1)), h('strong', {}, fmtUnits(st.units))),
        h('div', {}, h('small', {}, st.priceDate ? `Precio (${dmy(st.priceDate)})` : 'Precio'), h('strong', {}, st.pu != null ? fmtPrice(st.pu) : '—')),
        st.realized ? h('div', {}, h('small', {}, 'Ganancia ya vendida'), money(st.realized)) : null),
      h('p', { class: 'muted small' }, st.priceFromOp
        ? 'Sin precio apuntado después de la última operación: se usa el precio de esa operación. Apunta el precio actual abajo.'
        : 'Coste a precio medio. Hacienda calcula la ganancia de las ventas por FIFO (primero en entrar, primero en salir), así que la cifra fiscal puede ser distinta.'),
      points.length > 1 ? lineChart(points, { fmt: (v) => eur(Math.round(v * 100)), color: '--c4' }) : null),
    card(h('h2', {}, 'Actualizar precio'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const d = formData(e.target);
        const date = parseDate(d.date);
        let pu = d.price ? parsePrice(d.price) : null;
        if (pu == null && d.total) {
          const cents = parseAmount(d.total);
          const units = investmentStats(a, date || today).units;
          if (cents != null && units > 0) pu = Math.round((cents * 100) / units);
        }
        if (pu == null || !date) return flash('Indica el precio por ' + (a.type === 'fondo' ? 'participación' : 'acción') + ' o el valor total, y la fecha.', 'err');
        a.prices = (a.prices || []).filter((p) => p.date !== date).concat({ date, pu });
        await save();
        flash('Precio actualizado.');
      } },
      field(a.type === 'fondo' ? 'Valor liquidativo (€)' : 'Cotización (€)', h('input', { name: 'price', inputmode: 'decimal', placeholder: '12,3456' })),
      field('…o valor total de tu posición (€)', h('input', { name: 'total', inputmode: 'decimal' })),
      field('A fecha', h('input', { type: 'date', name: 'date', value: today, required: true })),
      h('button', { type: 'submit' }, 'Guardar precio')),
      prices.length ? h('details', {}, h('summary', {}, `Precios apuntados (${prices.length})`),
        h('ul', { class: 'plain' }, prices.map((p) => h('li', { class: 'row' }, h('span', {}, dmy(p.date)), h('span', { class: 'money' }, fmtPrice(p.pu)),
          h('button', { class: 'icon', title: 'Borrar', onclick: async () => { a.prices = a.prices.filter((x) => x !== p); await save(); } }, '×'))))) : null),
    card(h('h2', {}, 'Añadir compra o venta'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const d = formData(e.target);
        const units = parseUnits(d.units); const cents = parseAmount(d.cents); const date = parseDate(d.date);
        if (!units || cents === null || cents <= 0 || !date) return flash(`Revisa ${unitName}, importe y fecha.`, 'err');
        if (d.kind === 'venta' && units > investmentStats(a, date).units + 1e-6) return flash(`No tenías tantas ${unitName} en esa fecha.`, 'err');
        a.ops = (a.ops || []).concat({ id: uid(), date, kind: d.kind === 'venta' ? 'venta' : 'compra', units, cents });
        await save();
        flash(d.kind === 'venta' ? 'Venta apuntada.' : 'Compra apuntada.');
      } },
      field('Operación', h('select', { name: 'kind' }, h('option', { value: 'compra' }, 'Compra / aportación'), h('option', { value: 'venta' }, 'Venta / reembolso'))),
      field(unitName[0].toUpperCase() + unitName.slice(1), h('input', { name: 'units', inputmode: 'decimal', required: true })),
      field('Importe total (€, con comisiones)', h('input', { name: 'cents', inputmode: 'decimal', required: true })),
      field('Fecha', h('input', { type: 'date', name: 'date', value: today, required: true })),
      h('button', { type: 'submit' }, 'Apuntar')),
      h('p', { class: 'muted small' }, 'Si la compra sale de tu cuenta importada, pon ese movimiento en la categoría "Traspasos entre cuentas" para que no cuente como gasto.')),
    card(h('h2', {}, `Operaciones (${ops.length})`),
      ops.length ? h('ul', { class: 'plain' }, ops.map((o) => h('li', { class: 'row' },
        h('span', {}, `${dmy(o.date)} · ${o.kind === 'venta' ? 'Venta' : 'Compra'} ${fmtUnits(o.units)}`),
        h('span', { class: `money ${o.kind === 'venta' ? 'pos' : ''}` }, eur(o.cents)),
        h('button', { class: 'icon', title: 'Borrar', onclick: async () => { a.ops = a.ops.filter((x) => x !== o); await save(); } }, '×'))))
        : h('p', { class: 'muted' }, 'Aún no hay operaciones.')),
    card(h('details', {}, h('summary', {}, 'Editar o borrar'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const d = formData(e.target);
        if (!d.name.trim()) return flash('Ponle un nombre.', 'err');
        Object.assign(a, { type: d.type === 'accion' ? 'accion' : 'fondo', name: d.name.trim(), code: (d.code || '').trim().toUpperCase(), broker: (d.broker || '').trim() });
        await save();
        flash('Guardado.');
      } }, investmentFields(a), h('button', { type: 'submit' }, 'Guardar cambios')),
      deleteAssetButton(a, 'Borrar inversión'))),
  ];
}

const PROPERTY_TYPES = Object.entries(ASSET_TYPES).filter(([k]) => k !== 'pension' && !isInvestment({ type: k }));

function assetFields(a = {}) {
  const last = [...(a.valuations || [])].sort((x, y) => y.date.localeCompare(x.date))[0];
  return [
    field('Tipo', h('select', { name: 'type' }, PROPERTY_TYPES.map(([k, v]) => h('option', { value: k, selected: a.type === k }, `${v.icon} ${v.label}`)))),
    field('Nombre', h('input', { name: 'name', required: true, value: a.name || '', placeholder: 'Piso, coche…' })),
    a.id ? null : field('Valor actual (€)', h('input', { name: 'value', inputmode: 'decimal', required: true, value: last ? fmtCents(last.cents) : '', placeholder: '250.000' })),
    a.id ? null : field('Valor a fecha de', h('input', { type: 'date', name: 'date', value: todayISO(), required: true })),
    field('Tu parte (%)', h('input', { name: 'sharePct', inputmode: 'decimal', value: fmtPct(a.sharePct ?? 100), placeholder: '100 (50 si es a medias)' })),
    state.loans.length ? field('Deuda asociada (opcional)', h('select', { name: 'loanId' }, h('option', { value: '' }, '— ninguna —'),
      state.loans.map((l) => h('option', { value: l.id, selected: a.loanId === l.id }, l.name)))) : null,
  ];
}

function readAssetForm(d, isNew) {
  const share = parseAmount(d.sharePct || '100');
  if (!d.name.trim() || share === null || share <= 0 || share > 10000 || !ASSET_TYPES[d.type]) return null;
  const out = { name: d.name.trim(), type: d.type, sharePct: share / 100, loanId: d.loanId || null };
  if (isNew) {
    const cents = parseAmount(d.value); const date = parseDate(d.date);
    if (cents === null || cents < 0 || !date) return null;
    out.valuations = [{ date, cents }];
  }
  return out;
}

function assetForm() {
  return h('form', { class: 'grid2', onsubmit: async (e) => {
    e.preventDefault();
    const data = readAssetForm(formData(e.target), true);
    if (!data) return flash('Revisa nombre, valor, fecha y tu parte (entre 0 y 100 %).', 'err');
    const a = { id: uid(), ...data };
    await db.put('assets', a);
    state.assets.push(a);
    flash('Bien añadido a tu patrimonio.');
  } }, assetFields(), h('button', { type: 'submit' }, 'Añadir'));
}

function valuationsCard(a, save, { title, help, label }) {
  const vals = [...(a.valuations || [])].sort((x, y) => y.date.localeCompare(x.date));
  return card(h('h2', {}, title),
    h('p', { class: 'muted' }, help),
    vals.length ? h('ul', { class: 'plain' }, vals.map((v) => h('li', { class: 'row' },
      h('span', {}, v.date.split('-').reverse().join('/')), h('span', { class: 'money' }, eur(v.cents)),
      h('button', { class: 'icon', title: 'Borrar', onclick: async () => { a.valuations = a.valuations.filter((x) => x !== v); await save(); } }, '×')))) : null,
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const cents = parseAmount(d.cents); const date = parseDate(d.date);
      if (cents === null || cents < 0 || !date) return flash('Importe o fecha no válidos.', 'err');
      a.valuations = (a.valuations || []).filter((x) => x.date !== date).concat({ date, cents });
      await save();
    } },
    field(label, h('input', { name: 'cents', inputmode: 'decimal', required: true })),
    field('A fecha', h('input', { type: 'date', name: 'date', value: todayISO(), required: true })),
    h('button', { type: 'submit' }, 'Guardar valor')));
}

function deleteAssetButton(a, text) {
  let confirmDel = false;
  return h('button', { class: 'danger', onclick: async (e) => {
    if (!confirmDel) { confirmDel = true; e.target.textContent = 'Pulsa otra vez para borrar definitivamente'; return; }
    await db.remove('assets', a.id);
    state.assets = state.assets.filter((x) => x.id !== a.id);
    state.openAssetId = null;
    flash(`${a.name} borrado.`);
  } }, text);
}

function propertyDetail(a, today) {
  const save = async () => { await db.put('assets', a); render(); };
  const v = assetValue(a, today);
  const loan = a.loanId ? state.loans.find((l) => l.id === a.loanId) : null;
  const owed = loan ? mine(loan, pendingAt(loan, today)) : 0;
  return [
    h('button', { class: 'link', onclick: () => { state.openAssetId = null; render(); } }, '← Volver'),
    card(h('h2', {}, `${ASSET_TYPES[a.type]?.icon || ''} ${a.name}`),
      h('div', { class: 'kpis' },
        h('div', {}, h('small', {}, (a.sharePct ?? 100) < 100 ? `Valor (tu parte, ${fmtPct(a.sharePct)} %)` : 'Valor'), money(v, 'big')),
        loan ? h('div', {}, h('small', {}, `Deuda: ${loan.name}`), money(-owed)) : null,
        loan ? h('div', {}, h('small', {}, 'Libre de deuda'), money(v - owed)) : null),
      h('p', { class: 'muted' }, a.type === 'vehiculo' ? 'Un vehículo pierde valor cada año: actualízalo de vez en cuando (por ejemplo, con lo que te darían en una tasación).' : 'Usa un valor de mercado prudente (tasación o precio de pisos parecidos) y actualízalo de vez en cuando.')),
    valuationsCard(a, save, { title: 'Historial de valor', help: 'El patrimonio usa el valor más reciente. Indica el valor total del bien; se aplica tu parte automáticamente.', label: 'Valor total (€)' }),
    card(h('details', {}, h('summary', {}, 'Editar o borrar'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const data = readAssetForm(formData(e.target), false);
        if (!data) return flash('Revisa nombre y tu parte (entre 0 y 100 %).', 'err');
        Object.assign(a, data);
        await save();
        flash('Bien actualizado.');
      } }, assetFields(a), h('button', { type: 'submit' }, 'Guardar cambios')),
      deleteAssetButton(a, 'Borrar bien'))),
  ];
}

function pensionForm(p = {}) {
  return h('form', { class: 'grid2', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (!d.name.trim()) return flash('Ponle un nombre al plan.', 'err');
    if (p.id) {
      p.name = d.name.trim(); p.lender = (d.lender || '').trim();
      await db.put('assets', p);
      return flash('Plan actualizado.');
    }
    const plan = { id: uid(), type: 'pension', name: d.name.trim(), lender: (d.lender || '').trim(), contributions: [], valuations: [] };
    if (d.value) {
      const cents = parseAmount(d.value); const date = parseDate(d.date);
      if (cents === null || cents < 0 || !date) return flash('Revisa el valor actual y su fecha.', 'err');
      plan.valuations.push({ date, cents });
      plan.initial = { date, cents };
    }
    await db.put('assets', plan);
    state.assets.push(plan);
    state.openAssetId = plan.id;
    flash('Plan creado. Ya puedes añadir aportaciones.');
  } },
  field('Nombre', h('input', { name: 'name', required: true, value: p.name || '', placeholder: 'Plan de pensiones ING' })),
  field('Gestora o banco', h('input', { name: 'lender', value: p.lender || '' })),
  p.id ? null : field('Valor actual (€, opcional)', h('input', { name: 'value', inputmode: 'decimal', placeholder: 'Lo que tienes ya acumulado' })),
  p.id ? null : field('A fecha de', h('input', { type: 'date', name: 'date', value: todayISO() })),
  h('button', { type: 'submit' }, p.id ? 'Guardar cambios' : 'Crear plan'));
}

// Límite general de aportación con derecho a reducción en el IRPF (aportaciones individuales).
const PENSION_LIMIT = 150000;

function pensionDetail(p, today) {
  const save = async () => { await db.put('assets', p); render(); };
  const st = pensionStats(p, today);
  const year = today.slice(0, 4);
  const contribs = [...(p.contributions || [])].sort((a, b) => b.date.localeCompare(a.date));
  const byYear = new Map();
  for (const c of contribs) byYear.set(c.date.slice(0, 4), (byYear.get(c.date.slice(0, 4)) || 0) + c.cents);
  return [
    h('button', { class: 'link', onclick: () => { state.openAssetId = null; render(); } }, '← Volver'),
    card(h('h2', {}, `🧓 ${p.name}`), p.lender ? h('p', { class: 'muted' }, p.lender) : null,
      h('div', { class: 'kpis' },
        h('div', {}, h('small', {}, 'Valor estimado'), money(st.value, 'big')),
        h('div', {}, h('small', {}, p.initial ? 'Capital invertido' : 'Total aportado'), money(st.invested)),
        h('div', {}, h('small', {}, 'Rentabilidad'), st.valuation ? money(st.gain) : h('span', { class: 'muted' }, '—'))),
      h('p', { class: 'muted small' }, st.valuation
        ? `Valor = último valor de la gestora (${st.valuation.date.split('-').reverse().join('/')}) + aportaciones posteriores.`
        : 'Sin valor de la gestora, el valor es la suma de tus aportaciones. Apunta el valor real abajo para ver la rentabilidad.',
        p.initial ? ` Capital invertido = ${eur(p.initial.cents)} que ya tenía el plan el ${p.initial.date.split('-').reverse().join('/')} + aportaciones posteriores.` : ''),
      h('h2', {}, `Aportado en ${year}`),
      h('div', { class: 'meter' }, h('div', { style: `width:${Math.min(100, (st.contributedYear / PENSION_LIMIT) * 100).toFixed(1)}%` })),
      h('p', { class: 'small' }, `${eur(st.contributedYear)} de ${eur(PENSION_LIMIT)} (límite general de aportación individual que reduce la base del IRPF). `,
        h('span', { class: 'muted' }, 'Los planes de empresa y algunos casos especiales tienen límites mayores: compruébalo con tu gestora.'))),
    card(h('h2', {}, 'Añadir aportación'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const d = formData(e.target);
        const cents = parseAmount(d.amount); const date = parseDate(d.date);
        if (!cents || cents <= 0 || !date) return flash('Revisa importe y fecha.', 'err');
        p.contributions = (p.contributions || []).concat({ id: uid(), date, cents });
        await save();
        flash(`Aportación de ${eur(cents)} añadida.`);
      } },
      field('Importe (€)', h('input', { name: 'amount', inputmode: 'decimal', required: true, placeholder: '100' })),
      field('Fecha', h('input', { type: 'date', name: 'date', value: today, required: true })),
      h('button', { type: 'submit' }, 'Añadir aportación')),
      h('p', { class: 'muted small' }, 'Si la aportación sale de una cuenta importada, ese movimiento va a la categoría "Plan de pensiones", que no cuenta como gasto.')),
    card(h('h2', {}, `Aportaciones (${contribs.length})`),
      byYear.size > 1 ? h('p', { class: 'muted small' }, [...byYear.entries()].map(([y, c]) => `${y}: ${eur(c)}`).join(' · ')) : null,
      contribs.length ? h('ul', { class: 'plain' }, contribs.map((c) => h('li', { class: 'row' },
        h('span', {}, c.date.split('-').reverse().join('/')), h('span', { class: 'money' }, eur(c.cents)),
        h('button', { class: 'icon', title: 'Borrar', onclick: async () => { p.contributions = p.contributions.filter((x) => x !== c); await save(); } }, '×'))))
        : h('p', { class: 'muted' }, 'Aún no hay aportaciones.')),
    valuationsCard(p, save, { title: 'Valor según la gestora', help: 'Opcional. Apunta de vez en cuando el valor que aparece en tu extracto del plan para ver la rentabilidad real.', label: 'Valor del plan (€)' }),
    card(h('details', {}, h('summary', {}, 'Editar o borrar'), pensionForm(p), deleteAssetButton(p, 'Borrar plan'))),
  ];
}

// ---------------------------------------------------------------- Plan

function statusLine(ok, text) {
  return h('p', { class: `status ${ok ? 'good' : 'bad'}` }, h('span', { 'aria-hidden': 'true' }, ok ? '✓ ' : '! '), text);
}

function viewPlan() {
  const today = todayISO();
  const out = [];
  if (state.loans.length) out.push(card(debtFilterSelect(), h('p', { class: 'muted' }, 'Cambia las cuotas y el plan de deuda de esta pestaña.')));
  const r = recentAverages();
  const cash = state.accounts.reduce((s, a) => s + accountBalance(a), 0);
  if (!r.months.length) {
    out.push(card(h('h2', {}, 'Plan'), h('p', {}, 'Importa al menos un mes de movimientos para calcular tu situación.')));
  } else {
    const inc = r.income, exp = r.needs + r.wants, save = inc - exp;
    const pct = (x) => (inc > 0 ? Math.round((x / inc) * 100) : 0);
    const cuotas = filteredLoans().reduce((a, l) => { const n = summary(l, today).next; return a + (n ? mine(l, n.payment) : 0); }, 0);
    const label = r.months.map(monthLabel).join(', ');

    out.push(card(
      h('h2', {}, 'Tu equilibrio mensual'),
      h('p', { class: 'muted' }, `Media de ${label}.`),
      h('div', { class: 'kpis' },
        h('div', {}, h('small', {}, 'Ingresos'), money(inc)),
        h('div', {}, h('small', {}, 'Gastos'), money(-exp)),
        h('div', {}, h('small', {}, 'Te sobra'), money(save))),
      inc > 0 ? stackedBar([
        { label: 'Necesarios', value: r.needs, color: '--s1' },
        { label: 'Prescindibles', value: r.wants, color: '--s2' },
        { label: 'Ahorro', value: Math.max(0, save), color: '--s3' },
      ], { fmt: eur }) : null,
      legend([{ label: `Necesarios ${pct(r.needs)} %`, color: '--s1' }, { label: `Prescindibles ${pct(r.wants)} %`, color: '--s2' }, { label: `Ahorro ${pct(Math.max(0, save))} %`, color: '--s3' }]),
      h('p', { class: 'muted' }, 'Referencia orientativa (regla 50/30/20): hasta 50 % necesarios, hasta 30 % prescindibles y al menos 20 % para ahorro o amortizar deuda. Marca cada categoría como necesaria o prescindible en Ajustes → Categorías.'),
      inc > 0 ? [
        statusLine(save >= 0, save >= 0 ? `Ingresas más de lo que gastas: te quedan ${eur(save)} al mes.` : `Gastas ${eur(-save)} al mes más de lo que ingresas. Es lo primero a corregir.`),
        statusLine(pct(r.needs) <= 50, `Necesarios: ${pct(r.needs)} % de tus ingresos${pct(r.needs) > 50 ? ' (más del 50 %: vivienda y préstamos pesan mucho)' : ''}.`),
        statusLine(pct(r.wants) <= 30, `Prescindibles: ${pct(r.wants)} %${pct(r.wants) > 30 ? ' (por encima del 30 %: aquí está el margen más fácil)' : ''}.`),
        statusLine(pct(save) >= 20, `Ahorro: ${pct(save)} %${pct(save) < 20 ? ' (objetivo: 20 %)' : ''}.`),
        cuotas ? statusLine(pct(cuotas) <= 35, `Cuotas (${DEBT_FILTERS[state.debtFilter].toLowerCase()}): ${eur(cuotas)} al mes, el ${pct(cuotas)} % de tus ingresos${pct(cuotas) > 35 ? '. Por encima del 35 %, que es el límite que suelen usar los bancos' : ''}.`) : null,
        statusLine(cash >= exp * 3, `Colchón: tu saldo cubre ${exp > 0 ? (cash / exp).toFixed(1).replace('.', ',') : '∞'} meses de gastos (lo prudente son 3 a 6).`),
      ] : null));

    const wants = r.cats.filter((c) => c.id && !isNeed(c.cat) && c.avg > 0).sort((a, b) => b.avg - a.avg).slice(0, 4);
    const uncategorized = r.cats.find((c) => !c.id);
    if (wants.length) {
      const cut = wants.reduce((a, c) => a + Math.round(c.avg * 0.2), 0);
      out.push(card(h('h2', {}, 'Dónde recortar'),
        h('p', { class: 'muted' }, 'Tus mayores gastos prescindibles. Recortando un 20 % en cada uno:'),
        h('ul', { class: 'plain' }, wants.map((c) => h('li', { class: 'row' }, h('span', {}, c.name),
          h('span', {}, `${eur(c.avg)}/mes → `, h('strong', {}, `ahorras ${eur(Math.round(c.avg * 0.2))}`))))),
        h('p', {}, `Total: ${eur(cut)} al mes, ${eur(cut * 12)} al año.`),
        uncategorized && uncategorized.avg > 0 ? h('p', { class: 'muted' }, `Tienes ${eur(uncategorized.avg)}/mes sin categoría: asígnales una en Movimientos para que el plan sea más preciso.`) : null));
    }
  }

  // --- Plan de deuda
  const debts = filteredLoans().map((l) => {
    const s = summary(l, today);
    if (!s.next || s.pending <= 0) return null;
    return { id: l.id, name: l.name, kind: l.kind, balance: mine(l, s.pending), rate: s.next.rate, payment: mine(l, s.next.payment) };
  }).filter(Boolean);
  if (debts.length) {
    const extra = Math.round(state.planExtra * 100);
    const base = simulatePayoff(debts, 0, 'none');
    const aval = simulatePayoff(debts, extra, 'avalanche');
    const snow = simulatePayoff(debts, extra, 'snowball');
    const yrs = (m) => {
      if (m === Infinity) return 'nunca';
      const y = Math.floor(m / 12), mo = m % 12;
      return [y ? `${y} ${y === 1 ? 'año' : 'años'}` : '', mo ? `${mo} ${mo === 1 ? 'mes' : 'meses'}` : ''].filter(Boolean).join(' y ') || '0 meses';
    };
    const end = (m) => (m === Infinity ? '' : ` (${monthLabel(shiftMonth(today.slice(0, 7), m))})`);
    const row = (name, sim) => h('tr', {}, h('td', { class: 'left' }, name), h('td', {}, yrs(sim.months)), h('td', {}, eur(sim.totalInterest)),
      h('td', {}, sim === base ? '—' : eur(base.totalInterest - sim.totalInterest)));
    const best = aval.totalInterest <= snow.totalInterest ? aval : snow;
    out.push(card(
      h('h2', {}, 'Plan para reducir la deuda'),
      h('p', { class: 'muted' }, `Incluye: ${DEBT_FILTERS[state.debtFilter].toLowerCase()}.`),
      h('label', { class: 'field' }, h('span', {}, 'Dinero extra que puedes dedicar cada mes (€)'),
        h('input', { inputmode: 'decimal', value: String(state.planExtra).replace('.', ','), onchange: (e) => { const v = parseAmount(e.target.value); state.planExtra = v && v > 0 ? v / 100 : 0; render(); } })),
      h('div', { class: 'tablewrap' }, h('table', { class: 'loanpay wrap' },
        h('thead', {}, h('tr', {}, ['Estrategia', 'Sin deudas en', 'Intereses', 'Ahorras'].map((x) => h('th', {}, x)))),
        h('tbody', {}, row('Solo cuotas', base), row('Avalancha', aval), row('Bola de nieve', snow)))),
      h('p', {}, h('strong', {}, 'Avalancha: '), 'el extra va al préstamo con el interés más alto. Es la que menos intereses paga. ',
        h('strong', {}, 'Bola de nieve: '), 'el extra va a la deuda más pequeña. Cancelas préstamos antes, lo que motiva, pero suele costar algo más. En ambas, cuando terminas un préstamo, su cuota pasa a la siguiente deuda.'),
      h('h2', {}, `Orden de pago (${best === aval ? 'avalancha' : 'bola de nieve'})`),
      h('ol', { class: 'steps' }, best.payoff.map((p) => {
        const d = debts.find((x) => x.id === p.id);
        return h('li', {}, h('strong', {}, p.name), ` · ${d.rate.toLocaleString('es-ES', { maximumFractionDigits: 2 })} % · ${eur(d.balance)} → liquidado en ${yrs(p.month ?? Infinity)}${end(p.month ?? Infinity)}`);
      })),
      lineChart(best.timeline.filter((_, i) => i % 12 === 0 || i === best.timeline.length - 1).map((v, i, arr) => ({ label: i === arr.length - 1 ? 'fin' : `${Number(today.slice(0, 4)) + i}`, value: v / 100 })), { fmt: (v) => eur(Math.round(v * 100)), color: '--s3' }),
      h('p', { class: 'muted' }, 'Antes de amortizar la hipoteca: revisa la comisión por amortización anticipada de tu escritura y si tienes bonificaciones ligadas. Si su interés es bajo, suele compensar más quitar primero los préstamos personales y tener un colchón de 3 a 6 meses de gastos. Simulación con el tipo actual de cada préstamo y las cuotas de hoy.')));
  } else {
    out.push(card(h('h2', {}, 'Plan para reducir la deuda'), h('p', { class: 'muted' }, state.loans.length ? 'No tienes deudas pendientes de este tipo.' : 'Añade tus préstamos en la pestaña Deudas para ver el plan.')));
  }
  return out;
}

// ---------------------------------------------------------------- Ajustes

function viewAjustes() {
  return [appearanceCard(), accountsCard(), importCard(), backupCard(), securityCard(), shareCard(), offlineCard(), familiesCard(), categoriesCard(), rulesCard(), aboutCard()];
}

function accountsCard() {
  return card(h('h2', {}, 'Cuentas'),
    h('ul', { class: 'plain' }, state.accounts.map((a) => {
      let confirmDel = false;
      return h('li', {}, h('div', { class: 'row' }, h('span', {}, a.name), money(accountBalance(a)),
        h('button', { class: 'icon', title: 'Borrar cuenta y sus movimientos', onclick: async (e) => {
          if (!confirmDel) { confirmDel = true; e.target.textContent = '¿Borrar todo?'; return; }
          const mine = state.transactions.filter((t) => t.accountId === a.id);
          for (const t of mine) await db.remove('transactions', t.id);
          await db.remove('accounts', a.id);
          state.transactions = state.transactions.filter((t) => t.accountId !== a.id);
          state.accounts = state.accounts.filter((x) => x.id !== a.id);
          flash('Cuenta borrada.');
        } }, '×')), reconcileForm(a));
    })),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const cents = parseAmount(d.balance || '0'); const date = parseDate(d.date);
      if (!d.name.trim() || cents === null || !date) return flash('Revisa nombre, saldo y fecha.', 'err');
      const a = { id: uid(), name: d.name.trim(), balanceRef: { cents, date } };
      await db.put('accounts', a);
      state.accounts.push(a);
      flash('Cuenta creada.');
    } },
    field('Nombre', h('input', { name: 'name', required: true, placeholder: 'ING Cuenta Nómina' })),
    field('Saldo (€)', h('input', { name: 'balance', inputmode: 'decimal', placeholder: '0' })),
    field('Saldo a fecha de', h('input', { type: 'date', name: 'date', value: todayISO(), required: true })),
    h('button', { type: 'submit' }, 'Crear cuenta')),
    h('p', { class: 'muted' }, 'Si el extracto trae columna de saldo, el saldo se actualiza solo al importar.'));
}

// Cuadre con el banco: compara el saldo que calcula la app con el que dice el banco.
function reconcileForm(a) {
  const out = h('div', { class: 'rulebox' });
  const calc = accountBalance(a);
  const ref = a.balanceRef;
  return h('details', {}, h('summary', { class: 'muted small' }, 'Cuadrar con el banco'),
    h('p', { class: 'muted small' }, ref ? `Saldo de referencia: ${eur(ref.cents)} a ${ref.date.split('-').reverse().join('/')}, más los movimientos posteriores.` : ''),
    h('form', { class: 'inline', onsubmit: async (e) => {
      e.preventDefault();
      const bank = parseAmount(e.target.bank.value);
      if (bank === null) return;
      const diff = bank - calc;
      out.replaceChildren(
        diff === 0 ? h('p', {}, '✓ Cuadra al céntimo.') :
          h('p', {}, `Diferencia: ${eur(diff)}. `, diff > 0 ? 'El banco tiene más: puede faltar algún ingreso o sobrar algún gasto.' : 'El banco tiene menos: puede faltar algún gasto por importar.'),
        diff === 0 ? null : h('button', { class: 'secondary', type: 'button', onclick: async () => {
          a.balanceRef = { cents: bank, date: todayISO() };
          await db.put('accounts', a);
          flash('Saldo fijado al del banco a fecha de hoy.');
        } }, 'Fijar el saldo del banco'));
    } },
    h('input', { name: 'bank', inputmode: 'decimal', placeholder: 'Saldo que te dice el banco hoy', required: true }),
    h('button', { type: 'submit' }, 'Comprobar')),
    out);
}

// Prepara el borrador de importación: analiza el archivo y, si ya se importó antes un extracto
// con la misma estructura y el usuario corrigió columnas, reutiliza esos ajustes.
function makeDraft(fileName, rows, format) {
  const a = analyzeTable(rows);
  const signature = tableSignature(rows, a.headerRow, a.width);
  const profile = (state.meta.importProfiles || {})[signature];
  const saved = profile && Object.keys(profile.mapping || {}).length ? profile : null;
  const draft = { fileName, rows, format, headerRow: saved?.headerRow ?? a.headerRow, width: a.width, signature,
    mapping: saved ? { ...a.mapping, ...saved.mapping } : a.mapping,
    confidence: saved ? 'recordado' : a.confidence, notes: saved ? ['Ajustes recordados de la última vez que importaste este formato.'] : a.notes,
    accountId: (profile?.accountId && accById(profile.accountId)) ? profile.accountId : (state.meta.lastImportAccount && accById(state.meta.lastImportAccount) ? state.meta.lastImportAccount : state.accounts[0].id),
    edited: false };
  return draft;
}

const CONF_LABEL = { alta: '✓ Detección automática fiable', media: '⚠︎ Detección automática: revisa las columnas', baja: '✗ No he podido detectar todo: elige las columnas', recordado: '✓ Formato conocido' };

function importCard() {
  const draft = state.importDraft;
  if (!state.accounts.length) return card(h('h2', {}, 'Importar extracto'), h('p', { class: 'muted' }, 'Crea antes una cuenta.'));
  if (!draft) {
    return card(h('h2', {}, 'Importar extracto'),
      h('p', { class: 'muted' }, 'Descarga los movimientos desde la web o app de tu banco y elígelos aquí. Sirve el formato de cualquier banco: Excel (.xls/.xlsx), CSV, Norma 43 (cuaderno 43), OFX, QIF o camt.053. Las columnas se detectan solas por su contenido y se comprueban con el saldo. El archivo se lee en el móvil; no se envía a ningún sitio. Puedes importar periodos que se solapen: los repetidos se detectan.'),
      h('input', { type: 'file', onchange: async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const { rows, format } = await readFile(file);
          if (!rows.length) throw new Error('el archivo está vacío.');
          state.importDraft = makeDraft(file.name, rows, format);
          render();
        } catch (err) { flash(`No he podido leer el archivo: ${err.message}`, 'err'); }
      } }));
  }
  const header = draft.rows[draft.headerRow] || [];
  const labels = Array.from({ length: draft.width }, (_, i) => (header[i] !== undefined && header[i] !== '' ? String(header[i]) : `Columna ${i + 1}`));
  const setMap = (key, v) => { draft.mapping[key] = v; draft.edited = true; render(); };
  const colSelect = (key, optional) => h('select', { onchange: (e) => setMap(key, Number(e.target.value)) },
    optional ? h('option', { value: -1, selected: draft.mapping[key] < 0 }, '— ninguna —') : h('option', { value: -1, selected: draft.mapping[key] < 0, disabled: true }, 'Elige…'),
    labels.map((c, i) => h('option', { value: i, selected: draft.mapping[key] === i }, c)));
  const m = draft.mapping;
  const split = m.amount < 0 && (m.debit >= 0 || m.credit >= 0);
  const parsed = buildImport(draft);
  const colName = (i) => (i >= 0 ? `"${labels[i]}"` : '—');
  const detected = [
    `Formato: ${FORMAT_NAMES[draft.format] || draft.format}`,
    `fecha ${colName(m.date)}${m.dateOrder === 'mdy' ? ' (mes/día)' : ''}`,
    `concepto ${colName(m.description)}`,
    split ? `cargos ${colName(m.debit)} y abonos ${colName(m.credit)}` : `importe ${colName(m.amount)}${m.invert ? ' (signo invertido)' : ''}`,
    m.balance >= 0 ? `saldo ${colName(m.balance)}` : null,
  ].filter(Boolean).join(' · ');
  const good = draft.confidence === 'alta' || draft.confidence === 'recordado';
  return card(h('h2', {}, `Importar ${draft.fileName}`),
    field('Cuenta destino', h('select', { onchange: (e) => { draft.accountId = e.target.value; render(); } },
      state.accounts.map((a) => h('option', { value: a.id, selected: a.id === draft.accountId }, a.name)))),
    h('div', { class: `flash ${good ? 'ok' : 'warn'}` }, h('strong', {}, CONF_LABEL[draft.confidence] || ''), h('br'), h('small', {}, detected),
      draft.notes.length ? h('ul', { class: 'plain small' }, draft.notes.map((n) => h('li', {}, n))) : null),
    h('details', { open: !good || draft.edited }, h('summary', {}, 'Ajustar columnas a mano'),
      h('div', { class: 'grid2' },
        field('Fila de cabecera (0 = sin cabecera)', h('input', { type: 'number', min: 0, max: draft.rows.length, value: draft.headerRow + 1, onchange: (e) => {
          draft.headerRow = Math.max(-1, Math.min(draft.rows.length - 1, Number(e.target.value) - 1));
          draft.edited = true; render();
        } })),
        field('Fecha', colSelect('date')),
        field('Formato de fecha', h('select', { onchange: (e) => setMap('dateOrder', e.target.value) },
          h('option', { value: 'dmy', selected: m.dateOrder !== 'mdy' }, 'día/mes/año'),
          h('option', { value: 'mdy', selected: m.dateOrder === 'mdy' }, 'mes/día/año'))),
        field('Concepto', colSelect('description')),
        field('Importe', h('select', { onchange: (e) => {
          const v = e.target.value;
          if (v === 'split') { m.amount = -1; if (m.debit < 0 && m.credit < 0) { m.debit = 0; m.credit = 0; } }
          else { m.amount = Number(v); m.debit = -1; m.credit = -1; }
          draft.edited = true; render();
        } },
          h('option', { value: -1, selected: m.amount < 0 && !split, disabled: true }, 'Elige…'),
          labels.map((c, i) => h('option', { value: i, selected: m.amount === i }, c)),
          h('option', { value: 'split', selected: split }, 'Cargos y abonos en columnas separadas'))),
        split ? field('Cargos (gastos)', colSelect('debit', true)) : null,
        split ? field('Abonos (ingresos)', colSelect('credit', true)) : null,
        !split ? field('Signo D/C (opcional)', colSelect('sign', true)) : null,
        field('Saldo (opcional)', colSelect('balance', true)),
        field('Categoría del banco (opcional)', colSelect('category', true)),
        field('Subcategoría del banco (opcional)', colSelect('subcategory', true)),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!m.invert, onchange: (e) => setMap('invert', e.target.checked) }), 'Los gastos vienen en positivo (invertir signo)')),
      h('p', { class: 'muted small' }, 'Lo que cambies aquí se recuerda para la próxima vez que importes un archivo con este mismo formato.')),
    h('p', {}, `${parsed.items.length} movimientos válidos`, parsed.skipped ? `, ${parsed.skipped} filas ignoradas` : '', '.'),
    h('ul', { class: 'plain small' },
      h('li', { class: 'row' }, h('span', {}, 'Nuevos'), h('strong', {}, parsed.items.filter((t) => t.status === 'new').length)),
      h('li', { class: 'row' }, h('span', {}, 'Ya importados (idénticos)'), h('strong', {}, parsed.items.filter((t) => t.status === 'dup').length)),
      h('li', { class: 'row' }, h('span', {}, 'Posibles duplicados (revisa abajo)'), h('strong', {}, parsed.items.filter((t) => t.status === 'maybe').length))),
    parsed.chain ? h('p', { class: parsed.chain.breaks ? 'flash warn' : 'muted' }, parsed.chain.breaks
      ? `El saldo del extracto no cuadra en ${parsed.chain.breaks} punto(s), el primero hacia el ${parsed.chain.firstAt.split('-').reverse().join('/')}: puede faltar algún movimiento en el archivo.`
      : '✓ El saldo del extracto cuadra con todos sus movimientos.') : null,
    parsed.items.some((t) => t.status === 'maybe') ? h('div', {},
      h('p', { class: 'muted' }, 'Mismo importe y concepto parecido a uno ya guardado (con hasta 3 días de diferencia). No se importan salvo que los marques:'),
      h('ul', { class: 'plain small' }, parsed.items.filter((t) => t.status === 'maybe').map((t) =>
        h('li', {}, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!draft.forced?.[t.hash], onchange: (e) => { (draft.forced ||= {})[t.hash] = e.target.checked; } }),
          h('span', {}, `${t.date} · ${t.description} · ${eur(t.amount)}`)),
        h('small', { class: 'muted' }, `Parecido a: ${t.match.date} · ${t.match.description}`))))) : null,
    h('p', { class: 'muted' }, 'Primeros movimientos del archivo:'),
    h('ul', { class: 'plain small' }, parsed.items.slice(0, 5).map((t) =>
      h('li', { class: 'row' }, h('span', {}, `${t.date} · ${t.description}`), money(t.amount)))),
    h('div', { class: 'row' },
      h('button', { class: 'secondary', onclick: () => { state.importDraft = null; render(); } }, 'Cancelar'),
      h('button', { disabled: !parsed.items.length, onclick: () => doImport(draft, parsed) }, 'Importar')));
}

function buildImport(draft) {
  const m = draft.mapping;
  const { date, description, balance, category, subcategory } = m;
  const items = [];
  let skipped = 0;
  const occ = new Map();
  if (date < 0) return { items, skipped: draft.rows.length, chain: null };
  for (const row of draft.rows.slice(draft.headerRow + 1)) {
    const d = parseDate(row[date], m.dateOrder);
    const a = rowAmount(row, m);
    const desc = description >= 0 ? String(row[description] ?? '').trim() : '';
    if (!d || a === null) { skipped++; continue; }
    const base = `${draft.accountId}|${d}|${a}|${words(desc)}`;
    const n = (occ.get(base) || 0) + 1;
    occ.set(base, n);
    const bal = balance >= 0 ? parseAmount(row[balance]) : null;
    items.push({ date: d, description: desc || '(sin concepto)', amount: a, hash: `${base}|${n}`, balance: bal,
      bankTop: category >= 0 ? String(row[category] ?? '').trim() : '',
      bankSub: subcategory >= 0 ? String(row[subcategory] ?? '').trim() : '' });
  }
  classifyDuplicates(items, draft.accountId);
  return { items, skipped, chain: checkBalanceChain(items) };
}

const DAY = 86400000;
const tokens = (txt) => new Set(words(txt).split(' ').filter((w) => w.length > 2 && !/^\d+$/.test(w)));
function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.min(A.size, B.size);
}

// 'dup': idéntico a uno guardado. 'maybe': mismo importe, ±3 días y concepto parecido
// (p. ej. el mismo movimiento exportado en CSV y en Excel, con fecha de operación o de valor).
function classifyDuplicates(items, accountId) {
  const existing = state.transactions.filter((t) => t.accountId === accountId);
  const hashes = new Set(existing.map((t) => t.hash));
  const claimed = new Set();
  for (const it of items) {
    if (hashes.has(it.hash)) { it.status = 'dup'; continue; }
    const t0 = Date.parse(it.date);
    const match = existing.find((t) => !claimed.has(t.id) && t.amount === it.amount
      && Math.abs(Date.parse(t.date) - t0) <= 3 * DAY
      && !items.some((o) => o.hash === t.hash) // ese guardado ya coincide exacto con otra fila del archivo
      && (similarity(t.description, it.description) >= 0.5 || words(t.description) === words(it.description)));
    if (match) { it.status = 'maybe'; it.match = match; claimed.add(match.id); } else it.status = 'new';
  }
}

// Comprueba que saldo y movimientos del extracto encajan fila a fila.
function checkBalanceChain(items) {
  const rows = items.filter((t) => t.balance !== null);
  if (rows.length < 2 || rows.length !== items.length) return null;
  const desc = isDescending(items);
  let breaks = 0, firstAt = null;
  for (let i = 1; i < rows.length; i++) {
    const [newer, older] = desc ? [rows[i - 1], rows[i]] : [rows[i], rows[i - 1]];
    if (older.balance + newer.amount !== newer.balance) { breaks++; firstAt ||= newer.date; }
  }
  return { breaks, firstAt };
}

async function doImport(draft, parsed) {
  const rules = sortedRules();
  const now = Date.now();
  const desc = isDescending(parsed.items);
  const list = [];
  for (const [i, t] of parsed.items.entries()) {
    if (t.status === 'maybe' && !draft.forced?.[t.hash]) continue;
    const tx = {
      id: uid(), accountId: draft.accountId, date: t.date, description: t.description, amount: t.amount,
      hash: t.hash, manualCategory: false,
      bankCategoryId: await bankCategory(t.bankTop, t.bankSub, t.amount),
      // Orden dentro del día: conserva el orden del archivo
      seq: now + (desc ? parsed.items.length - i : i),
    };
    tx.categoryId = resolveCategory(tx, rules);
    list.push(tx);
  }
  const added = await db.addTransactionsDedup(list);

  // Saldo: tomar el de la última operación del día más reciente del archivo.
  const withBal = parsed.items.filter((t) => t.balance !== null);
  if (withBal.length) {
    const maxDate = withBal.reduce((m, t) => (t.date > m ? t.date : m), '');
    const sameDay = withBal.filter((t) => t.date === maxDate);
    const last = desc ? sameDay[0] : sameDay[sameDay.length - 1];
    const acc = accById(draft.accountId);
    if (acc && (!acc.balanceRef || maxDate >= acc.balanceRef.date)) {
      acc.balanceRef = { cents: last.balance, date: maxDate };
      await db.put('accounts', acc);
    }
  }
  state.transactions = await db.getAll('transactions');
  goToLatestMonth();
  state.importDraft = null;
  const profiles = { ...(state.meta.importProfiles || {}) };
  if (draft.edited || Object.keys(profiles[draft.signature]?.mapping || {}).length) profiles[draft.signature] = { mapping: draft.mapping, headerRow: draft.headerRow, accountId: draft.accountId };
  else profiles[draft.signature] = { accountId: draft.accountId, mapping: {} };
  await setMeta('importProfiles', profiles);
  await setMeta('lastImportAccount', draft.accountId);
  const skippedMaybe = parsed.items.filter((t) => t.status === 'maybe' && !draft.forced?.[t.hash]).length;
  flash(`Importados ${added} movimientos nuevos; ${list.length - added} ya estaban${skippedMaybe ? `; ${skippedMaybe} posibles duplicados descartados` : ''}.`);
}

function isDescending(items) {
  return items.length > 1 && items[0].date > items[items.length - 1].date;
}

// ---------------------------------------------------------------- Copia en iCloud

// La contraseña recordada va en 'meta' (cifrada si el bloqueo está activado) y nunca dentro de la copia.
const getBackupPass = () => state.meta.backupPass || '';

async function makeBackupFile(password) {
  const data = await db.exportAll();
  data.meta = data.meta.filter((m) => m.id !== 'backupPass');
  const text = await encryptJSON(data, password);
  const name = `finanzas-${todayISO()}.backup`;
  return new File([text], name, { type: 'application/octet-stream' });
}

// Abre la hoja de compartir del iPhone con la copia ("Guardar en Archivos" → iCloud Drive).
// Si iOS rechaza el aviso porque el cifrado tardó y se perdió el toque, devuelve 'retry' para pedir otro toque.
async function deliverBackup(file) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); }
    catch (err) {
      if (err.name === 'AbortError') return 'cancel';
      if (err.name === 'NotAllowedError') return 'retry';
      throw err;
    }
  } else {
    const a = h('a', { href: URL.createObjectURL(file), download: file.name });
    document.body.append(a); a.click(); a.remove();
  }
  await setMeta('lastBackup', new Date().toISOString());
  return 'ok';
}

// Botón que crea la copia con la contraseña recordada y la manda a iCloud. Se usa en Ajustes y en el aviso del Resumen.
function quickBackupButton(label = '☁️ Copiar ahora a iCloud') {
  const btn = h('button', { type: 'button' }, label);
  let ready = null;
  btn.addEventListener('click', async () => {
    try {
      btn.disabled = true;
      if (!ready) { btn.textContent = 'Cifrando…'; ready = await makeBackupFile(getBackupPass()); }
      const r = await deliverBackup(ready);
      btn.disabled = false;
      if (r === 'retry') { btn.textContent = 'Copia lista: toca para guardarla en iCloud'; return; }
      btn.textContent = label; ready = null;
      if (r === 'ok') flash('Copia creada. Elige "Guardar en Archivos" → iCloud Drive para tenerla en la nube.');
    } catch (err) { btn.disabled = false; btn.textContent = label; ready = null; flash(err.message, 'err'); }
  });
  return btn;
}

function backupCard() {
  const last = state.meta.lastBackup ? new Date(state.meta.lastBackup).toLocaleString('es-ES') : 'nunca';
  const remembered = !!getBackupPass();
  let confirmRestore = false;
  return card(h('h2', {}, 'Copia en iCloud'),
    h('p', { class: 'muted' }, `Última copia: ${last}. La copia va cifrada con tu contraseña y se guarda en iCloud Drive desde la hoja de compartir del iPhone ("Guardar en Archivos" → iCloud Drive). Así la recuperas si cambias de móvil o borras Safari. Ni Apple ni nadie puede leerla sin la contraseña, tampoco tú si la olvidas: apúntala en un sitio seguro.`),
    remembered ? h('div', {}, quickBackupButton(),
      h('p', { class: 'muted small' }, 'Usa la contraseña recordada en este iPhone. ',
        h('button', { type: 'button', class: 'link', onclick: async () => { await db.remove('meta', 'backupPass'); delete state.meta.backupPass; flash('Contraseña olvidada en este iPhone.'); } }, 'Olvidar contraseña'))) : null,
    h('details', { open: !remembered }, h('summary', {}, remembered ? 'Copia con otra contraseña' : 'Crear copia'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const d = formData(e.target);
        if (d.p1.length < 10) return flash('Usa una contraseña de al menos 10 caracteres.', 'err');
        if (d.p1 !== d.p2) return flash('Las contraseñas no coinciden.', 'err');
        const btn = e.target.querySelector('button[type=submit]');
        let file = e.target._ready;
        if (!file) { btn.textContent = 'Cifrando…'; file = await makeBackupFile(d.p1); }
        if (e.target.remember.checked) await setMeta('backupPass', d.p1);
        const r = await deliverBackup(file);
        if (r === 'retry') { e.target._ready = file; btn.textContent = 'Copia lista: toca para guardarla en iCloud'; return; }
        e.target._ready = null; btn.textContent = 'Crear copia';
        if (r === 'ok') flash('Copia creada.');
      } },
      field('Contraseña', h('input', { type: 'password', name: 'p1', autocomplete: 'new-password', required: true })),
      field('Repite la contraseña', h('input', { type: 'password', name: 'p2', autocomplete: 'new-password', required: true })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'remember' }), 'Recordarla en este iPhone para hacer copias con un toque'),
      h('button', { type: 'submit' }, 'Crear copia')),
      h('p', { class: 'muted small' }, 'Si la recuerdas, se guarda en este iPhone junto a tus datos (cifrada si tienes activado el bloqueo con Face ID) y nunca dentro de la copia.')),
    h('details', {}, h('summary', {}, 'Restaurar una copia'),
      h('form', { class: 'grid2', onsubmit: async (e) => {
        e.preventDefault();
        const form = e.target;
        const file = form.file.files[0];
        if (!file) return flash('Elige el archivo de copia (en Archivos → iCloud Drive).', 'err');
        if (!confirmRestore) { confirmRestore = true; form.querySelector('button').textContent = 'Pulsa otra vez: se sustituirán TODOS los datos actuales'; return; }
        try {
          const data = await decryptJSON(await file.text(), form.password.value);
          await db.replaceAll(data);
          await load();
          flash('Copia restaurada.');
        } catch (err) { flash(err.message, 'err'); }
      } },
      field('Archivo', h('input', { type: 'file', name: 'file' })),
      field('Contraseña', h('input', { type: 'password', name: 'password', required: true })),
      h('button', { type: 'submit', class: 'danger' }, 'Restaurar'))));
}

// ---------------------------------------------------------------- Seguridad (Face ID + cifrado)

function toggle(on, label, onchange) {
  return h('label', { class: 'switch-row' }, h('span', {}, label),
    h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: on, 'aria-checked': String(on), onchange }));
}

function securityCard() {
  const info = lockInfo();
  const on = !!info;
  return card(h('h2', {}, 'Face ID y cifrado'),
    toggle(on, 'Bloquear con Face ID y cifrar mis datos', (e) => { e.target.checked = on; if (on) openDisableLock(); else openEnableLock(); }),
    on ? h('p', { class: 'small' }, info.bio ? '✓ Se abre con Face ID o con tu código de 6 cifras. Tus datos están cifrados en el iPhone.' : '✓ Se abre con tu código de 6 cifras (este iPhone no ofrece Face ID a la app). Tus datos están cifrados.')
      : h('p', { class: 'muted small' }, 'Como en la app de tu banco: al abrir la app se pide Face ID y, si no te reconoce, tu código. Mientras está activado, todo lo que guardas se cifra con AES-256 y solo se puede leer tras desbloquear.'),
    on ? field('Volver a pedirlo al salir de la app', h('select', { onchange: async (e) => { await setDelay(Number(e.target.value)); flash('Guardado.'); } },
      [[0, 'Siempre, al momento'], [1, 'Tras 1 minuto fuera'], [5, 'Tras 5 minutos fuera'], [15, 'Tras 15 minutos fuera']].map(([v, l]) => h('option', { value: v, selected: info.delayMin === v }, l)))) : null,
    on ? h('p', { class: 'muted small' }, 'Si olvidas el código y borras la llave de acceso de Face ID, los datos no se pueden recuperar salvo desde una copia de seguridad.') : null);
}

const pinInput = (name, label) => field(label, h('input', { name, type: 'password', inputmode: 'numeric', pattern: '[0-9]*', minlength: PIN_LEN, maxlength: PIN_LEN, required: true, autocomplete: 'off', class: 'pin' }));

async function openEnableLock() {
  const bio = await biometricAvailable();
  const form = h('form', { class: 'grid2', onsubmit: async (e) => {
    e.preventDefault();
    const d = formData(form);
    if (!new RegExp(`^\\d{${PIN_LEN}}$`).test(d.pin)) return sheetMsg(form, `El código debe tener ${PIN_LEN} cifras.`);
    if (d.pin !== d.pin2) return sheetMsg(form, 'Los códigos no coinciden.');
    if (/^(\d)\1+$/.test(d.pin) || '0123456789012'.includes(d.pin) || '9876543210987'.includes(d.pin)) return sheetMsg(form, 'Ese código es demasiado fácil de adivinar.');
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = bio ? 'Confirma con Face ID…' : 'Cifrando tus datos…';
    try {
      const kind = await enableLock(d.pin, { useBiometric: bio, delayMin: 1 });
      closeSheet();
      await load();
      flash(kind ? 'Activado: la app se abrirá con Face ID y tus datos están cifrados.' : 'Activado con código: tus datos están cifrados.');
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Activar';
      sheetMsg(form, err.name === 'NotAllowedError' ? 'Has cancelado Face ID. Vuelve a intentarlo.' : `No se ha podido activar: ${err.message}`);
    }
  } },
  h('p', { class: 'muted' }, `Elige un código de ${PIN_LEN} cifras. Lo usarás si Face ID no te reconoce. ${bio ? 'Después el iPhone te pedirá Face ID para crear la llave de acceso de la app.' : 'Este navegador no ofrece Face ID: se usará solo el código.'}`),
  pinInput('pin', 'Nuevo código'), pinInput('pin2', 'Repite el código'),
  h('p', { class: 'msg span2' }),
  h('button', { type: 'submit' }, 'Activar'));
  openSheet('Activar Face ID y cifrado', form);
}

function openDisableLock() {
  const info = lockInfo();
  const done = async () => {
    await disableLock();
    closeSheet();
    await load();
    flash('Desactivado: la app ya no pide Face ID y los datos se guardan sin cifrar.');
  };
  const form = h('form', { class: 'grid2', onsubmit: async (e) => {
    e.preventDefault();
    try { if (await confirmIdentity(form.pin.value)) return done(); sheetMsg(form, 'Código incorrecto.'); }
    catch (err) { sheetMsg(form, err.message); }
  } },
  h('p', { class: 'muted' }, 'Confirma que eres tú. Tus datos se descifrarán y quedarán guardados sin cifrar en este iPhone.'),
  info?.bio ? h('button', { type: 'button', class: 'wide', onclick: async () => {
    try { if (await confirmIdentity('')) return done(); } catch (err) { if (err.name !== 'NotAllowedError') sheetMsg(form, err.message); }
  } }, 'Confirmar con Face ID') : null,
  pinInput('pin', 'O escribe tu código'),
  h('p', { class: 'msg span2' }),
  h('button', { type: 'submit', class: 'danger' }, 'Desactivar'));
  openSheet('Desactivar Face ID y cifrado', form);
}

// ---------------------------------------------------------------- Bienvenida

const WELCOME = [
  ['👋', 'Bienvenido a Mis finanzas', 'Gastos, ingresos, préstamos, hipoteca, inversiones y patrimonio en un solo sitio, con gráficos claros y un plan para salir de deudas.'],
  ['🔒', 'Tus datos, solo en tu iPhone', 'Sin servidores, sin cuentas, sin anuncios y sin rastreo. Nadie más que tú ve tus movimientos, y puedes cifrarlos con Face ID.'],
  ['🏦', 'Trae los movimientos de tu banco', 'Descarga el extracto en Excel, CSV, Norma 43 u OFX desde la web de tu banco e impórtalo: la app reconoce las columnas sola. También puedes añadir gastos a mano, por voz o con la foto del tique.'],
  ['🛡️', 'Protégela como la app de tu banco', 'Actívalo ahora o cuando quieras en Ajustes: Face ID al abrir, código de respaldo y datos cifrados.'],
];

function showWelcome() {
  let i = 0;
  const el = h('div', { class: 'welcome', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Bienvenida' });
  const finish = async (thenLock) => {
    el.remove();
    document.body.classList.remove('sheet-open');
    await setMeta('onboarded', new Date().toISOString());
    if (thenLock) { go('ajustes'); openEnableLock(); }
  };
  const paint = () => {
    const [icon, title, text] = WELCOME[i];
    const last = i === WELCOME.length - 1;
    el.replaceChildren(
      h('button', { type: 'button', class: 'link skip', onclick: () => finish(false) }, last ? '' : 'Saltar'),
      h('div', { class: 'welcome-body' },
        h('div', { class: 'welcome-icon', 'aria-hidden': 'true' }, icon),
        h('h2', {}, title), h('p', {}, text)),
      h('div', { class: 'welcome-dots', 'aria-hidden': 'true' }, WELCOME.map((_, k) => h('span', { class: k === i ? 'on' : '' }))),
      last ? h('div', { class: 'welcome-actions' },
        h('button', { type: 'button', class: 'wide', onclick: () => finish(true) }, 'Activar Face ID'),
        h('button', { type: 'button', class: 'secondary wide', onclick: () => finish(false) }, 'Ahora no, empezar'))
        : h('div', { class: 'welcome-actions' }, h('button', { type: 'button', class: 'wide', onclick: () => { i++; paint(); } }, 'Siguiente')));
  };
  // Deslizar con el dedo
  let x0 = null;
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (dx < -50 && i < WELCOME.length - 1) { i++; paint(); } else if (dx > 50 && i > 0) { i--; paint(); }
  });
  paint();
  document.body.append(el);
  document.body.classList.add('sheet-open');
}

// ---------------------------------------------------------------- Política de privacidad (dentro de la app)

async function openPrivacy() {
  const body = openSheet('Política de privacidad', h('p', { class: 'muted' }, 'Cargando…'));
  try {
    const html = await (await fetch('privacy.html')).text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, h1').forEach((n) => n.remove());
    for (const a of doc.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    body.replaceChildren(h('div', { class: 'legal' }, ...[...doc.body.children].map((n) => document.importNode(n, true))));
  } catch {
    body.replaceChildren(h('p', {}, 'No se ha podido abrir. Resumen: la app no recoge, envía ni vende ningún dato; todo se guarda solo en tu iPhone.'));
  }
}

// ---------------------------------------------------------------- Compartir la app

// Cuando la app esté en la App Store, cambia esta dirección por la de su ficha (apps.apple.com/...).
const APP_URL = 'https://42hprc9nm5-spec.github.io/mis-finanzas/';
const SHARE_TEXT = 'Uso Mis finanzas para controlar gastos, deudas e hipoteca desde el móvil. Tus datos no salen del teléfono.';

function shareCard() {
  const u = encodeURIComponent(APP_URL);
  const t = encodeURIComponent(SHARE_TEXT);
  const both = encodeURIComponent(`${SHARE_TEXT} ${APP_URL}`);
  const link = (ico, label, href) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, h('span', { class: 'ico', 'aria-hidden': 'true' }, ico), label);
  return card(h('h2', {}, 'Recomendar la app'),
    h('p', { class: 'muted' }, '¿Te resulta útil? Compártela. Solo se envía el enlace a la app: ninguno de tus datos.'),
    navigator.share ? h('button', { type: 'button', class: 'wide', onclick: async () => {
      try { await navigator.share({ title: 'Mis finanzas', text: SHARE_TEXT, url: APP_URL }); } catch { /* cancelado */ }
    } }, 'Compartir…') : null,
    h('div', { class: 'share-grid' },
      link('💬', 'WhatsApp', `https://wa.me/?text=${both}`),
      link('✈️', 'Telegram', `https://t.me/share/url?url=${u}&text=${t}`),
      link('🗨️', 'Mensajes', `sms:&body=${both}`),
      link('✉️', 'Correo', `mailto:?subject=${encodeURIComponent('Te recomiendo Mis finanzas')}&body=${both}`),
      link('𝕏', 'X', `https://twitter.com/intent/tweet?text=${t}&url=${u}`),
      link('📘', 'Facebook', `https://www.facebook.com/sharer/sharer.php?u=${u}`),
      link('💼', 'LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${u}`),
      h('button', { type: 'button', onclick: async () => {
        try { await navigator.clipboard.writeText(APP_URL); flash('Enlace copiado.'); } catch { flash(APP_URL); }
      } }, h('span', { class: 'ico', 'aria-hidden': 'true' }, '🔗'), 'Copiar enlace')),
    h('p', { class: 'muted small' }, '"Compartir…" abre el menú del iPhone, que incluye además Instagram, Signal, AirDrop y el resto de apps que tengas.'));
}

function appearanceCard() {
  const opts = { system: '📱 Como el sistema', light: '☀️ Claro', dark: '🌙 Oscuro' };
  return card(h('h2', {}, 'Apariencia'),
    h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Tema' }, Object.entries(opts).map(([k, v]) =>
      h('button', { type: 'button', role: 'radio', 'aria-checked': String(state.theme === k), class: state.theme === k ? 'on' : '', onclick: () => setTheme(k) }, v))),
    h('p', { class: 'muted small' }, '"Como el sistema" cambia solo entre claro y oscuro según el ajuste del iPhone.'));
}

function familiesCard() {
  const count = (id) => state.categories.filter((c) => c.familyId === id).length;
  const fams = sortedFamilies();
  const saveFam = async (f) => { await db.put('families', f); };
  return card(h('details', {}, h('summary', {}, `Familias de categorías (${fams.length})`),
    h('p', { class: 'muted' }, 'Agrupan las categorías en el resumen. Cambia el nombre o el icono (un emoji) y el orden. Para mover una categoría de familia, usa la lista de Categorías de abajo.'),
    h('ul', { class: 'plain' }, fams.map((f, i) => {
      let confirmDel = false;
      return h('li', { class: 'famedit' },
        h('input', { class: 'emoji', value: f.icon || '', maxlength: 4, 'aria-label': 'Icono', onchange: async (e) => { f.icon = e.target.value.trim(); await saveFam(f); render(); } }),
        h('input', { value: f.name, 'aria-label': 'Nombre', onchange: async (e) => { if (!e.target.value.trim()) return render(); f.name = e.target.value.trim(); await saveFam(f); render(); } }),
        h('small', { class: 'muted' }, count(f.id)),
        h('button', { class: 'icon', title: 'Subir', disabled: i === 0, onclick: async () => {
          const prev = fams[i - 1];
          fams.forEach((x, k) => { x.order = k; });
          [prev.order, f.order] = [f.order, prev.order];
          await db.putMany('families', fams);
          render();
        } }, '↑'),
        h('button', { class: 'icon', title: 'Borrar', onclick: async (e) => {
          if (!confirmDel) { confirmDel = true; e.target.textContent = '¿Borrar?'; return; }
          const cats = state.categories.filter((c) => c.familyId === f.id);
          for (const c of cats) c.familyId = null;
          await db.putMany('categories', cats);
          await db.remove('families', f.id);
          state.families = state.families.filter((x) => x.id !== f.id);
          flash(`Familia "${f.name}" borrada; ${cats.length} categorías quedan sin familia.`);
        } }, '×'));
    })),
    h('form', { class: 'famedit', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      if (!d.name.trim()) return;
      const f = { id: uid(), name: d.name.trim(), icon: (d.icon || '').trim(), order: fams.length };
      await db.put('families', f);
      state.families.push(f);
      flash('Familia creada. Asígnale categorías en la lista de Categorías.');
    } },
    h('input', { class: 'emoji', name: 'icon', placeholder: '🐶', maxlength: 4, 'aria-label': 'Icono' }),
    h('input', { name: 'name', required: true, placeholder: 'Nueva familia (p. ej. Mascotas)' }),
    h('button', { type: 'submit' }, 'Añadir'))));
}

function categoriesCard() {
  const kinds = { gasto: 'Gasto', ingreso: 'Ingreso', traspaso: 'Traspaso (no cuenta como gasto ni ingreso)' };
  const famName = (c) => famById(c.familyId)?.name || '~';
  return card(h('details', {}, h('summary', {}, `Categorías (${state.categories.length})`),
    h('p', { class: 'muted' }, 'Elige la familia de cada categoría y, en los gastos, si es necesario o prescindible (toca la etiqueta para cambiarlo).'),
    h('ul', { class: 'plain' }, [...state.categories].sort((a, b) => famName(a).localeCompare(famName(b), 'es') || a.name.localeCompare(b.name, 'es')).map((c) =>
      h('li', { class: 'catedit' },
        h('div', { class: 'row' }, h('span', {}, `${famById(c.familyId)?.icon || ''} ${c.name} `.trim(), ' ', h('small', { class: 'muted' }, kinds[c.kind].split(' ')[0])),
          h('span', { class: 'row' },
            c.kind === 'gasto' ? h('button', { class: `chip ${isNeed(c) ? '' : 'want'}`, title: 'Gasto necesario o prescindible', onclick: async () => {
              c.need = !isNeed(c);
              await db.put('categories', c);
              render();
            } }, isNeed(c) ? 'Necesario' : '✂️ Prescindible') : null,
            h('button', { class: 'icon', title: 'Borrar', onclick: async () => {
              await db.remove('categories', c.id);
              state.categories = state.categories.filter((x) => x.id !== c.id);
              const orphanRules = state.rules.filter((r) => r.categoryId === c.id);
              for (const r of orphanRules) await db.remove('rules', r.id);
              state.rules = state.rules.filter((r) => r.categoryId !== c.id);
              const txs = state.transactions.filter((t) => t.categoryId === c.id);
              for (const t of txs) { t.categoryId = null; t.manualCategory = false; }
              await db.putMany('transactions', txs);
              flash(`Categoría borrada; ${txs.length} movimientos quedan sin categoría.`);
            } }, '×'))),
        h('div', { class: 'row' },
          h('select', { class: 'mini', title: 'Familia', 'aria-label': `Familia de ${c.name}`, onchange: async (e) => {
            c.familyId = e.target.value || null;
            await db.put('categories', c);
            render();
          } }, h('option', { value: '' }, 'Sin familia'), sortedFamilies().map((f) => h('option', { value: f.id, selected: c.familyId === f.id }, `${f.icon || ''} ${f.name}`.trim()))),
          h('select', { class: 'mini', title: 'Mover todos sus movimientos a otra categoría', onchange: (e) => e.target.value && mergeCategory(c, e.target.value) },
            h('option', { value: '' }, 'Fusionar en…'),
            [...state.categories].filter((x) => x.id !== c.id).sort((a, b) => a.name.localeCompare(b.name, 'es')).map((x) => h('option', { value: x.id }, x.name))))))),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      if (!d.name.trim()) return;
      const c = { id: uid(), name: d.name.trim(), kind: d.kind, familyId: d.familyId || null };
      await db.put('categories', c);
      state.categories.push(c);
      flash('Categoría creada.');
    } },
    field('Nombre', h('input', { name: 'name', required: true })),
    field('Tipo', h('select', { name: 'kind' }, Object.entries(kinds).map(([k, v]) => h('option', { value: k }, v)))),
    field('Familia', h('select', { name: 'familyId' }, h('option', { value: '' }, 'Sin familia'), sortedFamilies().map((f) => h('option', { value: f.id }, `${f.icon || ''} ${f.name}`.trim())))),
    h('button', { type: 'submit' }, 'Añadir'))));
}

// Fusiona una categoría en otra: mueve movimientos, reglas y la equivalencia con la categoría del banco.
async function mergeCategory(from, toId) {
  const to = catById(toId);
  if (!to) return;
  const txs = state.transactions.filter((t) => t.categoryId === from.id || t.bankCategoryId === from.id);
  for (const t of txs) {
    if (t.categoryId === from.id) t.categoryId = to.id;
    if (t.bankCategoryId === from.id) t.bankCategoryId = to.id;
  }
  await db.putMany('transactions', txs);
  const rules = state.rules.filter((r) => r.categoryId === from.id);
  for (const r of rules) r.categoryId = to.id;
  await db.putMany('rules', rules);
  // Para que futuras importaciones del banco con ese nombre vayan a la nueva categoría
  to.aliases = [...new Set([...(to.aliases || []), from.name, ...(from.aliases || [])])];
  await db.put('categories', to);
  await db.remove('categories', from.id);
  state.categories = state.categories.filter((c) => c.id !== from.id);
  flash(`"${from.name}" fusionada en "${to.name}": ${txs.length} movimientos movidos.`);
}

function rulesCard() {
  return card(h('details', {}, h('summary', {}, `Reglas de categorización (${state.rules.length})`),
    h('p', { class: 'muted' }, 'Si el concepto contiene estas palabras completas, se asigna la categoría. Las reglas más largas tienen prioridad. Los movimientos que cambies a mano no se tocan.'),
    h('button', { class: 'secondary', onclick: async () => { const n = await applyRules(true); flash(`${n} movimientos recategorizados.`); } }, 'Reaplicar reglas a todo'),
    h('ul', { class: 'plain' }, sortedRules().map((r) =>
      h('li', { class: 'row' }, h('span', {}, `"${r.pattern}" → ${catById(r.categoryId)?.name || '?'}`),
        h('button', { class: 'icon', onclick: async () => {
          await db.remove('rules', r.id);
          state.rules = state.rules.filter((x) => x.id !== r.id);
          render();
        } }, '×')))),
    h('form', { class: 'grid2', onsubmit: async (e) => {
      e.preventDefault();
      const d = formData(e.target);
      const pattern = words(d.pattern);
      if (!pattern || !d.categoryId) return flash('Indica texto y categoría.', 'err');
      const r = { id: uid(), pattern, categoryId: d.categoryId };
      await db.put('rules', r);
      state.rules.push(r);
      const n = await applyRules(true);
      flash(`Regla creada; ${n} movimientos recategorizados.`);
    } },
    field('Si contiene', h('input', { name: 'pattern', required: true })),
    field('Categoría', categorySelect('', null, { includeEmpty: 'Elige…', name: 'categoryId' })),
    h('button', { type: 'submit' }, 'Añadir regla'))));
}

function aboutCard() {
  return card(h('h2', {}, 'Privacidad'),
    h('p', { class: 'muted' }, 'Todos los datos se guardan solo en este navegador del móvil (IndexedDB). La app no tiene servidor ni envía datos a ningún sitio. ',
      'La lectura de tiques se hace en el propio iPhone. El dictado usa el reconocimiento de voz de Apple (el mismo que el micrófono del teclado). ',
      `Almacenamiento persistente: ${state.meta.persisted ? 'concedido' : 'no confirmado'}. `,
      h('button', { type: 'button', class: 'link', onclick: openPrivacy }, 'Política de privacidad')));
}

// Estado del modo sin conexión y descarga del lector de tiques.
function offlineCard() {
  const sw = 'serviceWorker' in navigator && navigator.serviceWorker.controller;
  const status = h('p', { class: 'small' }, 'Comprobando…');
  const btn = h('button', { type: 'button', class: 'secondary wide', hidden: true }, 'Preparar lectura de tiques sin conexión (≈6 MB)');
  const check = async () => {
    try {
      const ocr = await import('./ocr.js');
      const ok = await ocr.ocrCached();
      status.replaceChildren(statusLine(!!sw, sw ? 'La app funciona sin conexión.' : 'El modo sin conexión se activa al abrir la app instalada desde la web (https).'),
        statusLine(ok, ok ? 'Lector de tiques descargado: funciona sin conexión.' : 'Lector de tiques aún no descargado: se descarga la primera vez que lo uses o con este botón.'));
      btn.hidden = ok;
    } catch (err) { status.textContent = `No se pudo comprobar: ${err.message}`; }
  };
  btn.addEventListener('click', async () => {
    btn.disabled = true; btn.textContent = 'Descargando…';
    try {
      const ocr = await import('./ocr.js');
      await ocr.prefetchOCR((m) => { if (typeof m.progress === 'number') btn.textContent = `Descargando… ${Math.round(m.progress * 100)} %`; });
      await check();
    } catch (err) { btn.disabled = false; btn.textContent = 'Reintentar descarga'; status.append(h('span', { class: 'neg' }, ` Error: ${err.message}`)); }
  });
  check();
  return card(h('h2', {}, 'Sin conexión'), status, btn,
    h('p', { class: 'muted small' }, 'Todo funciona sin Internet: datos, importación, deudas, plan, inversiones y lectura de tiques. El dictado por voz del navegador puede necesitar conexión; el micrófono del teclado del iPhone funciona sin ella en los modelos recientes.'));
}

// ---------------------------------------------------------------- arranque

function updateEye() {
  const b = document.getElementById('eye');
  b.setAttribute('aria-pressed', String(state.hidden));
  b.setAttribute('aria-label', state.hidden ? 'Mostrar importes' : 'Ocultar importes');
  b.querySelector('.eye-open').style.display = state.hidden ? 'none' : '';
  b.querySelector('.eye-closed').style.display = state.hidden ? '' : 'none';
  setPrivacy(state.hidden);
}

// Tema claro/oscuro. 'system' sigue el ajuste del iPhone. js/theme.js lo aplica antes de pintar para evitar parpadeos.
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const isDark = () => state.theme === 'dark' || (state.theme === 'system' && !!darkQuery?.matches);
function applyTheme() {
  const root = document.documentElement;
  if (state.theme === 'system') delete root.dataset.theme; else root.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark() ? '#0d0d0f' : '#f5f5f2');
  const b = document.getElementById('theme');
  if (b) {
    b.textContent = isDark() ? '☀️' : '🌙';
    b.setAttribute('aria-label', isDark() ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
  }
}
function setTheme(t) {
  state.theme = t;
  try { localStorage.setItem('tema', t); } catch { /* sin almacenamiento */ }
  applyTheme();
  render();
}

// Muestra el último mes con movimientos (si aún no hay movimientos del mes en curso).
function goToLatestMonth() {
  const last = state.transactions.reduce((m, t) => (t.date > m ? t.date : m), '');
  if (last) state.month = last.slice(0, 7);
}

async function start() {
  for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => { closeSheet(); go(b.dataset.tab); });
  document.getElementById('fab').addEventListener('click', openQuickAdd);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  document.getElementById('eye').addEventListener('click', () => {
    state.hidden = !state.hidden;
    try { localStorage.setItem('ocultarImportes', state.hidden ? '1' : '0'); } catch { /* sin almacenamiento */ }
    updateEye();
    render();
  });
  updateEye();
  applyTheme();
  document.getElementById('theme').addEventListener('click', () => setTheme(isDark() ? 'light' : 'dark'));
  darkQuery?.addEventListener?.('change', applyTheme);
  try {
    try { localStorage.removeItem('bloqueo'); } catch { /* bloqueo antiguo sin cifrado (v8): se sustituye */ }
    await loadLockConfig();
    if (lockEnabled()) await showLock();
    watchVisibility();
    await load();
    // La contraseña de copia recordada pasa de localStorage (v8) a 'meta', que se cifra con el bloqueo.
    try { const old = localStorage.getItem('copiaClave'); if (old) { await setMeta('backupPass', old); localStorage.removeItem('copiaClave'); } } catch { /* sin almacenamiento */ }
    state.meta.persisted = await db.requestPersistence();
    goToLatestMonth();
  } catch (err) {
    document.getElementById('main').textContent = `No se puede abrir el almacenamiento local: ${err.message}`;
    return;
  }
  render();
  if (!state.meta.onboarded) showWelcome();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

start();
