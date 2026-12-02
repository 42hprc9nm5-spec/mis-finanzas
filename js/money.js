// Utilidades de importes y fechas. Los importes se guardan siempre en céntimos (enteros)
// para evitar errores de coma flotante.

const eur = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });

export function formatEUR(cents) {
  return eur.format((cents || 0) / 100);
}

// Convierte un texto o número a céntimos. Acepta "1.234,56", "-12,5", "1234.56", "12,00 €", 15.3
// Devuelve null si no es un importe válido.
export function parseAmount(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 100);
  }
  if (value == null) return null;
  let s = String(value).replace(/[\s €]/g, '').replace(/EUR$/i, '');
  if (!s) return null;
  let sign = 1;
  if (s.startsWith('-') || s.startsWith('−')) { sign = -1; s = s.slice(1); }
  else if (s.startsWith('+')) s = s.slice(1);
  else if (s.endsWith('-')) { sign = -1; s = s.slice(0, -1); }
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let intPart, fracPart = '';
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    s = s.split(thou).join('');
    [intPart, fracPart = ''] = s.split(dec);
  } else if (lastComma >= 0) {
    // Formato español: la coma es decimal.
    if (s.split(',').length > 2) return null;
    [intPart, fracPart = ''] = s.split(',');
  } else if (lastDot >= 0) {
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) { intPart = s.replace(/\./g, ''); }
    else {
      if (s.split('.').length > 2) return null;
      [intPart, fracPart = ''] = s.split('.');
    }
  } else {
    intPart = s;
  }
  if (intPart === '') intPart = '0';
  if (!/^\d+$/.test(intPart) || !/^\d*$/.test(fracPart)) return null;
  let cents = Number(intPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (fracPart.length > 2 && Number(fracPart[2]) >= 5) cents += 1;
  return sign * cents;
}

const pad = (n) => String(n).padStart(2, '0');

function validISO(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return null;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > dim) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Convierte fechas de extractos a 'YYYY-MM-DD'. Acepta dd/mm/aaaa, dd-mm-aaaa, dd.mm.aa,
// aaaa-mm-dd y números de serie de Excel.
export function parseDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (value < 1 || value > 2958465) return null;
    const ms = Date.UTC(1899, 11, 30) + Math.round(value) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validISO(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) {
    let y = +m[3];
    if (m[3].length === 2) y += 2000;
    return validISO(y, +m[2], +m[1]);
  }
  if (/^\d+(\.\d+)?$/.test(s)) return parseDate(Number(s));
  return null;
}

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Suma meses a una fecha ISO ajustando al último día del mes si hace falta (31 ene + 1 = 28/29 feb).
export function addMonths(iso, months) {
  const [y, m, d] = iso.split('-').map(Number);
  const total = (m - 1) + months;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${pad(nm)}-${pad(Math.min(d, dim))}`;
}

// Normaliza texto para comparar reglas: minúsculas, sin tildes, espacios simples.
export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Texto normalizado para reglas: además quita signos de puntuación, así "MERCADONA,S.A." -> "mercadona s a".
export function words(text) {
  return normalize(text).replace(/[^a-z0-9ñ]+/g, ' ').trim();
}

// ¿Contiene la descripción el patrón como palabras completas? ("dia" no coincide con "diario")
export function matchesPattern(description, pattern) {
  const p = words(pattern);
  if (!p) return false;
  return (' ' + words(description) + ' ').includes(' ' + p + ' ');
}
