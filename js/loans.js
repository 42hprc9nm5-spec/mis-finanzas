// Cuadro de amortización por el sistema francés (cuota constante), el habitual en
// préstamos e hipotecas en España. Admite revisiones de tipo (hipotecas variables):
// en cada revisión se recalcula la cuota con el capital pendiente y los meses restantes.
//
// Limitación conocida: el banco puede calcular intereses por días reales (base 360/365)
// y redondear distinto, así que el capital pendiente es una estimación de unos pocos euros.

import { addMonths } from './money.js';

function payment(balance, monthlyRate, months) {
  if (months <= 0) return balance;
  if (monthlyRate === 0) return Math.ceil(balance / months);
  return Math.round(balance * monthlyRate / (1 - Math.pow(1 + monthlyRate, -months)));
}

// loan: { principal (céntimos), annualRate (% nominal anual), termMonths, firstPaymentDate 'YYYY-MM-DD',
//         revisions: [{ fromPayment (nº de cuota, 1 = primera), annualRate }],
//         extraPayments: [{ date, amount (céntimos) }]  // amortizaciones anticipadas, reducen plazo }
export function schedule(loan) {
  const n = Math.max(0, Math.floor(loan.termMonths || 0));
  let balance = Math.max(0, Math.round(loan.principal || 0));
  const revisions = [...(loan.revisions || [])].sort((a, b) => a.fromPayment - b.fromPayment);
  const extras = [...(loan.extraPayments || [])].sort((a, b) => a.date.localeCompare(b.date));
  let rate = (loan.annualRate || 0) / 1200;
  let quota = payment(balance, rate, n);
  let extraIdx = 0;
  const rows = [];
  for (let k = 1; k <= n && balance > 0; k++) {
    const date = addMonths(loan.firstPaymentDate, k - 1);
    // Amortizaciones anticipadas anteriores a esta cuota: reducen capital y mantienen cuota (reducen plazo).
    while (extraIdx < extras.length && extras[extraIdx].date < date) {
      balance = Math.max(0, balance - Math.round(extras[extraIdx].amount));
      extraIdx++;
    }
    if (balance === 0) break;
    const rev = revisions.find((r) => r.fromPayment === k);
    if (rev) {
      rate = (rev.annualRate || 0) / 1200;
      quota = payment(balance, rate, n - k + 1);
    }
    const interest = Math.round(balance * rate);
    let principalPart = quota - interest;
    if (k === n || principalPart >= balance) principalPart = balance;
    if (principalPart < 0) principalPart = 0; // cuota menor que intereses: no debería ocurrir con datos válidos
    balance -= principalPart;
    rows.push({ n: k, date, payment: interest + principalPart, interest, principal: principalPart, balance, rate: Math.round(rate * 1200 * 1e6) / 1e6 });
  }
  return rows;
}

// Capital pendiente a una fecha (incluye las cuotas con fecha <= dateISO).
export function pendingAt(loan, dateISO) {
  const rows = schedule(loan);
  let pending = Math.round(loan.principal || 0);
  for (const r of rows) {
    if (r.date <= dateISO) pending = r.balance; else break;
  }
  // schedule() aplica cada amortización anticipada justo antes de la primera cuota con fecha posterior.
  // Las hechas desde la última cuota pagada (incluido ese mismo día) hasta la fecha aún no están restadas.
  const lastPaid = rows.filter((r) => r.date <= dateISO).pop();
  for (const e of loan.extraPayments || []) {
    if (e.date <= dateISO && (!lastPaid || e.date >= lastPaid.date)) {
      pending = Math.max(0, pending - Math.round(e.amount));
    }
  }
  return pending;
}

export function summary(loan, dateISO) {
  const rows = schedule(loan);
  const paid = rows.filter((r) => r.date <= dateISO);
  const next = rows.find((r) => r.date > dateISO) || null;
  return {
    pending: pendingAt(loan, dateISO),
    paidCount: paid.length,
    totalCount: rows.length,
    interestPaid: paid.reduce((s, r) => s + r.interest, 0),
    interestTotal: rows.reduce((s, r) => s + r.interest, 0),
    next,
    endDate: rows.length ? rows[rows.length - 1].date : null,
  };
}
