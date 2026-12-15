// Bloqueo tipo banca: Face ID / Touch ID y, si falla o lo cancelas, código de 6 cifras. Con el bloqueo
// activado TODOS los datos se guardan cifrados (ver db.js). La clave maestra (32 bytes aleatorios) solo se
// guarda envuelta (cifrada) de dos formas:
//  - con el código: PBKDF2-SHA256 (600.000 iteraciones) → AES-GCM;
//  - con Face ID: si el iPhone ofrece la extensión PRF de las llaves de acceso (iOS 18+), con un secreto que
//    solo entrega el llavero tras Face ID; si no, con una clave no exportable del propio navegador, que solo
//    se usa después de que Face ID confirme que eres tú.
// Sin el código y sin tu cara no se puede recuperar la clave: si olvidas el código y quitas la llave de acceso,
// solo queda restaurar una copia de seguridad.

import * as db from './db.js';

const te = new TextEncoder();
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const PIN_ITER = 600000;
export const PIN_LEN = 6;

let cfg = null;
export async function loadLockConfig() { cfg = await db.getCryptoConfig(); return cfg; }
export const lockEnabled = () => !!cfg;
export const lockInfo = () => (cfg ? { bio: cfg.bio?.kind || null, delayMin: cfg.delayMin ?? 1 } : null);

export async function biometricAvailable() {
  try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); }
  catch { return false; }
}

// --- claves

async function keysFromMaster(master) {
  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  const hk = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode(info) });
  return {
    dataKey: await crypto.subtle.deriveKey(hk('mis-finanzas datos v1'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    hashKey: await crypto.subtle.deriveKey(hk('mis-finanzas hash v1'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
  };
}
async function wrap(master, kek) {
  const iv = rand(12);
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kek, master)) };
}
async function unwrap(box, kek) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, kek, unb64(box.ct)));
}
async function pinKek(pin, salt, iterations = PIN_ITER) {
  const base = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function prfKek(secret) {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('mis-finanzas faceid v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// --- Face ID (WebAuthn)

async function assertion(credId, prfSalt) {
  const challenge = rand(32);
  const res = await navigator.credentials.get({ publicKey: {
    challenge, rpId: location.hostname, timeout: 60000, userVerification: 'required',
    allowCredentials: [{ type: 'public-key', id: unb64(credId), transports: ['internal', 'hybrid'] }],
    ...(prfSalt ? { extensions: { prf: { eval: { first: unb64(prfSalt) } } } } : {}),
  } });
  if (!res || b64(res.rawId) !== credId) throw new Error('Llave de acceso distinta.');
  const client = JSON.parse(new TextDecoder().decode(res.response.clientDataJSON));
  if (client.type !== 'webauthn.get' || client.challenge !== b64url(challenge) || client.origin !== location.origin) throw new Error('Respuesta no válida.');
  if (!(new Uint8Array(res.response.authenticatorData)[32] & 0x04)) throw new Error('El iPhone no ha verificado tu identidad.');
  return res.getClientExtensionResults?.().prf?.results?.first || null;
}

async function registerBiometric(master) {
  const prfSalt = b64(rand(32));
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: rand(32),
    rp: { name: 'Mis finanzas', id: location.hostname },
    user: { id: rand(16), name: 'Mis finanzas', displayName: 'Mis finanzas' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
    timeout: 60000, attestation: 'none',
    extensions: { prf: { eval: { first: unb64(prfSalt) } } },
  } });
  const credId = b64(cred.rawId);
  const ext = cred.getClientExtensionResults?.().prf;
  let secret = ext?.results?.first || null;
  if (!secret && ext?.enabled) { try { secret = await assertion(credId, prfSalt); } catch { secret = null; } }
  if (secret) return { kind: 'prf', credId, prfSalt, ...(await wrap(master, await prfKek(secret))) };
  const deviceKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { kind: 'device', credId, deviceKey, ...(await wrap(master, deviceKey)) };
}

// --- activar / desactivar

// Activa bloqueo y cifrado. onStep informa de en qué paso está (Face ID puede pedirse una o dos veces).
export async function enableLock(pin, { useBiometric, delayMin = 1 }) {
  if (!new RegExp(`^\\d{${PIN_LEN}}$`).test(pin)) throw new Error(`El código debe tener ${PIN_LEN} cifras.`);
  const master = rand(32);
  const salt = rand(16);
  const next = { v: 1, delayMin, fails: 0, pin: { salt: b64(salt), iter: PIN_ITER, ...(await wrap(master, await pinKek(pin, salt))) }, bio: null };
  if (useBiometric) next.bio = await registerBiometric(master);
  await db.rekey(await keysFromMaster(master), next);
  cfg = next;
  return next.bio?.kind || null;
}

// Quita el cifrado (los datos se reescriben sin cifrar). Hay que estar desbloqueado.
export async function disableLock() {
  await db.rekey(null, null);
  cfg = null;
}

export async function setDelay(delayMin) {
  cfg.delayMin = delayMin;
  await db.setCryptoConfig(cfg);
}

// --- desbloquear

async function useMaster(master) { db.setKeys(await keysFromMaster(master)); }

export async function unlockWithBiometric() {
  if (!cfg?.bio) return false;
  const secret = await assertion(cfg.bio.credId, cfg.bio.kind === 'prf' ? cfg.bio.prfSalt : null);
  const kek = cfg.bio.kind === 'prf' ? (secret ? await prfKek(secret) : null) : cfg.bio.deviceKey;
  if (!kek) throw new Error('Este iPhone no ha devuelto la clave de Face ID.');
  await useMaster(await unwrap(cfg.bio, kek));
  return true;
}

export async function unlockWithPin(pin) {
  const wait = (cfg.blockedUntil || 0) - Date.now();
  if (wait > 0) throw new Error(`Demasiados intentos. Espera ${Math.ceil(wait / 1000)} s.`);
  let master = null;
  try { master = await unwrap(cfg.pin, await pinKek(pin, unb64(cfg.pin.salt), cfg.pin.iter)); } catch { master = null; }
  cfg.fails = master ? 0 : (cfg.fails || 0) + 1;
  cfg.blockedUntil = cfg.fails >= 5 ? Date.now() + 30000 * 2 ** Math.min(cfg.fails - 5, 8) : 0;
  await db.setCryptoConfig(cfg);
  if (!master) return false;
  await useMaster(master);
  return true;
}

// Comprueba la identidad sin cambiar nada (para desactivar el bloqueo).
export async function confirmIdentity(pin) {
  return pin ? unlockWithPin(pin) : unlockWithBiometric();
}

// --- pantalla de bloqueo

let unlocking = null;

function keypad(onDigit, onDelete, bioButton) {
  const k = (label, fn, cls = '', aria) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `key ${cls}`; b.textContent = label;
    if (aria) b.setAttribute('aria-label', aria);
    b.addEventListener('click', fn);
    return b;
  };
  const grid = document.createElement('div');
  grid.className = 'keypad';
  for (const d of '123456789') grid.append(k(d, () => onDigit(d)));
  grid.append(bioButton || Object.assign(document.createElement('span'), { className: 'key blank' }));
  grid.append(k('0', () => onDigit('0')));
  grid.append(k('⌫', onDelete, 'del', 'Borrar'));
  return grid;
}

