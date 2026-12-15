// Almacenamiento local en IndexedDB. Nada sale del dispositivo.

const DB_NAME = 'finanzas';
// v2: añade familias de categorías y bienes (propiedades y planes de pensiones).
// onupgradeneeded solo crea los almacenes que faltan: los datos existentes no se tocan.
// v3: añade 'receipts' (fotos de tiques, como JPEG en data URL, enlazadas a un movimiento por txId).
const VERSION = 3;
export const STORES = ['accounts', 'transactions', 'categories', 'rules', 'loans', 'meta', 'families', 'assets', 'receipts'];

let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) {
          const store = db.createObjectStore(s, { keyPath: 'id' });
          if (s === 'transactions') {
            store.createIndex('hash', 'hash', { unique: true });
            store.createIndex('accountId', 'accountId');
          }
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Si otra pestaña abre una versión más nueva, cerramos para no bloquear su actualización.
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Cierra las otras pestañas de la app para actualizarla.'));
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Operación cancelada'));
  });
}

// ------------------------------------------------------------ cifrado en reposo
// Con el bloqueo activado, cada registro se guarda cifrado con AES-256-GCM: en IndexedDB solo quedan
// { id, __e, iv, ct } (y en movimientos, un HMAC del hash para detectar duplicados sin revelar nada).
// La clave vive solo en memoria tras desbloquear; el registro meta 'crypto' (claves envueltas) va sin cifrar.

let dataKey = null;   // CryptoKey AES-GCM
let hashKey = null;   // CryptoKey HMAC-SHA256
const PLAIN_META = 'crypto';
const te = new TextEncoder();
const td = new TextDecoder();

export function setKeys(keys) { dataKey = keys?.dataKey || null; hashKey = keys?.hashKey || null; }
export const isEncrypting = () => !!dataKey;

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function seal(store, obj) {
  if (!dataKey || (store === 'meta' && obj.id === PLAIN_META)) return obj;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dataKey, te.encode(JSON.stringify(obj)));
  const rec = { id: obj.id, __e: 1, iv, ct };
  if (store === 'transactions' && obj.hash) rec.hash = toHex(await crypto.subtle.sign('HMAC', hashKey, te.encode(obj.hash)));
  return rec;
}

async function unseal(rec) {
  if (!rec || !rec.__e) return rec;
  if (!dataKey) throw new Error('Los datos están cifrados: desbloquea la app.');
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, dataKey, rec.ct)));
}

async function rawGetAll(store) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAll(store) {
  const out = [];
  for (const r of await rawGetAll(store)) out.push(await unseal(r));
  return out;
}

async function rawGet(store, id) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function get(store, id) { return unseal(await rawGet(store, id)); }

// Configuración de claves (sin cifrar, nunca va en las copias).
export const getCryptoConfig = async () => (await rawGet('meta', PLAIN_META))?.value || null;
export async function setCryptoConfig(value) {
  const db = await open();
  const tx = db.transaction('meta', 'readwrite');
  if (value) tx.objectStore('meta').put({ id: PLAIN_META, value }); else tx.objectStore('meta').delete(PLAIN_META);
  await done(tx);
}

// Importante: se cifra ANTES de abrir la transacción (una transacción de IndexedDB se cierra sola si se espera a otra cosa).
export async function put(store, obj) {
  const rec = await seal(store, obj);
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(rec);
  await done(tx);
  return obj;
}

export async function putMany(store, objs) {
  const recs = [];
  for (const o of objs) recs.push(await seal(store, o));
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  const s = tx.objectStore(store);
  for (const r of recs) s.put(r);
  await done(tx);
}

export async function remove(store, id) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  await done(tx);
}

// Inserta movimientos ignorando los que ya existen (mismo hash). Devuelve cuántos se añadieron.
export async function addTransactionsDedup(list) {
  const recs = [];
  const seen = new Set();
  for (const t of list) {
    if (seen.has(t.hash)) continue;
    seen.add(t.hash);
    recs.push(await seal('transactions', t));
  }
  const db = await open();
  const tx = db.transaction('transactions', 'readwrite');
  const s = tx.objectStore('transactions');
  const idx = s.index('hash');
  let added = 0;
  for (const r of recs) {
    const req = idx.getKey(r.hash);
    req.onsuccess = () => {
      if (req.result === undefined) { s.add(r); added++; }
    };
  }
  await done(tx);
  return added;
}

// Datos descifrados de toda la app, sin la configuración de claves (que es de este dispositivo).
export async function exportAll() {
  const out = {};
  for (const s of STORES) out[s] = await getAll(s);
  out.meta = out.meta.filter((m) => m.id !== PLAIN_META);
  return out;
}

// Sustituye todo en una sola transacción. Conserva (o cambia) la configuración de claves.
export async function replaceAll(data, cryptoValue) {
  const keep = cryptoValue === undefined ? await getCryptoConfig() : cryptoValue;
  const sealed = {};
  for (const s of STORES) {
    sealed[s] = [];
    for (const o of data[s] || []) if (!(s === 'meta' && o.id === PLAIN_META)) sealed[s].push(await seal(s, o));
  }
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) {
    const store = tx.objectStore(s);
    store.clear();
    for (const o of sealed[s]) store.put(o);
  }
  if (keep) tx.objectStore('meta').put({ id: PLAIN_META, value: keep });
  await done(tx);
}

// Activa, cambia o quita el cifrado de todo lo guardado (atómico: o se hace entero o no se hace).
export async function rekey(newKeys, cryptoValue) {
  const data = await exportAll();      // descifra con las claves actuales
  const old = { dataKey, hashKey };
  setKeys(newKeys);
  try { await replaceAll(data, cryptoValue); }
  catch (err) { setKeys(old); throw err; }
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* no disponible */ }
  return false;
}
