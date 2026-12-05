// Lógica del plan: simulación de pago de deudas y clasificación de gastos.
// Funciones puras, sin DOM, para poder probarlas.

import { words } from './money.js';

// Simula el pago mes a mes.
// debts: [{ id, name, balance (céntimos), rate (% TIN anual), payment (cuota mensual en céntimos) }]
// extra: céntimos adicionales al mes. strategy: 'avalanche' (mayor interés primero),
// 'snowball' (menor saldo primero) o 'none' (solo cuotas, sin reinvertir las cuotas liberadas).
export function simulatePayoff(debts, extra = 0, strategy = 'avalanche', maxMonths = 600) {
  const ds = debts.filter((d) => d.balance > 0).map((d) => ({ ...d, bal: d.balance, paidOffMonth: null }));
  let totalInterest = 0;
  let month = 0;
  const timeline = [ds.reduce((s, d) => s + d.bal, 0)];
  const order = () => {
    const act = ds.filter((d) => d.bal > 0);
    if (strategy === 'snowball') return act.sort((a, b) => a.bal - b.bal || b.rate - a.rate);
    return act.sort((a, b) => b.rate - a.rate || a.bal - b.bal);
  };
  while (ds.some((d) => d.bal > 0) && month < maxMonths) {
    month++;
    let pool = strategy === 'none' ? 0 : extra;
    for (const d of ds) {
      if (d.bal <= 0) {
        if (strategy !== 'none') pool += d.payment; // la cuota de una deuda ya pagada se reinvierte
        continue;
      }
      const interest = Math.round(d.bal * d.rate / 1200);
      totalInterest += interest;
      const pay = Math.min(d.payment, d.bal + interest);
      d.bal = d.bal + interest - pay;
      if (pay < d.payment && strategy !== 'none') pool += d.payment - pay;
      if (d.payment <= interest && d.bal > 0 && strategy === 'none') {
        // cuota que no cubre intereses: nunca se pagaría
        return { months: Infinity, totalInterest, timeline, payoff: [] };
      }
    }
    for (const d of order()) {
      if (pool <= 0) break;
      const p = Math.min(pool, d.bal);
      d.bal -= p;
      pool -= p;
    }
    for (const d of ds) if (d.bal <= 0 && d.paidOffMonth === null) { d.bal = 0; d.paidOffMonth = month; }
    timeline.push(ds.reduce((s, d) => s + d.bal, 0));
  }
  const done = ds.every((d) => d.bal <= 0);
  return {
    months: done ? month : Infinity,
    totalInterest,
    timeline,
    payoff: ds.map((d) => ({ id: d.id, name: d.name, month: d.paidOffMonth })).sort((a, b) => (a.month ?? 1e9) - (b.month ?? 1e9)),
  };
}

// Gastos "necesarios" frente a "prescindibles" (regla 50/30/20 y detalle de prescindibles).
// Por defecto solo es prescindible lo que encaja con esta lista; lo demás se considera necesario
// (mejor no inflar los prescindibles con categorías dudosas como "Efectivo" o "Comisiones").
// Cada categoría se puede cambiar a mano en Ajustes → Categorías.
const WANTS = ['ocio', 'restaurante', 'restauracion', 'bares', 'cafeteria', 'copas', 'comida rapida', 'viaje', 'vacaciones',
  'hotel', 'alojamiento', 'suscripcion', 'streaming', 'ropa', 'calzado', 'moda', 'complementos', 'compras', 'cine',
  'espectaculo', 'concierto', 'regalo', 'loteria', 'apuesta', 'juego', 'belleza', 'peluqueria', 'estetica', 'tabaco',
  'videojuego', 'hobby', 'aficion', 'gimnasio', 'deporte', 'cultura', 'libreria', 'musica', 'electronica', 'delivery'];

export function defaultNeed(categoryName) {
  const w = ` ${words(categoryName)} `;
  return !WANTS.some((k) => w.includes(` ${k}`));
}
