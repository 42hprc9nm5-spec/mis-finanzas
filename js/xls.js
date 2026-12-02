// Lector mínimo de Excel antiguo (.xls, BIFF8 dentro de un contenedor OLE2/CFB).
// Es el formato en que ING España exporta los movimientos. Solo lee la primera hoja y
// devuelve texto y números (las fechas llegan como número de serie de Excel).
// Sin dependencias externas, para no meter código de terceros en una app con datos bancarios.

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function readCFB(buffer) {
  const view = new DataView(buffer);
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const bytes = new Uint8Array(buffer);
  if (!sig.every((b, i) => bytes[i] === b)) throw new Error('No es un archivo .xls válido.');
  const sectorSize = 1 << view.getUint16(0x1e, true);
  const miniSectorSize = 1 << view.getUint16(0x20, true);
  const firstDirSector = view.getUint32(0x30, true);
  const miniCutoff = view.getUint32(0x38, true);
  const firstMiniFat = view.getUint32(0x3c, true);
  let difatSector = view.getUint32(0x44, true);
  const numDifat = view.getUint32(0x48, true);

  const sectorOffset = (id) => (id + 1) * sectorSize;

  // Sectores que contienen la FAT
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const s = view.getUint32(0x4c + i * 4, true);
    if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
  }
  for (let n = 0; n < numDifat && difatSector !== ENDOFCHAIN && difatSector !== FREESECT; n++) {
    const off = sectorOffset(difatSector);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const s = view.getUint32(off + i * 4, true);
      if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
    }
    difatSector = view.getUint32(off + per * 4, true);
  }
  const fat = [];
  for (const s of fatSectors) {
    const off = sectorOffset(s);
    if (off + sectorSize > buffer.byteLength) break;
    for (let i = 0; i < sectorSize / 4; i++) fat.push(view.getUint32(off + i * 4, true));
  }

  const chain = (start, table) => {
    const out = [];
    const seen = new Set();
    for (let s = start; s !== ENDOFCHAIN && s !== FREESECT && s < table.length; s = table[s]) {
      if (seen.has(s)) throw new Error('Archivo .xls dañado (cadena circular).');
      seen.add(s);
      out.push(s);
    }
    return out;
  };

  const readStream = (start, size) => {
    const out = new Uint8Array(size);
    let pos = 0;
    for (const s of chain(start, fat)) {
      const off = sectorOffset(s);
      const n = Math.min(sectorSize, size - pos);
      out.set(bytes.subarray(off, off + n), pos);
      pos += n;
      if (pos >= size) break;
    }
    return out;
  };

  // Directorio
  const dirSectors = chain(firstDirSector, fat);
  const entries = [];
  for (const s of dirSectors) {
    const off = sectorOffset(s);
    for (let e = 0; e < sectorSize / 128; e++) {
      const p = off + e * 128;
      const nameLen = view.getUint16(p + 0x40, true);
      let name = '';
      for (let i = 0; i < Math.max(0, nameLen / 2 - 1); i++) name += String.fromCharCode(view.getUint16(p + i * 2, true));
      entries.push({ name, type: view.getUint8(p + 0x42), start: view.getUint32(p + 0x74, true), size: view.getUint32(p + 0x78, true) });
    }
  }
  const root = entries.find((e) => e.type === 5);

  let miniFat = null, miniStream = null;
  const getMini = () => {
    if (!miniFat) {
      miniFat = [];
      for (const s of chain(firstMiniFat, fat)) {
        const off = sectorOffset(s);
        for (let i = 0; i < sectorSize / 4; i++) miniFat.push(view.getUint32(off + i * 4, true));
      }
      miniStream = readStream(root.start, root.size);
    }
  };

  return {
    read(name) {
      const e = entries.find((x) => x.type === 2 && x.name.toLowerCase() === name.toLowerCase());
      if (!e) return null;
      if (e.size >= miniCutoff) return readStream(e.start, e.size);
      getMini();
      const out = new Uint8Array(e.size);
      let pos = 0;
      for (const s of chain(e.start, miniFat)) {
        const off = s * miniSectorSize;
        const n = Math.min(miniSectorSize, e.size - pos);
        out.set(miniStream.subarray(off, off + n), pos);
        pos += n;
        if (pos >= e.size) break;
      }
      return out;
    },
  };
}

function* records(data, start = 0) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let p = start;
  while (p + 4 <= data.length) {
    const type = view.getUint16(p, true);
    const len = view.getUint16(p + 2, true);
    yield { type, offset: p + 4, len, view };
    p += 4 + len;
  }
}

function rkValue(rk) {
  let v;
  if (rk & 0x02) v = rk >> 2; // entero con signo de 30 bits
  else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(0, 0, true);
    buf.setUint32(4, rk & 0xfffffffc, true);
    v = buf.getFloat64(0, true);
  }
  return rk & 0x01 ? v / 100 : v;
}

function decodeChars(bytes, start, count, high) {
  let s = '';
  if (high) for (let i = 0; i < count; i++) s += String.fromCharCode(bytes[start + i * 2] | (bytes[start + i * 2 + 1] << 8));
  else for (let i = 0; i < count; i++) s += String.fromCharCode(bytes[start + i]);
  return s;
}

