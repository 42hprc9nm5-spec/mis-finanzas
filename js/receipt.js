// Extrae los datos de un tique o factura a partir del texto que devuelve el OCR.
// Función pura, sin DOM ni red. El OCR de tiques falla a menudo (papel térmico, arrugas, luz):
// por eso cada campo lleva una marca de si se ha encontrado con seguridad y la app pide revisión.

import { normalize } from './money.js';

const pad = (n) => String(n).padStart(2, '0');

function validDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Importes con dos decimales: 1.234,56 · 12,50 · 12.50 · 12 ,50 (el OCR a veces mete espacios).
const AMOUNT_RE = /(?<![\d,.])(\d{1,3}(?:[.\s]\d{3})+|\d+)\s?[,.]\s?(\d{2})(?!\d)/g;

export function amountsIn(line) {
  const out = [];
  for (const m of line.matchAll(AMOUNT_RE)) out.push(Number(m[1].replace(/[.\s]/g, '')) * 100 + Number(m[2]));
  return out;
}

// Corrige confusiones típicas del OCR dentro de números: O→0, l/I→1, S→5, B→8.
function fixDigits(line) {
  return line.replace(/(?<=\d[.,]?)[Oo](?=[\d.,]|\b)|(?<=\b)[Oo](?=[.,]?\d)/g, '0')
    .replace(/(?<=\d)[lI|](?=\d)|(?<=\b)[lI|](?=\d)/g, '1')
    .replace(/(?<=\d)S(?=\d)/g, '5')
    .replace(/(?<=\d)B(?=\d)/g, '8');
}

const SKIP_VENDOR = /\b(ticket|tique|factura|simplificada|fra|nif|cif|n\.?i\.?f|c\/|calle|avda|avenida|plaza|pza|tel|telf|telefono|www|http|@|cp|fecha|hora|caja|cajero|operador|le atendio|gracias|bienvenido|copia|cliente|mesa)\b/;

/**
 * @param {string} text texto del OCR
 * @param {string} today 'YYYY-MM-DD' (las fechas futuras se descartan)
 * @returns {{ total: number|null, date: string|null, vendor: string, nif: string, number: string, vat: number|null,
 *             confident: { total: boolean, date: boolean, vendor: boolean } }}
 */
export function parseReceiptText(text, today) {
  const lines = String(text || '').split(/\r?\n/).map((l) => fixDigits(l.replace(/\s+/g, ' ').trim())).filter(Boolean);
  const norm = lines.map((l) => normalize(l));

  // --- total: primero las líneas "TOTAL" (no subtotal, ni total IVA, ni base), luego "a pagar", "importe", "tarjeta".
  let total = null, totalSure = false;
  const pick = (re, exclude) => {
    let best = null;
    norm.forEach((n, i) => {
      if (!re.test(n) || (exclude && exclude.test(n))) return;
      // El importe puede estar en la misma línea o, en tiques a dos columnas, en la siguiente.
      let a = amountsIn(lines[i]);
      if (!a.length && lines[i + 1]) a = amountsIn(lines[i + 1]);
      if (a.length) { const v = a[a.length - 1]; if (v > 0 && (best === null || v > best)) best = v; }
    });
    return best;
  };
  total = pick(/\btotal\b/, /\b(sub ?total|total (iva|impuestos?|cuota|base|art(iculos|s)?|unidades|uds)|base imponible|ahorro|descuento|puntos)\b/);
  if (total !== null) totalSure = true;
  if (total === null) { total = pick(/\b(a pagar|importe|tarjeta|visa|mastercard|efectivo|entregado|pago)\b/, /\b(cambio|devolucion|iva|base)\b/); totalSure = total !== null; }
  if (total === null) {
    // Último recurso: el mayor importe del tique (suele ser el total). Se marca como dudoso.
    const all = lines.flatMap(amountsIn).filter((v) => v < 10000000);
    if (all.length) total = Math.max(...all);
  }

  // --- fecha: dd/mm/aaaa, dd-mm-aa, dd.mm.aaaa o aaaa-mm-dd. La primera válida y no futura.
  let date = null;
  for (const l of lines) {
    for (const m of l.matchAll(/\b(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4}|\d{2})\b|\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
      let d;
      if (m[4]) d = validDate(+m[4], +m[5], +m[6]);
      else { let y = +m[3]; if (m[3].length === 2) y += 2000; d = validDate(y, +m[2], +m[1]); }
      if (d && (!today || d <= today) && d >= '2000-01-01') { date = d; break; }
    }
    if (date) break;
  }

  // --- proveedor: primera línea con texto que no sea dirección, NIF, cabecera de ticket, etc.
  let vendor = '', vendorSure = false;
  for (let i = 0; i < Math.min(lines.length, 8); i++) {
    const n = norm[i];
    const letters = (n.match(/[a-zñ]/g) || []).length;
    if (letters < 3 || SKIP_VENDOR.test(n) || letters / n.replace(/\s/g, '').length < 0.6) continue;
    vendor = titleCase(lines[i].replace(/[^\p{L}\d&'.,\- ]/gu, '').trim());
    vendorSure = i <= 3;
    break;
  }

  // --- NIF/CIF del emisor y número de tique/factura (útiles para buscarlo luego).
  const nif = (text.toUpperCase().replace(/[\s-]/g, ' ').match(/\b([ABCDEFGHJNPQRSUVW]\s?\d{7}\s?[0-9A-J]|\d{8}\s?[A-Z])\b/) || [''])[0].replace(/\s/g, '');
  const numM = norm.join('\n').match(/\b(?:factura|fra|ticket|tique|n[o°º]? (?:de )?(?:factura|ticket|tique|operacion))\b[^\n\d]{0,20}?([a-z]{0,4}[-/]?\d[\d/\-]{2,})/);
  const number = numM ? numM[1].toUpperCase() : '';

  // --- IVA total si aparece ("IVA 21% 2,10" o "Total IVA 2,10"): informativo.
  let vat = null;
  norm.forEach((n, i) => { if (vat === null && /\b(total )?(iva|cuota)\b/.test(n) && !/\bbase\b/.test(n)) { const a = amountsIn(lines[i]); if (a.length) vat = a[a.length - 1]; } });

  return { total, date, vendor, nif, number, vat, confident: { total: totalSure, date: !!date, vendor: vendorSure } };
}

function titleCase(s) {
  // "MERCADONA S.A." -> "Mercadona S.A." ; respeta lo que ya viene en minúsculas.
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s(])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/\bS\.a\.|\bS\.l\./gi, (x) => x.toUpperCase());
}
