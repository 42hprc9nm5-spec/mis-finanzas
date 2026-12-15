// Familias de categorías, bienes (propiedades y planes de pensiones) y rangos de fechas.
// Funciones puras, sin DOM ni base de datos, para poder probarlas.

import { words } from './money.js';

// Familias por defecto. Se crean una vez y luego el usuario las edita libremente.
// kw: palabras con las que se asigna una categoría a la familia (se miran en orden: la primera que encaje gana).
export const DEFAULT_FAMILIES = [
  { key: 'finanzas', name: 'Deudas y finanzas', icon: '🏦', kw: ['prestamo', 'hipoteca', 'credito', 'financiacion', 'comision', 'impuesto', 'tasa', 'multa', 'seguro', 'banco', 'bancari', 'efectivo', 'cajero'] },
  { key: 'hogar', name: 'Hogar y vivienda', icon: '🏠', kw: ['vivienda', 'hogar', 'alquiler', 'comunidad', 'suministro', 'luz', 'electricidad', 'agua', 'gas natural', 'butano', 'telefono', 'internet', 'movil', 'muebles', 'decoracion', 'electrodomestico', 'limpieza', 'reforma', 'bricolaje'] },
  { key: 'alimentacion', name: 'Alimentación', icon: '🛒', kw: ['supermercado', 'alimentacion', 'comida', 'mercado'] },
  { key: 'transporte', name: 'Transporte', icon: '🚗', kw: ['transporte', 'combustible', 'gasolina', 'carburante', 'parking', 'aparcamiento', 'peaje', 'taxi', 'vehiculo', 'coche', 'moto', 'taller', 'itv', 'tren', 'avion'] },
  { key: 'ocio', name: 'Ocio y compras', icon: '🎉', kw: ['ocio', 'restaurante', 'restauracion', 'bares', 'cafeteria', 'viaje', 'vacaciones', 'hotel', 'alojamiento', 'suscripcion', 'ropa', 'calzado', 'moda', 'compras', 'cine', 'espectaculo', 'deporte', 'gimnasio', 'regalo', 'loteria', 'belleza', 'peluqueria', 'cultura', 'electronica'] },
  { key: 'salud', name: 'Salud y educación', icon: '🩺', kw: ['salud', 'farmacia', 'medic', 'dentista', 'optica', 'hospital', 'educacion', 'colegio', 'guarderia', 'formacion', 'academia', 'universidad', 'libros'] },
  { key: 'otros', name: 'Otros gastos', icon: '📦', kw: [] },
  { key: 'ingresos', name: 'Ingresos', icon: '💶', kw: [] },
  { key: 'traspasos', name: 'Traspasos y ahorro', icon: '🔁', kw: [] },
];

// Familia por defecto (clave) para una categoría según su nombre y tipo.
export function guessFamilyKey(name, kind) {
  if (kind === 'ingreso') return 'ingresos';
  if (kind === 'traspaso') return 'traspasos';
  const w = ` ${words(name)} `;
  const f = DEFAULT_FAMILIES.find((x) => x.kw.some((k) => w.includes(` ${k}`)));
  return f ? f.key : 'otros';
}

// Agrupa gastos por categoría en familias.
// cats: [{ id, name, cents }] (id '' = sin categoría); categories: lista completa; families: lista completa.
// Devuelve familias ordenadas por importe, cada una con sus categorías. Las categorías sin familia van a "Sin familia".
export function groupByFamily(cats, categories, families) {
  const famOf = new Map(categories.map((c) => [c.id, c.familyId || '']));
  const famById = new Map(families.map((f) => [f.id, f]));
  const groups = new Map();
  for (const c of cats) {
    let fid = famOf.get(c.id) || '';
    if (fid && !famById.has(fid)) fid = '';
    if (!groups.has(fid)) {
      const f = famById.get(fid);
      groups.set(fid, { id: fid, name: f ? f.name : 'Sin familia', icon: f ? f.icon || '' : '❔', order: f ? f.order ?? 0 : 999, cents: 0, cats: [] });
    }
    const g = groups.get(fid);
    g.cents += c.cents;
    g.cats.push(c);
  }
  for (const g of groups.values()) g.cats.sort((a, b) => b.cents - a.cents);
  return [...groups.values()].sort((a, b) => b.cents - a.cents || a.order - b.order);
}

// ------------------------------------------------------------------ bienes

export const ASSET_TYPES = {
  vivienda: { label: 'Vivienda', icon: '🏠' },
  vehiculo: { label: 'Vehículo', icon: '🚗' },
  terreno: { label: 'Terreno o local', icon: '🏗️' },
  otro: { label: 'Otro bien', icon: '💎' },
  pension: { label: 'Plan de pensiones', icon: '🧓' },
  fondo: { label: 'Fondo de inversión', icon: '📈' },
  accion: { label: 'Acciones / ETF', icon: '📊' },
};

export const INVESTMENT_TYPES = ['fondo', 'accion'];
export const isInvestment = (a) => INVESTMENT_TYPES.includes(a.type);
// Clase de bien para agrupar el patrimonio: 'pension' | 'inversion' | 'bien'.
export const assetClass = (a) => (a.type === 'pension' ? 'pension' : isInvestment(a) ? 'inversion' : 'bien');

// Última valoración con fecha <= dateISO (o null).
export function valuationAt(valuations, dateISO) {
  let best = null;
  for (const v of valuations || []) if (v.date <= dateISO && (!best || v.date >= best.date)) best = v;
  return best;
}

const shareOf = (a) => (a.sharePct == null ? 100 : a.sharePct) / 100;

