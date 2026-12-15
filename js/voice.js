// Interpreta una frase dictada o escrita ("25,50 en gasolina ayer") y devuelve un borrador de movimiento.
// Función pura: sin DOM ni red, para poder probarla. El reconocimiento de voz lo hace el iPhone; aquí solo se lee el texto.

import { normalize, addMonths } from './money.js';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fromISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const addDays = (s, n) => { const d = fromISO(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

const UNITS = {
  cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veinte: 20, veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
  veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300, cuatrocientos: 400, cuatrocientas: 400,
  quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600, setecientos: 700, setecientas: 700,
  ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900,
};

// Convierte números escritos con palabras a cifras: "veinticinco euros con cincuenta" -> "25 euros con 50".
export function wordsToDigits(text) {
  const toks = text.split(' ');
  const out = [];
  let i = 0;
  while (i < toks.length) {
    if (!(toks[i] in UNITS) && toks[i] !== 'mil') { out.push(toks[i]); i++; continue; }
    // "un"/"una" sueltos ("un cafe") no son números si no van seguidos de "euro(s)" o "mil".
    if ((toks[i] === 'un' || toks[i] === 'una') && !/^(euros?|mil)$/.test(toks[i + 1] || '')) { out.push(toks[i]); i++; continue; }
    let total = 0, cur = 0, used = 0;
    while (i < toks.length) {
      const t = toks[i];
      if (t in UNITS) { cur += UNITS[t]; used++; i++; }
      else if (t === 'mil') { total += (cur || 1) * 1000; cur = 0; used++; i++; }
      else if (t === 'y' && used && i + 1 < toks.length && toks[i + 1] in UNITS && UNITS[toks[i + 1]] < 10) { i++; }
      else break;
    }
    out.push(String(total + cur));
  }
  return out.join(' ');
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Palabras de relleno que no forman parte del concepto.
const FILLER = new Set(['he', 'gastado', 'gaste', 'pague', 'pagado', 'anade', 'anadir', 'apunta', 'apuntar', 'anota', 'anotar', 'registra', 'mete',
  'un', 'una', 'gasto', 'de', 'en', 'el', 'la', 'los', 'las', 'del', 'al', 'por', 'para', 'con', 'euro', 'euros', 'eur', 'y', 'me', 'he', 'hoy', 'ayer',
  'anteayer', 'antes', 'pasado', 'ingreso', 'cobro', 'cobrado', 'cobre', 'recibido', 'recibi', 'han', 'pagado', 'pagaron', 'dia', 'centimos', 'centimo']);

/**
 * @param {string} text frase dictada
 * @param {string} today fecha de hoy 'YYYY-MM-DD'
 * @returns {{ amount: number|null, date: string, kind: 'gasto'|'ingreso', description: string, dateSaid: boolean }}
 *   amount en céntimos y en positivo (el signo lo da kind).
 */
export function parseExpenseText(text, today) {
  let s = ' ' + wordsToDigits(normalize(text).replace(/[¿?¡!;:"()]/g, ' ').replace(/[.,](?!\d)/g, ' ').replace(/\s+/g, ' ')) + ' ';
  const remove = (re) => { s = s.replace(re, ' '); };

  // --- tipo
  const kind = /\b(ingreso|ingresado|cobr[eoa]\w*|me (han )?pagado|me pagaron|recib[iíe]\w*|nomina|devolucion)\b/.test(s) ? 'ingreso' : 'gasto';

  // --- fecha
  let date = today, dateSaid = false;
  let m;
  if (/\b(anteayer|antes de ayer)\b/.test(s)) { date = addDays(today, -2); dateSaid = true; remove(/\b(anteayer|antes de ayer)\b/g); }
  else if (/\bayer\b/.test(s)) { date = addDays(today, -1); dateSaid = true; remove(/\bayer\b/g); }
  else if (/\bhoy\b/.test(s)) { dateSaid = true; remove(/\bhoy\b/g); }
  if (!dateSaid && (m = s.match(/\b(?:el )?(?:pasado )?(lunes|martes|miercoles|jueves|viernes|sabado|domingo)(?: pasado)?\b/))) {
    const target = WEEKDAYS.indexOf(m[1]);
    const cur = fromISO(today).getUTCDay();
    let back = (cur - target + 7) % 7;
    if (back === 0) back = 7; // "el lunes" dicho un lunes = el de la semana pasada
    date = addDays(today, -back); dateSaid = true; remove(m[0]);
  }
  if (!dateSaid && (m = s.match(/\b(?:el )?(?:dia )?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/))) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +today.slice(0, 4);
    const d = validDate(y, +m[2], +m[1]);
    if (d) { date = d <= today || m[3] ? d : `${y - 1}${d.slice(4)}`; dateSaid = true; remove(m[0]); }
  }
  if (!dateSaid && (m = s.match(new RegExp(`\\b(?:el )?(?:dia )?(\\d{1,2}) de (${MONTHS.join('|')})(?: de (\\d{4}))?\\b`)))) {
    const y = m[3] ? +m[3] : +today.slice(0, 4);
    const d = validDate(y, MONTHS.indexOf(m[2]) + 1, +m[1]);
    if (d) { date = d <= today || m[3] ? d : `${y - 1}${d.slice(4)}`; dateSaid = true; remove(m[0]); }
  }
  if (!dateSaid && (m = s.match(/\bel (?:dia )?(\d{1,2})\b(?! ?(?:euros?|eur|€|con|coma|,))/))) {
    // "el 3": día del mes actual (o del anterior si aún no ha llegado).
    let d = validDate(+today.slice(0, 4), +today.slice(5, 7), +m[1]);
    if (d && d > today) d = validDate(...addMonths(today, -1).split('-').slice(0, 2).map(Number), +m[1]);
    if (d) { date = d; dateSaid = true; remove(m[0]); }
  }

  // --- importe: "12,50", "12.5", "12 euros con 50", "12 con 50", "12 coma 5"
  let amount = null;
  const patterns = [
    /(\d+) (?:euros? )?(?:con|coma) (\d{1,2})\b(?: (?:centimos?|cts?))?/,
    /(\d+)[,.](\d{1,2})\b(?! ?\d)/,
    /(\d+(?:\.\d{3})*)\b(?! ?[/-]\d)/,
  ];
  for (const re of patterns) {
    m = s.match(re);
    if (!m) continue;
    const euros = Number(m[1].replace(/\./g, ''));
    let cents = 0;
    // "12,5" y "12 coma 5" = 12,50; "12 con 5" = 12,05 (así se dicen los céntimos).
    if (m[2] != null) cents = m[2].length === 1 && !/ con /.test(` ${m[0]} `) ? Number(m[2]) * 10 : Number(m[2]);
    amount = euros * 100 + cents;
    remove(m[0]);
    break;
  }
  remove(/€/g);

  // --- concepto: lo que queda sin relleno
  const keep = s.split(' ').filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
  // Recupera las palabras tal como se dijeron (con tildes y eñes) en el orden original.
  const left = [...keep];
  const orig = String(text).split(/\s+/).map((w) => w.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '')).filter(Boolean);
  const out = [];
  for (const w of orig) {
    const i = left.indexOf(normalize(w));
    if (i >= 0) { out.push(w.toLowerCase()); left.splice(i, 1); }
  }
  const desc = (out.length === keep.length ? out : keep).join(' ');
  const description = desc ? desc[0].toUpperCase() + desc.slice(1) : '';
  return { amount, date, kind, description, dateSaid };
}

function validDate(y, m, d) {
  if (!y || m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
