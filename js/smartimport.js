// Importación inteligente de extractos: reconoce el formato del archivo y deduce las columnas
// por el CONTENIDO (fechas, importes, saldo que cuadra), no solo por el nombre de la cabecera.
// Todo se hace en el móvil, sin servicios externos. Lógica pura: se prueba con Node.
//
// Formatos: tablas (CSV/TXT, .xls, .xlsx, .xls que en realidad son HTML, Excel XML 2003),
// Norma 43 (cuaderno 43 AEB, el estándar de la banca española), OFX/QFX, QIF y camt.053 (ISO 20022).

import { normalize, parseAmount, parseDate } from './money.js';

const STD_HEADER = ['Fecha', 'Concepto', 'Importe', 'Saldo'];
const money2 = (cents) => (cents / 100).toFixed(2);

// ------------------------------------------------------------ formatos de texto

export function detectTextFormat(text) {
  const head = text.slice(0, 4000);
  if (/^\s*11\d{18}\d{12}[12]\d{14}/m.test(head) && /^22/m.test(text)) return 'n43';
  if (/<OFX>|OFXHEADER/i.test(head)) return 'ofx';
  if (/^\s*!(Type|Account|Option)/im.test(head)) return 'qif';
  if (/<BkToCstmrStmt>|<BkToCstmrAcctRpt>|<BkToCstmrDbtCdtNtfctn>|camt\.05[234]/.test(head)) return 'camt';
  if (/urn:schemas-microsoft-com:office:spreadsheet/.test(head)) return 'xml2003';
  if (/<table[\s>]/i.test(text.slice(0, 200000))) return 'html';
  return 'csv';
}

// Calcula el saldo de cada movimiento hacia atrás a partir del saldo final del extracto.
function withRunningBalance(list, closing) {
  if (closing == null || !list.length) return list.map((t) => ({ ...t, balance: null }));
  const lastDate = list.reduce((m, t) => (t.date > m ? t.date : m), '');
  if (closing.date && closing.date < lastDate) return list.map((t) => ({ ...t, balance: null }));
  const sorted = list.map((t, i) => ({ ...t, i })).sort((a, b) => (a.date === b.date ? a.i - b.i : a.date < b.date ? -1 : 1));
  let bal = closing.cents;
  for (let k = sorted.length - 1; k >= 0; k--) { sorted[k].balance = bal; bal -= sorted[k].amount; }
  return sorted;
}

const toRows = (list) => [STD_HEADER, ...list.map((t) => [t.date, t.description, money2(t.amount), t.balance == null ? '' : money2(t.balance)])];

// Norma 43 (AEB/CSB cuaderno 43). Registros de 80 posiciones.
const N43_CONCEPTS = {
  '01': 'Talón', '02': 'Abonaré', '03': 'Recibo domiciliado', '04': 'Transferencia', '05': 'Amortización préstamo',
  '06': 'Remesa de efectos', '07': 'Suscripción', '08': 'Dividendo', '09': 'Operación de bolsa', '10': 'Cheque gasolina',
  '11': 'Cajero', '12': 'Tarjeta', '13': 'Operación extranjero', '14': 'Devolución', '15': 'Nómina', '16': 'Timbre',
  '17': 'Intereses', '18': 'Crédito', '99': 'Varios',
};
const n43Date = (s) => parseDate(`20${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4, 6)}`);
const n43Amount = (key, digits) => (key === '1' ? -1 : 1) * Number(digits);

