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
};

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

// Valor de un bien a una fecha, ya multiplicado por tu parte.
export function assetValue(a, dateISO) {
  if (a.type === 'pension') return pensionStats(a, dateISO).value;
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
