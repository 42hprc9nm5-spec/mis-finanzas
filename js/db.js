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

export async function getAll(store) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function get(store, id) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function put(store, obj) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(obj);
  await done(tx);
  return obj;
}

export async function putMany(store, objs) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  const s = tx.objectStore(store);
  for (const o of objs) s.put(o);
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
  const db = await open();
  const tx = db.transaction('transactions', 'readwrite');
  const s = tx.objectStore('transactions');
  const idx = s.index('hash');
  let added = 0;
  const seen = new Set();
  for (const t of list) {
    if (seen.has(t.hash)) continue;
    seen.add(t.hash);
    const req = idx.getKey(t.hash);
    req.onsuccess = () => {
      if (req.result === undefined) { s.add(t); added++; }
    };
  }
  await done(tx);
  return added;
}

export async function exportAll() {
  const out = {};
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

export async function replaceAll(data) {
  const db = await open();
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) {
    const store = tx.objectStore(s);
    store.clear();
    for (const o of data[s] || []) store.put(o);
  }
  await done(tx);
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* no disponible */ }
  return false;
}