export function parseN43(text) {
  const out = [];
  let opening = null, cur = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.padEnd(80, ' ');
    const code = l.slice(0, 2);
    if (code === '11') { flush(); opening = n43Amount(l[32], l.slice(33, 47)); }
    else if (code === '22') {
      flush();
      const extra = [l.slice(52, 64), l.slice(64, 80)].map((x) => x.trim()).filter((x) => x && !/^0+$/.test(x));
      cur = { date: n43Date(l.slice(10, 16)), amount: n43Amount(l[27], l.slice(28, 42)), concepts: [], refs: extra, common: N43_CONCEPTS[l.slice(22, 24)] || '' };
    } else if (code === '23' && cur) {
      cur.concepts.push(l.slice(4, 42).trim(), l.slice(42, 80).trim());
    } else if (code === '33' || code === '88') flush();
  }
  flush();
  let bal = opening;
  const list = out.filter((t) => t.date).map((t) => {
    if (bal !== null) bal += t.amount;
    const concept = t.concepts.filter(Boolean).join(' ');
    return { date: t.date, amount: t.amount, balance: bal, description: concept || t.refs.join(' ') || t.common || '(sin concepto)' };
  });
  return toRows(list);
}

// OFX/QFX (versión SGML 1.x o XML 2.x).
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i'));
  return m ? decodeEntities(m[1]).trim() : '';
};
export function parseOFX(text) {
  const list = [];
  for (const block of text.split(/<STMTTRN>/i).slice(1)) {
    const body = block.split(/<\/STMTTRN>/i)[0];
    const date = parseDate(tag(body, 'DTPOSTED') || tag(body, 'DTUSER'));
    const amount = parseAmount(tag(body, 'TRNAMT'));
    if (!date || amount === null) continue;
    const name = tag(body, 'NAME') || tag(body, 'PAYEE');
    const memo = tag(body, 'MEMO');
    const description = name && memo && !normalize(name).includes(normalize(memo)) && !normalize(memo).includes(normalize(name))
      ? `${name} ${memo}` : (memo.length > name.length ? memo : name) || '(sin concepto)';
    list.push({ date, amount, description });
  }
  const ledger = text.match(/<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>)/i);
  let closing = null;
  if (ledger) {
    const cents = parseAmount(tag(ledger[1], 'BALAMT'));
    if (cents !== null) closing = { cents, date: parseDate(tag(ledger[1], 'DTASOF')) };
  }
  return toRows(withRunningBalance(list, closing));
}

