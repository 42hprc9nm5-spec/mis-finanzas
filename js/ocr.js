// Lectura de tiques con OCR en el propio móvil (Tesseract.js, incluido en vendor/).
// La foto y el texto no salen del dispositivo: no hay ninguna llamada a servicios externos.
// La primera vez se descargan ~6 MB desde esta misma web (motor + idioma español) y quedan guardados para usarse sin conexión.

export const OCR_CACHE = 'ocr-v1'; // mismo nombre que en sw.js
const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
export const OCR_FILES = [
  'tesseract.esm.min.js', 'worker.min.js', 'lang/spa.traineddata.gz',
  'core/tesseract-core-relaxedsimd-lstm.wasm.js', 'core/tesseract-core-simd-lstm.wasm.js', 'core/tesseract-core-lstm.wasm.js',
].map((f) => BASE + f);

let workerPromise = null;

async function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import('../vendor/tesseract/tesseract.esm.min.js');
      return Tesseract.createWorker('spa', 1 /* OEM.LSTM_ONLY */, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core/',
        langPath: BASE + 'lang',
        workerBlobURL: false,
        logger: (m) => onProgress && onProgress(m),
      });
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

// Reduce la foto (las del iPhone pasan de 12 MP) y la pasa a escala de grises con más contraste:
// el OCR va más rápido y suele leer mejor el papel térmico.
export async function prepareImage(file, maxSide = 1800) {
  const bmp = await loadBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), hgt = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = hgt;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, hgt);
  if (bmp.close) bmp.close();
  const img = ctx.getImageData(0, 0, w, hgt);
  const d = img.data;
  // Escala de grises + estiramiento de contraste (percentiles 2 % y 98 %).
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = g; hist[g]++; }
  const n = w * hgt; let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.02) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const g = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span)); d[i] = d[i + 1] = d[i + 2] = g; }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// Miniatura JPEG para guardar junto al movimiento (unos 100-200 KB).
export async function thumbnail(file, maxSide = 1200, quality = 0.6) {
  const bmp = await loadBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  if (bmp.close) bmp.close();
  return canvas.toDataURL('image/jpeg', quality);
}

async function loadBitmap(file) {
  // createImageBitmap respeta la orientación EXIF en Safari moderno; si falla, usamos <img>.
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* sigue */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

// Devuelve { text, confidence } (confianza media 0-100 según Tesseract).
export async function recognize(file, onProgress) {
  const worker = await getWorker(onProgress);
  const canvas = await prepareImage(file);
  const { data } = await worker.recognize(canvas);
  return { text: data.text || '', confidence: data.confidence ?? null };
}

// ¿Están ya guardados los archivos del OCR para usarlos sin conexión?
export async function ocrCached() {
  if (!('caches' in window)) return false;
  const c = await caches.open(OCR_CACHE);
  if (!(await c.match(BASE + 'lang/spa.traineddata.gz')) || !(await c.match(BASE + 'worker.min.js'))) return false;
  // Cada iPhone usa solo una de las tres variantes del motor: basta con que esté una.
  for (const f of OCR_FILES.filter((u) => u.includes('/core/'))) if (await c.match(f)) return true;
  return false;
}

// Prepara el OCR: arranca el motor, que descarga lo que necesita este móvil (unos 6 MB).
// El service worker guarda esas descargas en la caché OCR_CACHE para que luego funcione sin conexión.
export async function prefetchOCR(onProgress) {
  await getWorker(onProgress);
}
