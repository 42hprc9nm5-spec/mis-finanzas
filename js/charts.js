// Gráficos SVG sin dependencias externas (la CSP de la app no permite cargar librerías de fuera).
// Colores por rol (variables CSS --s1, --s2, --s3); el texto nunca usa el color de la serie.

const NS = 'http://www.w3.org/2000/svg';

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// Barra con 4px redondeados en el extremo de datos y cuadrada en la base.
function columnPath(x, y0, w, h) {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  const top = y0 - h;
  return `M${x},${y0} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${y0} Z`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

let hidden = false;
export function setPrivacy(v) { hidden = !!v; }

const compact = (euros) => {
  if (hidden) return '***';
  const a = Math.abs(euros);
  if (a >= 1e6) return `${(euros / 1e6).toLocaleString('es-ES', { maximumFractionDigits: 1 })} M`;
  if (a >= 10000) return `${Math.round(euros / 1000).toLocaleString('es-ES')} mil`;
  return Math.round(euros).toLocaleString('es-ES');
};

// --- Tooltip compartido: hover en escritorio, toque en el móvil -------------------------
let tip;
function ensureTip() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'viz-tip';
  tip.hidden = true;
  document.body.append(tip);
  const show = (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.getAttribute('data-tip');
    tip.hidden = false;
    const x = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, e.clientX - tip.offsetWidth / 2));
    const y = Math.max(8, e.clientY - tip.offsetHeight - 14);
    tip.style.left = `${x}px`;
    tip.style.top = `${y + window.scrollY}px`;
  };
  document.addEventListener('pointermove', show);
  document.addEventListener('pointerdown', show);
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
  return tip;
}

export function legend(items) {
  const el = document.createElement('div');
  el.className = 'viz-legend';
  for (const it of items) {
    const sw = document.createElement('span');
    sw.className = 'sw';
    sw.style.background = `var(${it.color})`;
    const lab = document.createElement('span');
    lab.textContent = it.label;
    const wrap = document.createElement('span');
    wrap.append(sw, lab);
    el.append(wrap);
  }
  return el;
}

// Columnas agrupadas (p. ej. ingresos y gastos por mes). values en euros.
// data: [{ label, values: [n, n] }], series: [{ label, color: '--s1' }]
export function groupedColumns(data, series, { height = 190, fmt = (v) => v } = {}) {
  ensureTip();
  const W = 360, H = height, padL = 40, padB = 22, padT = 8;
  const plotW = W - padL - 4, plotH = H - padB - padT;
  const max = niceMax(Math.max(0, ...data.flatMap((d) => d.values)));
  const band = plotW / Math.max(1, data.length);
  const gap = 2;
  const barW = Math.min(24, (band * 0.75 - gap * (series.length - 1)) / series.length);
  const groupW = barW * series.length + gap * (series.length - 1);
  const y0 = padT + plotH;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'viz', role: 'img' });
  for (const f of [0, 0.5, 1]) {
    const y = y0 - plotH * f;
    svg.append(s('line', { x1: padL, x2: W - 4, y1: y, y2: y, class: 'grid' }),
      s('text', { x: padL - 6, y: y + 4, 'text-anchor': 'end', class: 'axis' }, compact(max * f)));
  }
  data.forEach((d, i) => {
    const gx = padL + band * i + (band - groupW) / 2;
    d.values.forEach((v, j) => {
      const h = (Math.max(0, v) / max) * plotH;
      const x = gx + j * (barW + gap);
      const tipText = `${d.label} · ${series[j].label}: ${fmt(v)}`;
      // Zona de toque más grande que la barra
      svg.append(s('rect', { x: x - 1, y: padT, width: barW + 2, height: plotH, fill: 'transparent', 'data-tip': tipText }));
      if (h > 0) svg.append(s('path', { d: columnPath(x, y0, barW, h), fill: `var(${series[j].color})`, 'data-tip': tipText }));
    });
    const showLabel = data.length <= 6 || i % 2 === (data.length - 1) % 2;
    if (showLabel) svg.append(s('text', { x: padL + band * i + band / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis' }, d.label));
  });
  return svg;
}

// Barra horizontal apilada al 100 % (reparto de un total). segments: [{ label, value, color }]
export function stackedBar(segments, { fmt = (v) => v } = {}) {
  ensureTip();
  const W = 360, H = 22;
  const total = segments.reduce((a, x) => a + Math.max(0, x.value), 0) || 1;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'viz', role: 'img' });
  let x = 0;
  const parts = segments.filter((x) => x.value > 0);
  parts.forEach((seg, i) => {
    const w = (seg.value / total) * W - (i < parts.length - 1 ? 2 : 0);
    const pct = Math.round((seg.value / total) * 100);
    svg.append(s('rect', { x, y: 0, width: Math.max(0, w), height: H, rx: 4, fill: `var(${seg.color})`, 'data-tip': `${seg.label}: ${fmt(seg.value)} (${pct} %)` }));
    x += w + 2;
  });
  return svg;
}