// QIF: la fecha se deja tal cual para que el análisis decida si es día/mes o mes/día.
export function parseQIF(text) {
  const rows = [STD_HEADER];
  let cur = {};
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith('!')) continue;
    const k = l[0], v = l.slice(1).trim();
    if (k === '^') {
      if (cur.D && cur.T) rows.push([cur.D.replace(/'/g, '/').replace(/\s+/g, ''), [cur.P, cur.M].filter(Boolean).join(' ') || '(sin concepto)', cur.T, '']);
      cur = {};
    } else if (k === 'D') cur.D = v;
    else if (k === 'T' || k === 'U') cur.T = cur.T || v;
    else if (k === 'P') cur.P = v;
    else if (k === 'M') cur.M = v;
  }
  return rows;
}

// camt.053/052/054 (ISO 20022), que muchos bancos europeos ofrecen como "XML".
export function parseCAMT(text) {
  const inner = (s, name) => {
    const m = s.match(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`));
    return m ? m[1] : '';
  };
  const all = (s, name) => [...s.matchAll(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'g'))].map((m) => m[1]);
  const strip = (s) => decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const signed = (s) => {
    const cents = parseAmount(strip(inner(s, 'Amt')));
    if (cents === null) return null;
    return strip(inner(s, 'CdtDbtInd')) === 'DBIT' ? -Math.abs(cents) : Math.abs(cents);
  };
  const list = [];
  for (const e of all(text, 'Ntry')) {
    const amount = signed(e.replace(/<(?:\w+:)?NtryDtls[\s\S]*$/, ''));
    const dt = inner(e, 'BookgDt') || inner(e, 'ValDt');
    const date = parseDate(strip(inner(dt, 'Dt') || inner(dt, 'DtTm')).slice(0, 10));
    if (amount === null || !date) continue;
    const party = amount < 0 ? inner(inner(e, 'Cdtr'), 'Nm') : inner(inner(e, 'Dbtr'), 'Nm');
    const parts = [strip(party), all(e, 'Ustrd').map(strip).join(' '), strip(inner(e, 'AddtlNtryInf'))].filter(Boolean);
    list.push({ date, amount, description: [...new Set(parts)].join(' · ') || '(sin concepto)' });
  }
  let closing = null;
  for (const b of all(text, 'Bal')) {
    if (!/>\s*(CLBD|CLAV)\s*</.test(inner(b, 'Tp'))) continue;
    const cents = signed(b);
    if (cents !== null && (!closing || /CLBD/.test(b))) closing = { cents, date: parseDate(strip(inner(inner(b, 'Dt'), 'Dt') || inner(b, 'Dt')).slice(0, 10)) };
  }
  return toRows(withRunningBalance(list, closing));
}

// .xls que en realidad son páginas HTML con una tabla (lo hacen varios bancos).
export function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'")
    .replace(/&euro;/gi, '€').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/gi, '&');
}
const cellText = (html) => decodeEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

export function parseHTMLTable(text) {
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  // Se queda con la tabla que más filas tiene (la de movimientos; las otras suelen ser la cabecera de la página).
  let best = [];
  for (const t of clean.split(/<table[\s>]/i).slice(1)) {
    const rows = [];
    for (const tr of t.split(/<tr[\s>]/i).slice(1)) {
      const body = tr.split(/<\/tr>/i)[0];
      const cells = [...body.matchAll(/<t[dh]([^>]*)>([\s\S]*?)(?=<t[dh][\s>]|<\/t[dh]>|$)/gi)].flatMap((m) => {
        const span = Number((m[1].match(/colspan\s*=\s*["']?(\d+)/i) || [])[1] || 1);
        return [cellText(m[2]), ...Array(Math.min(span, 50) - 1).fill('')];
      });
      if (cells.some((c) => c !== '')) rows.push(cells);
    }
    if (rows.length > best.length) best = rows;
  }
  return best;
}

// Hoja de cálculo XML de Excel 2003 (SpreadsheetML).
export function parseXML2003(text) {
  const rows = [];
  const ws = text.split(/<(?:ss:)?Worksheet[\s>]/)[1] || text;
  for (const r of ws.split(/<(?:ss:)?Row[\s>/]/).slice(1)) {
    const body = r.split(/<\/(?:ss:)?Row>/)[0];
    const row = [];
    for (const c of body.matchAll(/<(?:ss:)?Cell([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/g)) {
      const idx = (c[1].match(/(?:ss:)?Index="(\d+)"/) || [])[1];
      if (idx) while (row.length < Number(idx) - 1) row.push('');
      const data = (c[2] || '').match(/<(?:ss:)?Data([^>]*)>([\s\S]*?)<\/(?:ss:)?Data>/);
      if (!data) { row.push(''); continue; }
      const v = cellText(data[2]);
      if (/Type="Number"/.test(data[1]) && v !== '' && Number.isFinite(Number(v))) row.push(Number(v));
      else if (/Type="DateTime"/.test(data[1])) row.push(v.slice(0, 10));
      else row.push(v);
    }
    if (row.some((x) => x !== '')) rows.push(row);
  }
  return rows;
}

export function parseTextFormat(text, format) {
  switch (format) {
    case 'n43': return parseN43(text);
    case 'ofx': return parseOFX(text);
    case 'qif': return parseQIF(text);
    case 'camt': return parseCAMT(text);
    case 'html': return parseHTMLTable(text);
    case 'xml2003': return parseXML2003(text);
    default: return null;
  }
}

export const FORMAT_NAMES = {
  xlsx: 'Excel (.xlsx)', xls: 'Excel (.xls)', csv: 'CSV / texto', n43: 'Norma 43 (cuaderno 43 AEB)', ofx: 'OFX',
  qif: 'QIF', camt: 'camt.053 (ISO 20022)', html: 'Excel exportado como página web', xml2003: 'Excel XML 2003',
};

// ------------------------------------------------------------ análisis de tablas

const KEYS = {
  date: ['f. valor', 'fecha valor', 'fecha operacion', 'f. operacion', 'fecha contable', 'fecha', 'date', 'booking date', 'transaction date', 'value date'],
  description: ['descripcion', 'concepto', 'movimiento', 'detalle', 'description', 'concept', 'details', 'beneficiario', 'payee', 'narrative', 'texto'],
  amount: ['importe', 'cantidad', 'amount', 'importe (eur)', 'importe eur', 'monto', 'valor'],
  balance: ['saldo', 'balance', 'disponible', 'saldo (eur)', 'running balance'],
  debit: ['debe', 'cargo', 'cargos', 'debito', 'debit', 'debits', 'gasto', 'gastos', 'salida', 'salidas', 'retirada', 'reintegro', 'withdrawal', 'paid out', 'money out', 'out'],
  credit: ['haber', 'abono', 'abonos', 'credito', 'credit', 'credits', 'ingreso', 'ingresos', 'entrada', 'entradas', 'deposit', 'paid in', 'money in', 'in'],
  category: ['categoria', 'category'],
  subcategory: ['subcategoria', 'subcategory'],
};
const SIGN_WORDS = {
  neg: ['d', 'db', 'dr', 'debe', 'cargo', 'debit', 'debito', '-', 'gasto', 'reintegro', 'salida', 'adeudo', 'dbit'],
  pos: ['c', 'cr', 'h', 'haber', 'abono', 'credit', 'credito', '+', 'ingreso', 'entrada', 'crdt'],
};

const isBlank = (v) => v === '' || v == null;
// Texto con aspecto de fecha. Un número suelto ("1500.00") no cuenta, aunque parseDate lo aceptaría como serie de Excel.
const looksDateText = (v) => {
  if (typeof v !== 'string' || !/\d/.test(v)) return false;
  const t = v.trim();
  if (/^[-+]?\d+([.,]\d+)?$/.test(t) && !/^(19|20)\d{6}$/.test(t)) return false;
  return parseDate(t) !== null || parseDate(t, 'mdy') !== null;
};
const isSerial = (v) => typeof v === 'number' && Number.isInteger(v) && v > 25000 && v < 75000;
const isNum = (v) => !isBlank(v) && !looksDateText(v) && parseAmount(v) !== null && !(typeof v === 'string' && /^\d{9,}$/.test(v.trim()));

function headerScore(cell, keys) {
  const c = normalize(cell);
  if (!c) return 0;
  let best = 0;
  keys.forEach((k, i) => {
    const w = 1 - i / (keys.length * 2); // los primeros de la lista, más peso
    if (c === k) best = Math.max(best, 3 * w);
    else if (k.length > 2 && (c.startsWith(k + ' ') || c.startsWith(k + '(') || c.startsWith(k))) best = Math.max(best, 2 * w);
    else if (k.length > 3 && c.includes(k)) best = Math.max(best, 1 * w);
  });
  return best;
}

function isDataRow(row) {
  let dates = 0, nums = 0;
  for (const v of row) {
    if (looksDateText(v) || isSerial(v)) dates++;
    else if (isNum(v)) nums++;
  }
  return dates >= 1 && (nums >= 1 || row.filter(isSerial).length >= 2);
}

// Fila de cabecera: la inmediatamente anterior al primer bloque de filas de datos, si tiene textos.
function findHeader(rows) {
  const limit = Math.min(rows.length, 60);
  // Preferencia 1: una fila con palabras clave de fecha e importe/saldo/debe (como antes).
  for (let i = 0; i < limit; i++) {
    const r = rows[i];
    const hasDate = r.some((c) => headerScore(c, KEYS.date) >= 1.5);
    const hasMoney = r.some((c) => headerScore(c, KEYS.amount) >= 1.5 || headerScore(c, KEYS.debit) >= 2 || headerScore(c, KEYS.credit) >= 2);
    if (hasDate && hasMoney && rows.slice(i + 1, i + 6).some(isDataRow)) return i;
  }
  // Preferencia 2: estructura. Primer bloque de 3 filas con datos seguidas (o las que haya).
  for (let i = 0; i < rows.length; i++) {
    const run = rows.slice(i, i + 3);
    if (run.length && run.every(isDataRow)) {
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        const texts = rows[j].filter((c) => typeof c === 'string' && c.trim() && !isNum(c) && !looksDateText(c)).length;
        if (texts >= 2) return j;
      }
      return i - 1; // sin cabecera
    }
  }
  return 0;
}

function columnStats(sample, width, header) {
  const cols = [];
  for (let c = 0; c < width; c++) {
    const vals = sample.map((r) => r[c]);
    const filled = vals.filter((v) => !isBlank(v));
    const n = Math.max(1, filled.length);
    const dateText = filled.filter(looksDateText).length;
    const serial = filled.filter(isSerial).length;
    const nums = filled.filter(isNum).map(parseAmount);
    const texts = filled.filter((v) => typeof v === 'string' && !isNum(v) && !looksDateText(v));
    cols.push({
      c, name: header[c] ?? '', fill: filled.length / Math.max(1, vals.length),
      dateRatio: dateText / n, serialRatio: serial / n, numRatio: nums.length / n,
      hasNeg: nums.some((x) => x < 0), hasPos: nums.some((x) => x > 0),
      avgLen: texts.reduce((s, v) => s + v.length, 0) / Math.max(1, texts.length), textRatio: texts.length / n,
      distinct: new Set(filled.map((v) => normalize(v))).size / n,
      distinctValues: [...new Set(filled.map((v) => normalize(v)))].slice(0, 6),
      score: Object.fromEntries(Object.entries(KEYS).map(([k, keys]) => [k, headerScore(header[c] ?? '', keys)])),
    });
  }
  return cols;
}

function detectDateOrder(sample, col) {
  let dmy = 0, mdy = 0;
  for (const r of sample) {
    const m = String(r[col] ?? '').match(/^(\d{1,2})[/.'-](\d{1,2})[/.'-]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) dmy++;
    if (+m[2] > 12) mdy++;
  }
  return mdy > dmy ? 'mdy' : 'dmy';
}

// Proporción de filas en que el saldo cuadra con el importe, probando orden y signo.
function chainFit(amounts, balances) {
  let best = { ratio: 0, invert: false };
  for (const sign of [1, -1]) {
    for (const desc of [false, true]) {
      let ok = 0, tot = 0;
      for (let i = 1; i < amounts.length; i++) {
        const [newer, older] = desc ? [i - 1, i] : [i, i - 1];
        if (balances[newer] == null || balances[older] == null || amounts[newer] == null) continue;
        tot++;
        if (balances[older] + sign * amounts[newer] === balances[newer]) ok++;
      }
      const ratio = tot >= 2 ? ok / tot : 0;
      if (ratio > best.ratio) best = { ratio, invert: sign === -1 };
    }
  }
  return best;
}

export function signFromWord(v) {
  const w = normalize(v);
  if (SIGN_WORDS.neg.includes(w)) return -1;
  if (SIGN_WORDS.pos.includes(w)) return 1;
  return 0;
}

// Importe de una fila (céntimos) según el mapeo; null si no hay importe.
export function rowAmount(row, m) {
  let a;
  if (m.amount >= 0) {
    a = parseAmount(row[m.amount]);
    if (a === null) return null;
    if (m.sign >= 0) { const s = signFromWord(row[m.sign]); if (s) a = s * Math.abs(a); }
  } else if (m.debit >= 0 || m.credit >= 0) {
    const d = m.debit >= 0 ? parseAmount(row[m.debit]) : null;
    const c = m.credit >= 0 ? parseAmount(row[m.credit]) : null;
    if (d === null && c === null) return null;
    a = Math.abs(c || 0) - Math.abs(d || 0);
  } else return null;
  return m.invert ? -a : a;
}

// Analiza una tabla y devuelve fila de cabecera, columnas y cuánto se fía del resultado.
export function analyzeTable(rows) {
  const notes = [];
  const headerRow = findHeader(rows);
  const header = headerRow >= 0 ? rows[headerRow].map((c) => String(c ?? '')) : [];
  const body = rows.slice(headerRow + 1);
  const sample = body.filter(isDataRow).slice(0, 400);
  const width = Math.max(header.length, ...rows.slice(0, 200).map((r) => r.length));
  const cols = columnStats(sample.length ? sample : body.slice(0, 50), width, header);
  const used = new Set();
  const take = (c) => { if (c >= 0) used.add(c); return c; };
  const best = (cands, key) => cands.filter((x) => !used.has(x.c)).sort((a, b) => b.score[key] - a.score[key] || a.c - b.c)[0];

  // Fecha
  const dateCands = cols.filter((x) => x.dateRatio >= 0.8 || (x.serialRatio >= 0.8 && (x.score.date > 0 || cols.every((y) => y.dateRatio < 0.8))));
  const date = take(dateCands.length ? best(dateCands, 'date').c : -1);
  const dateOrder = date >= 0 ? detectDateOrder(sample, date) : 'dmy';
  // Las demás columnas de fecha no pueden ser importes (las de serie Excel parecen números).
  for (const x of dateCands) used.add(x.c);

  // Columnas numéricas
  const numeric = cols.filter((x) => !used.has(x.c) && x.numRatio >= 0.8 && x.fill > 0.05);
  const valuesOf = (c) => sample.map((r) => (isBlank(r[c]) ? null : parseAmount(r[c])));
  const m = { date, description: -1, amount: -1, debit: -1, credit: -1, sign: -1, balance: -1, category: -1, subcategory: -1, invert: false, dateOrder };
  let chainOk = null;

  // 1) ¿Hay una pareja importe/saldo que cuadre?
  let pair = null;
  for (const a of numeric) {
    if (a.fill < 0.95) continue;
    for (const b of numeric) {
      if (a === b || b.fill < 0.95) continue;
      const fit = chainFit(valuesOf(a.c), valuesOf(b.c));
      const bonus = a.score.amount + b.score.balance;
      if (fit.ratio >= 0.8 && (!pair || fit.ratio + bonus / 10 > pair.ratio + pair.bonus / 10)) pair = { a, b, bonus, ...fit };
    }
  }
  // 2) ¿Columnas separadas de cargos y abonos? (casi nunca rellenas a la vez)
  let split = null;
  if (!pair || pair.a.score.amount < 1) {
    for (const a of numeric) for (const b of numeric) {
      if (a.c >= b.c) continue;
      const both = sample.filter((r) => isNum(r[a.c]) && isNum(r[b.c]) && parseAmount(r[a.c]) !== 0 && parseAmount(r[b.c]) !== 0).length;
      const either = sample.filter((r) => isNum(r[a.c]) || isNum(r[b.c])).length;
      if (!sample.length || both / sample.length > 0.05 || either / sample.length < 0.9) continue;
      if (a.fill > 0.97 || b.fill > 0.97) continue;
      let [deb, cre] = [a, b];
      if (a.score.credit > a.score.debit || b.score.debit > b.score.credit) [deb, cre] = [b, a];
      const kw = deb.score.debit + cre.score.credit;
      if (!split || kw > split.kw) split = { deb, cre, kw };
    }
  }

  if (split && (!pair || split.kw >= 1)) {
    m.debit = take(split.deb.c); m.credit = take(split.cre.c);
    const amounts = sample.map((r) => rowAmount(r, m));
    const balCand = numeric.filter((x) => !used.has(x.c) && x.fill >= 0.95)
      .map((x) => ({ x, fit: chainFit(amounts, valuesOf(x.c)) })).sort((p, q) => q.fit.ratio - p.fit.ratio)[0];
    if (balCand && balCand.fit.ratio >= 0.8) {
      m.balance = take(balCand.x.c); chainOk = true;
      if (balCand.fit.invert) { [m.debit, m.credit] = [m.credit, m.debit]; notes.push('Cargos y abonos identificados por el saldo.'); }
    } else if (split.kw < 1) notes.push('Columnas de cargos y abonos deducidas sin cabecera: comprueba cuál es cuál.');
  } else if (pair) {
    m.amount = take(pair.a.c); m.balance = take(pair.b.c); m.invert = pair.invert; chainOk = true;
    if (pair.invert) notes.push('El banco da los gastos en positivo: se invierte el signo.');
  } else {
    const amt = best(numeric.filter((x) => x.fill >= 0.9 && x.score.balance < 1.5), 'amount')
      || numeric.filter((x) => !used.has(x.c)).sort((a, b) => b.fill - a.fill)[0];
    if (amt) m.amount = take(amt.c);
    const bal = best(numeric.filter((x) => x.score.balance >= 1), 'balance');
    if (bal) { m.balance = take(bal.c); chainOk = false; }
  }

  // Columna de signo (D/C, Cargo/Abono…) cuando todos los importes son positivos.
  if (m.amount >= 0 && !cols[m.amount].hasNeg) {
    const s = cols.find((x) => !used.has(x.c) && x.fill > 0.9 && x.distinctValues.length <= 4 && x.distinctValues.length >= 1
      && x.distinctValues.every((v) => signFromWord(v) !== 0));
    if (s) { m.sign = take(s.c); m.invert = false; notes.push(`Signo tomado de la columna "${s.name || `Columna ${s.c + 1}`}".`); }
    else if (chainOk === null || chainOk === false) notes.push('Todos los importes son positivos: si los gastos salen como ingresos, marca "invertir signo".');
  }

  // Categoría del banco (solo nombre exacto, para no confundir con subcategoría).
  const exact = (keys) => cols.findIndex((x) => !used.has(x.c) && keys.includes(normalize(x.name)));
  m.category = take(exact(KEYS.category));
  m.subcategory = take(exact(KEYS.subcategory));

  // Concepto: por cabecera; si no, la columna de texto más larga y variada.
  const texts = cols.filter((x) => !used.has(x.c) && x.textRatio >= 0.5);
  const byKw = best(texts.filter((x) => x.score.description >= 1), 'description');
  const byContent = texts.filter((x) => !used.has(x.c)).sort((a, b) => (b.avgLen * b.distinct * b.fill) - (a.avgLen * a.distinct * a.fill))[0];
  m.description = take((byKw || byContent || { c: -1 }).c);

  const missing = [date < 0 && 'fecha', m.amount < 0 && m.debit < 0 && m.credit < 0 && 'importe'].filter(Boolean);
  let confidence = 'alta';
  if (missing.length) { confidence = 'baja'; notes.unshift(`No encuentro la columna de ${missing.join(' ni de ')}: elígela abajo.`); }
  else if (!chainOk && !(cols[m.amount]?.score.amount >= 1.5 || split?.kw >= 1) ) confidence = 'media';
  else if (m.description < 0) confidence = 'media';
  if (chainOk) notes.push('El saldo cuadra con los importes: columnas confirmadas.');
  return { headerRow, mapping: m, confidence, notes, width };
}

// Firma de un formato de extracto, para recordar los ajustes que el usuario corrige a mano.
export function tableSignature(rows, headerRow, width) {
  const header = headerRow >= 0 ? rows[headerRow] : [];
  const h = header.map((c) => normalize(c).replace(/\d+/g, '#')).join('|');
  return `${width}:${h}`;
}