// Tabla de cadenas compartidas (SST) más sus registros CONTINUE.
function parseSST(chunks) {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const buf = new Uint8Array(total);
  const boundaries = [];
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; boundaries.push(o); }
  const dv = new DataView(buf.buffer);
  const nextBoundary = (p) => boundaries.find((b) => b > p) ?? total;
  const unique = dv.getUint32(4, true);
  const strings = [];
  let p = 8;
  for (let i = 0; i < unique && p < total; i++) {
    const cch = dv.getUint16(p, true);
    let flags = buf[p + 2];
    p += 3;
    let runs = 0, ext = 0;
    if (flags & 0x08) { runs = dv.getUint16(p, true); p += 2; }
    if (flags & 0x04) { ext = dv.getUint32(p, true); p += 4; }
    let s = '';
    let remaining = cch;
    while (remaining > 0) {
      const high = flags & 0x01;
      const avail = nextBoundary(p) - p;
      const n = Math.min(remaining, high ? Math.floor(avail / 2) : avail);
      s += decodeChars(buf, p, n, high);
      p += n * (high ? 2 : 1);
      remaining -= n;
      if (remaining > 0) { flags = buf[p]; p += 1; } // nuevo CONTINUE: byte de opciones
    }
    p += runs * 4 + ext;
    strings.push(s);
  }
  return strings;
}

export function readXLS(arrayBuffer) {
  const cfb = readCFB(arrayBuffer);
  const wb = cfb.read('Workbook') || cfb.read('Book');
  if (!wb) throw new Error('El .xls no contiene un libro de Excel.');

  let sst = [];
  const sheets = [];
  const sstChunks = [];
  let inSST = false;
  for (const r of records(wb)) {
    if (r.type === 0x000a) break; // EOF de la parte global
    if (r.type === 0x00fc) { inSST = true; sstChunks.push(wb.subarray(r.offset, r.offset + r.len)); continue; }
    if (r.type === 0x003c && inSST) { sstChunks.push(wb.subarray(r.offset, r.offset + r.len)); continue; }
    inSST = false;
    if (r.type === 0x0085) {
      sheets.push({ pos: r.view.getUint32(r.offset, true), kind: r.view.getUint8(r.offset + 5) });
    }
  }
  if (sstChunks.length) sst = parseSST(sstChunks);
  const sheet = sheets.find((s) => s.kind === 0) || sheets[0];
  if (!sheet) throw new Error('El .xls no tiene hojas.');

  const grid = [];
  const set = (row, col, val) => { (grid[row] ||= [])[col] = val; };
  let pendingFormula = null;
  let first = true;
  for (const r of records(wb, sheet.pos)) {
    const v = r.view, o = r.offset;
    if (first) { first = false; if (r.type !== 0x0809) throw new Error('Hoja .xls no válida.'); continue; }
    if (r.type === 0x000a) break;
    switch (r.type) {
      case 0x00fd: set(v.getUint16(o, true), v.getUint16(o + 2, true), sst[v.getUint32(o + 6, true)] ?? ''); break; // LABELSST
      case 0x0203: set(v.getUint16(o, true), v.getUint16(o + 2, true), v.getFloat64(o + 6, true)); break; // NUMBER
      case 0x027e: set(v.getUint16(o, true), v.getUint16(o + 2, true), rkValue(v.getInt32(o + 6, true))); break; // RK
      case 0x00bd: { // MULRK
        const row = v.getUint16(o, true);
        const colFirst = v.getUint16(o + 2, true);
        const n = (r.len - 6) / 6;
        for (let i = 0; i < n; i++) set(row, colFirst + i, rkValue(v.getInt32(o + 4 + i * 6 + 2, true)));
        break;
      }
      case 0x0204: { // LABEL
        const cch = v.getUint16(o + 6, true);
        const high = v.getUint8(o + 8) & 1;
        const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        set(v.getUint16(o, true), v.getUint16(o + 2, true), decodeChars(bytes, o + 9, cch, high));
        break;
      }
      case 0x0006: { // FORMULA: resultado en caché
        const row = v.getUint16(o, true), col = v.getUint16(o + 2, true);
        if (v.getUint16(o + 12, true) === 0xffff) {
          if (v.getUint8(o + 6) === 0) pendingFormula = { row, col }; // el texto llega en el registro STRING
        } else set(row, col, v.getFloat64(o + 6, true));
        break;
      }
      case 0x0207: { // STRING (resultado de fórmula de texto)
        if (pendingFormula) {
          const cch = v.getUint16(o, true);
          const high = v.getUint8(o + 2) & 1;
          const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
          set(pendingFormula.row, pendingFormula.col, decodeChars(bytes, o + 3, cch, high));
          pendingFormula = null;
        }
        break;
      }
      default: break;
    }
  }
  const rows = [];
  for (const row of grid) {
    if (!row) continue;
    const out = Array.from(row, (x) => (x === undefined ? '' : typeof x === 'string' ? x.trim() : x));
    if (out.some((x) => x !== '')) rows.push(out);
  }
  return rows;
}
