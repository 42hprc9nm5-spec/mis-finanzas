// Bloqueo de la app con Face ID / Touch ID (WebAuthn con el autenticador del propio iPhone) y código de respaldo.
// Es una pantalla de bloqueo, no un cifrado: impide que quien coja el móvil desbloqueado vea tus finanzas,
// pero los datos siguen en IndexedDB como hasta ahora. La configuración vive en localStorage (no va en las
// copias de seguridad: una credencial de Face ID solo vale en el dispositivo donde se creó).

const KEY = 'bloqueo';
const enc = new TextEncoder();
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function getLock() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function saveLock(cfg) {
  if (cfg) localStorage.setItem(KEY, JSON.stringify(cfg)); else localStorage.removeItem(KEY);
}

export async function biometricAvailable() {
  try {
    return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch { return false; }
}

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 210000 }, key, 256);
  return b64(bits);
}

async function createCredential() {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: rand(32),
    rp: { name: 'Mis finanzas', id: location.hostname },
    user: { id: rand(16), name: 'Bloqueo de Mis finanzas', displayName: 'Bloqueo de Mis finanzas' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
    timeout: 60000, attestation: 'none',
  } });
  return b64(cred.rawId);
}

// Pide Face ID. Devuelve true si el iPhone confirma que eres tú (bandera UV de la respuesta).
export async function verifyBiometric() {
  const cfg = getLock();
  if (!cfg?.credId) return false;
  const challenge = rand(32);
  const res = await navigator.credentials.get({ publicKey: {
    challenge, rpId: location.hostname, timeout: 60000, userVerification: 'required',
    allowCredentials: [{ type: 'public-key', id: unb64(cfg.credId), transports: ['internal'] }],
  } });
  if (!res || b64(res.rawId) !== cfg.credId) return false;
  const client = JSON.parse(new TextDecoder().decode(res.response.clientDataJSON));
  const sent = b64(challenge).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (client.type !== 'webauthn.get' || client.challenge !== sent) return false;
  const flags = new Uint8Array(res.response.authenticatorData)[32];
  return (flags & 0x04) !== 0; // usuario verificado (Face ID / Touch ID / código del iPhone)
}

export async function verifyPin(pin) {
  const cfg = getLock();
  if (!cfg) return false;
  const wait = (cfg.blockedUntil || 0) - Date.now();
  if (wait > 0) throw new Error(`Demasiados intentos. Espera ${Math.ceil(wait / 1000)} s.`);
  const ok = (await hashPin(pin, unb64(cfg.salt))) === cfg.pinHash;
  cfg.fails = ok ? 0 : (cfg.fails || 0) + 1;
  if (cfg.fails >= 5) { cfg.blockedUntil = Date.now() + 30000 * 2 ** Math.min(cfg.fails - 5, 6); }
  saveLock(cfg);
  return ok;
}

// Activa el bloqueo. Con Face ID si el dispositivo lo permite; el código es siempre el respaldo.
export async function enableLock(pin, { useBiometric, delayMin }) {
  const salt = rand(16);
  const cfg = { pinHash: await hashPin(pin, salt), salt: b64(salt), delayMin, credId: null, fails: 0 };
  if (useBiometric) cfg.credId = await createCredential();
  saveLock(cfg);
  return cfg;
}

export function setDelay(delayMin) {
  const cfg = getLock();
  if (cfg) { cfg.delayMin = delayMin; saveLock(cfg); }
}

export function disableLock() { saveLock(null); }

// ------------------------------------------------------------ pantalla de bloqueo

let unlocking = null;

// Muestra la pantalla de bloqueo y resuelve cuando se desbloquea.
export function showLock() {
  if (unlocking) return unlocking;
  const cfg = getLock();
  if (!cfg) return Promise.resolve();
  const el = document.getElementById('lock');
  document.body.classList.add('locked');
  el.hidden = false;
  const msg = el.querySelector('.lock-msg');
  const bioBtn = el.querySelector('.lock-bio');
  const pinForm = el.querySelector('form');
  msg.textContent = '';
  bioBtn.hidden = !cfg.credId;
  pinForm.hidden = !!cfg.credId;
  el.querySelector('.lock-usepin').hidden = !cfg.credId;
  unlocking = new Promise((resolve) => {
    const done = () => {
      el.hidden = true;
      document.body.classList.remove('locked', 'covered');
      bioBtn.onclick = null; pinForm.onsubmit = null;
      unlocking = null;
      resolve();
    };
    const tryBio = async () => {
      msg.textContent = '';
      try { if (await verifyBiometric()) return done(); msg.textContent = 'No se ha podido verificar.'; }
      catch (err) { if (err.name !== 'NotAllowedError' && err.name !== 'AbortError') msg.textContent = `Face ID no disponible: ${err.message}`; }
    };
    bioBtn.onclick = tryBio;
    el.querySelector('.lock-usepin').onclick = () => { pinForm.hidden = false; pinForm.pin.focus(); };
    pinForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        if (await verifyPin(pinForm.pin.value)) { pinForm.reset(); return done(); }
        msg.textContent = 'Código incorrecto.';
      } catch (err) { msg.textContent = err.message; }
      pinForm.reset();
    };
    if (cfg.credId) tryBio(); // iOS puede exigir un toque: si no sale el aviso, queda el botón
  });
  return unlocking;
}

// Tapa el contenido al salir de la app (la miniatura del selector de apps no lo muestra)
// y vuelve a bloquear si has estado fuera más del tiempo elegido.
export function watchVisibility() {
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    const cfg = getLock();
    if (!cfg) return;
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      document.body.classList.add('covered');
    } else {
      const away = (Date.now() - hiddenAt) / 60000;
      if (away >= (cfg.delayMin ?? 1)) showLock(); else if (!unlocking) document.body.classList.remove('covered');
    }
  });
}