// Línea única (p. ej. evolución de la deuda). points: [{ label, value }] en euros.
export function lineChart(points, { height = 170, fmt = (v) => v, color = '--s1' } = {}) {
  ensureTip();
  const W = 360, H = height, padL = 44, padB = 22, padT = 10, padR = 10;
  const plotW = W - padL - padR, plotH = H - padB - padT;
  const max = niceMax(Math.max(0, ...points.map((p) => p.value)));
  const n = Math.max(1, points.length - 1);
  const X = (i) => padL + (plotW * i) / n;
  const Y = (v) => padT + plotH - (Math.max(0, v) / max) * plotH;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'viz', role: 'img' });
  for (const f of [0, 0.5, 1]) {
    const y = padT + plotH - plotH * f;
    svg.append(s('line', { x1: padL, x2: W - padR, y1: y, y2: y, class: 'grid' }),
      s('text', { x: padL - 6, y: y + 4, 'text-anchor': 'end', class: 'axis' }, compact(max * f)));
  }
  if (!points.length) return svg;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.value).toFixed(1)}`).join(' ');
  svg.append(s('path', { d: `${d} L${X(points.length - 1)},${padT + plotH} L${X(0)},${padT + plotH} Z`, fill: `var(${color})`, opacity: 0.1 }));
  svg.append(s('path', { d, fill: 'none', stroke: `var(${color})`, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  const step = Math.max(1, Math.ceil(points.length / 6));
  points.forEach((p, i) => {
    const bw = plotW / points.length;
    svg.append(s('rect', { x: X(i) - bw / 2, y: padT, width: bw, height: plotH, fill: 'transparent', 'data-tip': `${p.label}: ${fmt(p.value)}` }));
    if (i % step === 0 || i === points.length - 1) {
      svg.append(s('text', { x: X(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle', class: 'axis' }, p.label));
    }
  });
  const last = points.length - 1;
  svg.append(s('circle', { cx: X(0), cy: Y(points[0].value), r: 4, fill: `var(${color})`, class: 'ring' }));
  svg.append(s('circle', { cx: X(last), cy: Y(points[last].value), r: 4, fill: `var(${color})`, class: 'ring' }));
  return svg;
}

// Donut de proporción simple (p. ej. tasa de ahorro). value entre 0 y 1.
export function ring(value, { color = '--s1', size = 76 } = {}) {
  const r = 30, c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return s('svg', { viewBox: '0 0 76 76', width: size, height: size, class: 'viz ringchart', role: 'img' },
    s('circle', { cx: 38, cy: 38, r, fill: 'none', class: 'track', 'stroke-width': 8 }),
    v <= 0 ? null : s('circle', { cx: 38, cy: 38, r, fill: 'none', stroke: `var(${color})`, 'stroke-width': 8, 'stroke-linecap': 'round',
      'stroke-dasharray': `${(c * v).toFixed(1)} ${c.toFixed(1)}`, transform: 'rotate(-90 38 38)' }));
}

// Donut de reparto (p. ej. gasto por familia). segments: [{ label, value, color }]; value en céntimos o euros
// (solo importa la proporción). center/sub: texto en el centro. Toca un sector para ver su importe.
export function donut(segments, { fmt = (v) => v, center = '', sub = '', size = 180 } = {}) {
  ensureTip();
  const parts = segments.filter((x) => x.value > 0);
  const total = parts.reduce((a, x) => a + x.value, 0);
  const R = 70, W = 18, C = 2 * Math.PI * R, GAP = parts.length > 1 ? 2 : 0;
  const svg = s('svg', { viewBox: '0 0 180 180', width: size, height: size, class: 'viz donut', role: 'img' },
    s('circle', { cx: 90, cy: 90, r: R, fill: 'none', class: 'track', 'stroke-width': W }));
  let acc = 0;
  for (const seg of parts) {
    const len = (seg.value / total) * C;
    const pct = Math.round((seg.value / total) * 100);
    svg.append(s('circle', { cx: 90, cy: 90, r: R, fill: 'none', stroke: `var(${seg.color})`, 'stroke-width': W,
      'stroke-dasharray': `${Math.max(0.5, len - GAP).toFixed(2)} ${C.toFixed(2)}`, 'stroke-dashoffset': (-acc).toFixed(2),
      transform: 'rotate(-90 90 90)', 'data-tip': `${seg.label}: ${fmt(seg.value)} (${pct} %)` }));
    acc += len;
  }
  svg.append(s('text', { x: 90, y: sub ? 92 : 96, 'text-anchor': 'middle', class: 'donut-center' }, hidden ? '***' : center));
  if (sub) svg.append(s('text', { x: 90, y: 110, 'text-anchor': 'middle', class: 'axis' }, sub));
  return svg;
}