// Muestra la pantalla de bloqueo y resuelve cuando se ha desbloqueado (con la clave ya en memoria).
export function showLock() {
  if (!cfg) return Promise.resolve();
  if (unlocking) return unlocking;
  const el = document.getElementById('lock');
  document.body.classList.add('locked');
  el.hidden = false;
  el.replaceChildren();
  unlocking = new Promise((resolve) => {
    let pin = '';
    let busy = false;
    const title = Object.assign(document.createElement('h2'), { textContent: 'Introduce tu código' });
    const dots = Object.assign(document.createElement('div'), { className: 'dots' });
    const msg = Object.assign(document.createElement('p'), { className: 'lock-msg' });
    msg.setAttribute('role', 'status');
    const paint = () => { dots.replaceChildren(...Array.from({ length: PIN_LEN }, (_, i) => Object.assign(document.createElement('span'), { className: i < pin.length ? 'on' : '' }))); };
    const finish = () => {
      el.hidden = true; el.replaceChildren();
      document.body.classList.remove('locked', 'covered');
      unlocking = null;
      resolve();
    };
    const tryBio = async () => {
      if (busy) return;
      busy = true; msg.textContent = '';
      try { if (await unlockWithBiometric()) return finish(); }
      catch (err) {
        if (err.name !== 'NotAllowedError' && err.name !== 'AbortError') msg.textContent = `Face ID no disponible: ${err.message}`;
        else msg.textContent = 'Usa tu código o vuelve a probar con Face ID.';
      } finally { busy = false; }
    };
    const onDigit = async (d) => {
      if (busy || pin.length >= PIN_LEN) return;
      pin += d; paint();
      if (pin.length < PIN_LEN) return;
      busy = true; msg.textContent = 'Comprobando…';
      try {
        if (await unlockWithPin(pin)) return finish();
        msg.textContent = cfg.fails >= 5 ? 'Código incorrecto. Espera antes de volver a intentarlo.' : `Código incorrecto (${cfg.fails} de 5).`;
        dots.classList.add('shake'); setTimeout(() => dots.classList.remove('shake'), 400);
      } catch (err) { msg.textContent = err.message; }
      busy = false; pin = ''; paint();
    };
    let bioBtn = null;
    if (cfg.bio) {
      bioBtn = document.createElement('button');
      bioBtn.type = 'button'; bioBtn.className = 'key bio'; bioBtn.setAttribute('aria-label', 'Desbloquear con Face ID');
      bioBtn.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M9 9v1M15 9v1M12 9v4h-1M9 16c1.8 1.3 4.2 1.3 6 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      bioBtn.addEventListener('click', tryBio);
    }
    const icon = Object.assign(document.createElement('img'), { src: 'icons/icon-192.png', alt: '', width: 64, height: 64 });
    el.append(icon, title, dots, msg, keypad(onDigit, () => { if (!busy) { pin = pin.slice(0, -1); paint(); } }, bioBtn));
    paint();
    if (cfg.bio) tryBio(); // como en la app del banco: primero la cara; si falla, el teclado ya está a la vista
  });
  return unlocking;
}

// Tapa el contenido al salir (la miniatura del selector de apps no muestra importes) y, si has estado fuera
// más del tiempo elegido, borra la clave de la memoria recargando la app: vuelve a pedir Face ID o código.
export function watchVisibility() {
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (!cfg) return;
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      document.body.classList.add('covered');
    } else if (!unlocking) {
      if ((Date.now() - hiddenAt) / 60000 >= (cfg.delayMin ?? 1)) { db.setKeys(null); location.reload(); }
      else document.body.classList.remove('covered');
    }
  });
}