// Plan de pensiones: valor = última valoración de la gestora + aportaciones posteriores (hasta dateISO).
// Sin valoraciones, el valor es la suma de aportaciones (no incluye rentabilidad).
// p.initial = { date, cents }: valor que ya tenía el plan cuando empezaste a registrarlo (opcional).
export function pensionStats(p, dateISO) {
  const contribs = (p.contributions || []).filter((c) => c.date <= dateISO);
  const contributed = contribs.reduce((s, c) => s + c.cents, 0);
  const year = dateISO.slice(0, 4);
  const contributedYear = contribs.filter((c) => c.date.startsWith(year)).reduce((s, c) => s + c.cents, 0);
  const val = valuationAt(p.valuations, dateISO);
  // Aportaciones del mismo día que la valoración se consideran ya incluidas en ella.
  const after = val ? contribs.filter((c) => c.date > val.date).reduce((s, c) => s + c.cents, 0) : contributed;
  const value = (val ? val.cents : 0) + after;
  // Capital invertido: lo que ya tenías al empezar a registrar el plan (p.initial) + aportaciones posteriores.
  // Así la rentabilidad no cuenta como ganancia el saldo acumulado antes de usar la app.
  const start = p.initial && p.initial.date <= dateISO ? p.initial : null;
  const invested = (start ? start.cents : 0) + contribs.filter((c) => !start || c.date > start.date).reduce((s, c) => s + c.cents, 0);
  return { value, contributed, contributedYear, invested, gain: value - invested, valuation: val };
}

// Fondos y acciones. Se guardan operaciones y precios:
//   a.ops    = [{ id, date, kind: 'compra'|'venta', units, cents }]   cents = importe total con comisiones
//   a.prices = [{ date, pu }]   pu = precio por participación/acción en diezmilésimas de euro (12,3456 € = 123456)
// El coste de lo que vendes se calcula a coste medio (Hacienda usa FIFO: la ganancia fiscal puede ser distinta).
// Sin ningún precio apuntado se usa el precio de la última operación.
export function investmentStats(a, dateISO) {
  const ops = (a.ops || []).filter((o) => o.date <= dateISO)
    .sort((x, y) => x.date.localeCompare(y.date) || (x.kind === 'compra' ? -1 : 1));
  let units = 0, cost = 0, realized = 0, bought = 0, sold = 0;
  let lastOp = null;
  for (const o of ops) {
    if (!(o.units > 0)) continue;
    if (o.kind === 'venta') {
      const u = Math.min(o.units, units);
      const avg = units > 0 ? cost / units : 0;
      const c = Math.round(avg * u);
      realized += o.cents - c;
      cost -= c; units -= u; sold += o.cents;
      if (units < 1e-9) { units = 0; cost = 0; }
    } else {
      units += o.units; cost += o.cents; bought += o.cents;
    }
    lastOp = o;
  }
  // Precio: el más reciente entre el último apuntado y el de la última operación (a igual fecha, el apuntado).
  const price = valuationAt(a.prices, dateISO);
  const fromOp = lastOp && opPrice(lastOp) ? { date: lastOp.date, pu: opPrice(lastOp) } : null;
  const usedOp = fromOp && (!price || fromOp.date > price.date);
  const chosen = usedOp ? fromOp : price;
  const pu = chosen ? chosen.pu : null, priceDate = chosen ? chosen.date : null, priceFromOp = !!usedOp;
  const value = pu == null ? cost : Math.round((units * pu) / 100);
  const gain = value - cost;
  return { units: round6(units), cost, value, gain, gainPct: cost > 0 ? gain / cost : null, realized, bought, sold, pu, priceDate, priceFromOp };
}
// Precio implícito de una operación (importe / unidades), en diezmilésimas de euro.
const opPrice = (o) => (o.units > 0 ? Math.round((o.cents * 100) / o.units) : null);
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// Convierte "12,3456" o "12.3456" a diezmilésimas de euro. null si no es válido.
export function parsePrice(text) {
  const s = String(text ?? '').trim().replace(/\s|€/g, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d+)?$|^\d+([.,]\d+)?$/.test(s)) return null;
  const n = Number(/,/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10000) : null;
}
// Convierte "10,5" / "10.5" / "0,123456" participaciones a número (hasta 6 decimales). null si no es válido.
export function parseUnits(text) {
  const s = String(text ?? '').trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d{1,6})?$/.test(s)) return null;
  const n = Number(s.replace(',', '.'));
  return n > 0 ? n : null;
}

// Valor de un bien a una fecha, ya multiplicado por tu parte.
export function assetValue(a, dateISO) {
  if (a.type === 'pension') return pensionStats(a, dateISO).value;
  if (isInvestment(a)) return investmentStats(a, dateISO).value;
  const v = valuationAt(a.valuations, dateISO) || [...(a.valuations || [])].sort((x, y) => x.date.localeCompare(y.date))[0];
  return v ? Math.round(v.cents * shareOf(a)) : 0;
}

// ------------------------------------------------------------------ fechas

const pad = (n) => String(n).padStart(2, '0');
export function lastDayOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

// Rango de fechas ISO (ambos extremos incluidos) para el filtro de movimientos.
// mode: 'todos' | 'mes' | 'rango'. Devuelve null si no hay que filtrar por fecha.
export function txDateRange(mode, month, from, to) {
  if (mode === 'todos') return null;
  if (mode === 'rango') {
    let a = from || '0000-01-01', b = to || '9999-12-31';
    if (a > b) [a, b] = [b, a];
    return { from: a, to: b };
  }
  return { from: `${month}-01`, to: lastDayOfMonth(month) };
}
