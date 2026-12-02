// Copia de seguridad cifrada: AES-256-GCM con clave derivada de la contraseña (PBKDF2-SHA256).
// Sin la contraseña la copia no se puede leer; si se olvida, no hay forma de recuperarla.

const ITERATIONS = 600000;
const enc = new TextEncoder();

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptJSON(data, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const plain = enc.encode(JSON.stringify(data));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  // btoa con spread falla con buffers grandes: trocear
  const ctBytes = new Uint8Array(ct);
  let bin = '';
  for (let i = 0; i < ctBytes.length; i += 0x8000) bin += String.fromCharCode(...ctBytes.subarray(i, i + 0x8000));
  return JSON.stringify({
    format: 'finanzas-backup', v: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS,
    salt: b64(salt), iv: b64(iv), data: btoa(bin),
  });
}

export async function decryptJSON(text, password) {
  let box;
  try { box = JSON.parse(text); } catch { throw new Error('El archivo no es una copia de seguridad.'); }
  if (box.format !== 'finanzas-backup') throw new Error('El archivo no es una copia de seguridad.');
  const key = await deriveKey(password, unb64(box.salt), box.iterations);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.data));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('Contraseña incorrecta o archivo dañado.');
  }
}
