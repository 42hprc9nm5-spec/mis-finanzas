// Lectura de extractos bancarios: CSV y Excel (.xlsx) sin dependencias externas.
// El lector de .xlsx usa DecompressionStream('deflate-raw'), disponible en Safari 16.4+.

import { normalize } from './money.js';
import { readXLS } from './xls.js';
import { detectTextFormat, parseTextFormat } from './smartimport.js';

export function decodeText(buffer) {
  const b = new Uint8Array(buffer.slice ? buffer.slice(0, 2) : buffer);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer).replace(/^\uFEFF/, '');
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer).replace(/^\uFEFF/, '');
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  return new TextDecoder('windows-1252').decode(buffer);
}

// CSV con detección de separador (; , o tabulador) y comillas.
export function parseCSV(text) {
  const firstLines = text.split(/\r?\n/).slice(0, 10).join('\n');
  const counts = { ';': 0, ',': 0, '\t': 0, '|': 0 };
  for (const ch of firstLines) if (ch in counts) counts[ch]++;
  const sep = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((f) => f.trim()));
}

// --- XLSX ---------------------------------------------------------------

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  // Buscar el final del directorio central (EOCD)
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('El archivo no es un Excel (.xlsx) válido.');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('Excel dañado.');
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    files.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    has: (name) => files.has(name),
    names: () => [...files.keys()],
    async read(name) {
      const f = files.get(name);
      if (!f) return null;
      const lo = f.localOffset;
      const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
      const data = bytes.subarray(start, start + f.compSize);
      if (f.method === 0) return dec.decode(data);
      if (f.method === 8) return dec.decode(await inflateRaw(data));
      throw new Error('Compresión no soportada en el Excel.');
    },
  };
}

function colIndex(ref) {
  const letters = ref.match(/^[A-Z]+/)[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function textOf(el) {
  // Concatena los <t> (incluye texto enriquecido con varios <r>)
  return [...el.getElementsByTagName('t')].map((t) => t.textContent).join('');
}

// Devuelve la primera hoja como matriz de filas. Las fechas llegan como número de serie
// de Excel si la celda es numérica; parseDate() las entiende.
export async function readXLSX(buffer) {
  const zip = await unzip(buffer);
  const parser = new DOMParser();
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = await zip.read('xl/workbook.xml');
  const rels = await zip.read('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const wbDoc = parser.parseFromString(wb, 'application/xml');
    const first = wbDoc.getElementsByTagName('sheet')[0];
    const rid = first && (first.getAttribute('r:id') || first.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    const relDoc = parser.parseFromString(rels, 'application/xml');
    for (const r of relDoc.getElementsByTagName('Relationship')) {
      if (r.getAttribute('Id') === rid) {
        const target = r.getAttribute('Target').replace(/^\//, '');
        sheetPath = target.startsWith('xl/') ? target : 'xl/' + target;
      }
    }
  }
  if (!zip.has(sheetPath)) sheetPath = zip.names().find((n) => /^xl\/worksheets\/.*\.xml$/.test(n));
  if (!sheetPath) throw new Error('No encuentro ninguna hoja en el Excel.');

  const shared = [];
  const ssXml = await zip.read('xl/sharedStrings.xml');
  if (ssXml) {
    const ssDoc = parser.parseFromString(ssXml, 'application/xml');
    for (const si of ssDoc.getElementsByTagName('si')) shared.push(textOf(si));
  }
  const sheetDoc = parser.parseFromString(await zip.read(sheetPath), 'application/xml');
  const rows = [];
  for (const r of sheetDoc.getElementsByTagName('row')) {
    const row = [];
    for (const c of r.getElementsByTagName('c')) {
      const ref = c.getAttribute('r');
      const idx = ref ? colIndex(ref) : row.length;
      const t = c.getAttribute('t');
      const v = c.getElementsByTagName('v')[0];
      let val = '';
      if (t === 's') val = shared[Number(v?.textContent)] ?? '';
      else if (t === 'inlineStr') val = textOf(c);
      else if (t === 'str' || t === 'b' || t === 'e') val = v?.textContent ?? '';
      else if (v) val = Number(v.textContent);
      row[idx] = typeof val === 'string' ? val.trim() : val;
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
    if (row.some((f) => f !== '')) rows.push(row);
  }
  return rows;
}

// Lee cualquier extracto y devuelve { rows, format }. El formato se reconoce por el contenido,
// no por la extensión (hay bancos que llaman .xls a una página web o a un CSV).
export async function readFile(file) {
  const buffer = await file.arrayBuffer();
  const isZip = buffer.byteLength > 4 && new DataView(buffer).getUint32(0, true) === 0x04034b50;
  if (isZip) return { rows: await readXLSX(buffer), format: 'xlsx' };
  const isOle = buffer.byteLength > 8 && new DataView(buffer).getUint32(0, true) === 0xe011cfd0;
  if (isOle) return { rows: await readXLS(buffer), format: 'xls' };
  const isPdf = buffer.byteLength > 4 && new TextDecoder().decode(new Uint8Array(buffer, 0, 5)) === '%PDF-';
  if (isPdf) throw new Error('es un PDF. Los PDF de extracto no traen los datos en tabla: descarga los movimientos en Excel, CSV, Norma 43 u OFX desde la web del banco.');
  const text = decodeText(buffer);
  const format = detectTextFormat(text);
  const rows = parseTextFormat(text, format) || parseCSV(text);
  return { rows: rows.map((r) => r.map((c) => (typeof c === 'string' ? c.trim() : c))), format };
}

// --- Detección de columnas ----------------------------------------------

const GUESS = {
  date: ['f. valor', 'fecha valor', 'fecha operacion', 'f. operacion', 'fecha', 'date'],
  description: ['descripcion', 'concepto', 'movimiento', 'detalle', 'description'],
  amount: ['importe', 'cantidad', 'amount', 'importe (eur)', 'importe eur'],
  balance: ['saldo', 'balance', 'saldo (eur)'],
  category: ['categoria', 'category'],
  subcategory: ['subcategoria', 'subcategory'],
};

// Busca la fila de cabecera: la primera que tenga una celda "fecha" y otra "importe"/"cantidad".
export function detectHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const cells = rows[i].map((c) => normalize(c));
    const hasDate = cells.some((c) => c.includes('fecha') || c.startsWith('f. ') || c === 'date');
    const hasAmount = cells.some((c) => c.includes('importe') || c.includes('cantidad') || c === 'amount');
    if (hasDate && hasAmount) return i;
  }
  return 0;
}

export function guessMapping(header) {
  const cells = header.map((c) => normalize(c));
  const pick = (keys, exclude = []) => {
    for (const k of keys) {
      const i = cells.findIndex((c, idx) => !exclude.includes(idx) && (c === k || c.startsWith(k)));
      if (i >= 0) return i;
    }
    for (const k of keys) {
      const i = cells.findIndex((c, idx) => !exclude.includes(idx) && c.includes(k));
      if (i >= 0) return i;
    }
    return -1;
  };
  const date = pick(GUESS.date);
  const amount = pick(GUESS.amount, [date]);
  const balance = pick(GUESS.balance, [date, amount]);
  const description = pick(GUESS.description, [date, amount, balance]);
  // Solo coincidencia exacta para no confundir "categoria" con "subcategoria".
  const exact = (keys) => cells.findIndex((c) => keys.includes(c));
  const category = exact(GUESS.category);
  const subcategory = exact(GUESS.subcategory);
  return { date, description, amount, balance, category, subcategory };
}
