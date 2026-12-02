// Pruebas de la lógica pura. Ejecutar: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, parseDate, addMonths, matchesPattern } from '../js/money.js';
import { schedule, pendingAt, summary } from '../js/loans.js';
import { parseCSV } from '../js/parse.js';

test('parseAmount', () => {
  assert.equal(parseAmount('1.234,56'), 123456);
  assert.equal(parseAmount('-12,5'), -1250);
  assert.equal(parseAmount('1234.56'), 123456);
  assert.equal(parseAmount('1,234.56'), 123456);
  assert.equal(parseAmount('12,00 €'), 1200);
  assert.equal(parseAmount('1.234'), 123400);
  assert.equal(parseAmount('25-'), -2500);
  assert.equal(parseAmount(-15.3), -1530);
  assert.equal(parseAmount(0.1 + 0.2), 30);
  assert.equal(parseAmount('1,005'), 101);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('1,2,3'), null);
});

test('parseDate', () => {
  assert.equal(parseDate('02/12/2026'), '2026-12-02');
  assert.equal(parseDate('2-1-26'), '2026-01-02');
  assert.equal(parseDate('2026-12-02'), '2026-12-02');
  assert.equal(parseDate(46358), '2026-12-02'); // serie Excel
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseDate('hola'), null);
});

test('addMonths ajusta fin de mes', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-11-15', 2), '2027-01-15');
});

test('matchesPattern usa palabras completas', () => {
  assert.ok(matchesPattern('COMPRA EN MERCADONA, CON LA TARJETA', 'mercadona'));
  assert.ok(!matchesPattern('Pago diario', 'dia'));
  assert.ok(matchesPattern('Recibo Préstamo personal', 'prestamo'));
  assert.ok(matchesPattern('AMAZON PRIME ES', 'amazon prime'));
});

test('cuadro francés: 100.000 € al 3 % a 30 años', () => {
  const loan = { principal: 10000000, annualRate: 3, termMonths: 360, firstPaymentDate: '2026-01-01' };
  const rows = schedule(loan);
  assert.equal(rows.length, 360);
  assert.equal(rows[0].payment, 42160); // cuota de referencia: 421,60 €
  assert.equal(rows[0].interest, 25000);
  assert.equal(rows.at(-1).balance, 0);
  const totalPrincipal = rows.reduce((s, r) => s + r.principal, 0);
  assert.equal(totalPrincipal, 10000000);
  assert.ok(Math.abs(rows.at(-1).payment - 42160) < 500, 'la última cuota absorbe el redondeo acumulado (unos euros)');
});

test('préstamo sin intereses', () => {
  const rows = schedule({ principal: 100000, annualRate: 0, termMonths: 3, firstPaymentDate: '2026-01-10' });
  assert.deepEqual(rows.map((r) => r.principal), [33334, 33334, 33332]);
  assert.equal(rows.at(-1).balance, 0);
});

test('pendiente a una fecha', () => {
  const loan = { principal: 10000000, annualRate: 3, termMonths: 360, firstPaymentDate: '2026-01-01' };
  assert.equal(pendingAt(loan, '2025-12-31'), 10000000);
  assert.equal(pendingAt(loan, '2026-01-01'), 10000000 - (42160 - 25000));
  assert.equal(summary(loan, '2026-06-15').paidCount, 6);
});

test('revisión de tipo recalcula cuota', () => {
  const base = { principal: 10000000, annualRate: 3, termMonths: 360, firstPaymentDate: '2026-01-01' };
  const rows = schedule({ ...base, revisions: [{ fromPayment: 13, annualRate: 4 }] });
  assert.equal(rows.length, 360);
  assert.ok(rows[12].payment > rows[11].payment);
  assert.equal(rows.at(-1).balance, 0);
});

test('amortización anticipada reduce plazo', () => {
  const base = { principal: 10000000, annualRate: 3, termMonths: 360, firstPaymentDate: '2026-01-01' };
  const loan = { ...base, extraPayments: [{ date: '2026-03-15', amount: 2000000 }] };
  const rows = schedule(loan);
  assert.ok(rows.length < 360);
  assert.equal(rows.at(-1).balance, 0);
  const before = pendingAt(base, '2026-03-20');
  assert.equal(pendingAt(loan, '2026-03-20'), before - 2000000);
  // tras la siguiente cuota, la amortización ya está incluida en el cuadro
  assert.ok(pendingAt(loan, '2026-04-01') < before - 2000000);
});

test('CSV con punto y coma, comillas y BOM retirado', () => {
  const rows = parseCSV('Fecha;Concepto;Importe\n01/12/2026;"Compra; con punto y coma";-12,50\n\n02/12/2026;Nómina;1.500,00\n');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], ['01/12/2026', 'Compra; con punto y coma', '-12,50']);
});

import { simulatePayoff, defaultNeed } from '../js/plan.js';

test('plan de deuda: avalancha paga menos intereses y antes que solo cuotas', () => {
  const debts = [
    { id: 'h', name: 'Hipoteca', balance: 10000000, rate: 2.5, payment: 50000 },
    { id: 'p', name: 'Coche', balance: 1200000, rate: 7.9, payment: 30000 },
    { id: 't', name: 'Tarjeta', balance: 200000, rate: 20, payment: 10000 },
  ];
  const base = simulatePayoff(debts, 0, 'none');
  const aval = simulatePayoff(debts, 20000, 'avalanche');
  const snow = simulatePayoff(debts, 20000, 'snowball');
  assert.ok(Number.isFinite(base.months));
  assert.ok(aval.months < base.months);
  assert.ok(aval.totalInterest < base.totalInterest);
  assert.ok(aval.totalInterest <= snow.totalInterest);
  assert.equal(aval.payoff[0].id, 't'); // la tarjeta (20 %) se liquida primero
  assert.equal(aval.timeline.at(-1), 0);
});

test('plan de deuda: cuota que no cubre intereses no termina nunca', () => {
  const r = simulatePayoff([{ id: 'x', name: 'x', balance: 1000000, rate: 12, payment: 5000 }], 0, 'none');
  assert.equal(r.months, Infinity);
});

test('clasificación necesario/prescindible', () => {
  assert.ok(defaultNeed('Supermercados y alimentación'));
  assert.ok(defaultNeed('Hipoteca'));
  assert.ok(!defaultNeed('Cafeterías y restaurantes'));
  assert.ok(!defaultNeed('Ropa y complementos'));
});
