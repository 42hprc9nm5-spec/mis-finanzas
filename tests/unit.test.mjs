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

import { guessFamilyKey, groupByFamily, pensionStats, assetValue, txDateRange, lastDayOfMonth } from '../js/wealth.js';

test('prescindibles por defecto: solo lo que encaja con la lista', () => {
  assert.ok(!defaultNeed('Ocio'));
  assert.ok(!defaultNeed('Suscripciones'));
  assert.ok(!defaultNeed('Restaurantes'));
  assert.ok(defaultNeed('Efectivo'));
  assert.ok(defaultNeed('Comisiones bancarias'));
  assert.ok(defaultNeed('Otros gastos'));
});

test('familia por defecto de cada categoría', () => {
  assert.equal(guessFamilyKey('Supermercado', 'gasto'), 'alimentacion');
  assert.equal(guessFamilyKey('Préstamos e hipoteca', 'gasto'), 'finanzas');
  assert.equal(guessFamilyKey('Gasolina y combustible', 'gasto'), 'transporte'); // "gas" no debe llevarlo a hogar
  assert.equal(guessFamilyKey('Suministros', 'gasto'), 'hogar');
  assert.equal(guessFamilyKey('Restaurantes', 'gasto'), 'ocio');
  assert.equal(guessFamilyKey('Farmacia', 'gasto'), 'salud');
  assert.equal(guessFamilyKey('Cosa rara', 'gasto'), 'otros');
  assert.equal(guessFamilyKey('Nómina', 'ingreso'), 'ingresos');
  assert.equal(guessFamilyKey('Ahorro', 'traspaso'), 'traspasos');
});

test('agrupar gastos por familia', () => {
  const families = [{ id: 'f1', name: 'Alimentación', order: 0 }, { id: 'f2', name: 'Ocio', order: 1 }];
  const categories = [{ id: 'a', familyId: 'f1' }, { id: 'b', familyId: 'f2' }, { id: 'c', familyId: 'f2' }, { id: 'd', familyId: 'borrada' }];
  const g = groupByFamily([
    { id: 'a', name: 'Super', cents: 30000 }, { id: 'b', name: 'Bares', cents: 10000 }, { id: 'c', name: 'Cine', cents: 25000 },
    { id: 'd', name: 'X', cents: 500 }, { id: '', name: 'Sin categoría', cents: 700 },
  ], categories, families);
  assert.deepEqual(g.map((x) => [x.id, x.cents]), [['f2', 35000], ['f1', 30000], ['', 1200]]);
  assert.deepEqual(g[0].cats.map((c) => c.id), ['c', 'b']); // ordenadas por importe
  assert.equal(g[2].name, 'Sin familia');
});

test('plan de pensiones: valor, aportado y rentabilidad', () => {
  const p = { type: 'pension', contributions: [
    { date: '2025-03-01', cents: 100000 }, { date: '2026-01-10', cents: 50000 }, { date: '2026-06-01', cents: 50000 }, { date: '2027-01-01', cents: 9999 },
  ], valuations: [] };
  let st = pensionStats(p, '2026-12-05');
  assert.equal(st.contributed, 200000);
  assert.equal(st.contributedYear, 100000);
  assert.equal(st.value, 200000); // sin valoración: suma de aportaciones
  p.valuations = [{ date: '2026-01-10', cents: 160000 }]; // incluye la aportación de ese día
  st = pensionStats(p, '2026-12-05');
  assert.equal(st.value, 210000);
  assert.equal(st.gain, 10000);
});

test('valor de un bien con tu parte y la última valoración', () => {
  const a = { type: 'vivienda', sharePct: 50, valuations: [{ date: '2024-01-01', cents: 20000000 }, { date: '2026-06-01', cents: 24000000 }] };
  assert.equal(assetValue(a, '2026-12-05'), 12000000);
  assert.equal(assetValue(a, '2025-01-01'), 10000000);
  assert.equal(assetValue(a, '2023-01-01'), 10000000); // antes de la primera valoración usa la primera
  assert.equal(assetValue({ type: 'vehiculo', valuations: [] }, '2026-12-05'), 0);
});

test('rangos de fechas del filtro de movimientos', () => {
  assert.equal(txDateRange('todos', '2026-02'), null);
  assert.deepEqual(txDateRange('mes', '2028-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(txDateRange('rango', '2026-02', '2026-03-10', '2026-01-05'), { from: '2026-01-05', to: '2026-03-10' });
  assert.deepEqual(txDateRange('rango', '2026-02', '', '2026-01-05'), { from: '0000-01-01', to: '2026-01-05' });
  assert.equal(lastDayOfMonth('2026-12'), '2026-12-31');
});

test('plan de pensiones con saldo inicial: la rentabilidad no cuenta lo que ya tenía', () => {
  const p = { type: 'pension', initial: { date: '2026-01-01', cents: 500000 }, valuations: [{ date: '2026-01-01', cents: 500000 }],
    contributions: [{ date: '2026-03-01', cents: 15000 }] };
  let st = pensionStats(p, '2026-12-05');
  assert.equal(st.value, 515000);
  assert.equal(st.invested, 515000);
  assert.equal(st.gain, 0);
  p.valuations.push({ date: '2026-11-30', cents: 540000 });
  st = pensionStats(p, '2026-12-05');
  assert.equal(st.gain, 25000);
});
