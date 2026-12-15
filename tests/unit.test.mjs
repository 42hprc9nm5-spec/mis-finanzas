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

// ---------------------------------------------------------------- v7: voz, tiques e inversiones
import { parseExpenseText, wordsToDigits } from '../js/voice.js';
import { parseReceiptText, amountsIn } from '../js/receipt.js';
import { investmentStats, parsePrice, parseUnits, assetClass } from '../js/wealth.js';

test('wordsToDigits', () => {
  assert.equal(wordsToDigits('veinticinco euros con cincuenta'), '25 euros con 50');
  assert.equal(wordsToDigits('mil doscientos'), '1200');
  assert.equal(wordsToDigits('treinta y cinco'), '35');
  assert.equal(wordsToDigits('un cafe'), 'un cafe');
});

test('parseExpenseText', () => {
  const T = '2026-12-15'; // martes
  assert.deepEqual(parseExpenseText('25,50 euros en gasolina ayer', T), { amount: 2550, date: '2026-12-14', kind: 'gasto', description: 'Gasolina', dateSaid: true });
  assert.equal(parseExpenseText('Gasté doce euros con cincuenta en el Mercadona', T).amount, 1250);
  assert.equal(parseExpenseText('12 con 5 pan', T).amount, 1205);
  assert.equal(parseExpenseText('café 2,5', T).amount, 250);
  assert.equal(parseExpenseText('café 2,5', T).description, 'Café');
  assert.equal(parseExpenseText('He pagado 40 en la farmacia el lunes', T).date, '2026-12-14');
  assert.equal(parseExpenseText('cena 30 el martes', T).date, '2026-12-08'); // hoy es martes: el anterior
  const n = parseExpenseText('Cobré 1.200 euros de nómina el 1', T);
  assert.equal(n.kind, 'ingreso'); assert.equal(n.amount, 120000); assert.equal(n.date, '2026-12-01');
  assert.equal(parseExpenseText('el 20 cine 9 euros', T).date, '2026-11-20'); // día 20 aún no ha llegado: mes anterior
  assert.equal(parseExpenseText('cena el 3 de diciembre 23 euros', T).date, '2026-12-03');
  assert.equal(parseExpenseText('taxi 15 € anteayer.', T).date, '2026-12-13');
  assert.equal(parseExpenseText('regalo', T).amount, null);
});

test('parseReceiptText', () => {
  const t = `MERCADONA, S.A.\nA-46103834\nC/ MAYOR 12, MADRID\n14/12/2026 19:32 OP: 123456\nFACTURA SIMPLIFICADA: 2345-011-123456\nLECHE 0,95\nSUBTOTAL 2,15\nTOTAL (€) 12,40\nTARJETA BANCARIA 12,40`;
  const r = parseReceiptText(t, '2026-12-15');
  assert.equal(r.total, 1240);
  assert.equal(r.date, '2026-12-14');
  assert.equal(r.vendor, 'Mercadona, S.A.');
  assert.equal(r.nif, 'A46103834');
  assert.equal(r.number, '2345-011-123456');
  assert.deepEqual(r.confident, { total: true, date: true, vendor: true });
  // O leída en vez de 0, total en la línea siguiente, fecha futura descartada
  const r2 = parseReceiptText('Bar Pepe\n01/01/2030\n03-12-26\nTOTAL\n13,5O', '2026-12-15');
  assert.equal(r2.total, 1350); assert.equal(r2.date, '2026-12-03');
  // Sin palabra "total": mayor importe, marcado como dudoso
  const r3 = parseReceiptText('xx 3,20\nyy 45,10', '2026-12-15');
  assert.equal(r3.total, 4510); assert.equal(r3.confident.total, false); assert.equal(r3.date, null);
  assert.deepEqual(amountsIn('1.234,56 y 7.50'), [123456, 750]);
});

test('investmentStats: coste medio, ventas y precio', () => {
  const a = { type: 'fondo', ops: [
    { date: '2026-01-10', kind: 'compra', units: 100, cents: 100000 },
    { date: '2026-03-10', kind: 'compra', units: 50, cents: 60000 },
    { date: '2026-06-01', kind: 'venta', units: 30, cents: 39000 },
  ], prices: [{ date: '2026-12-01', pu: 135000 }] };
  const s = investmentStats(a, '2026-12-15');
  assert.equal(s.units, 120); assert.equal(s.cost, 128000); assert.equal(s.value, 162000);
  assert.equal(s.gain, 34000); assert.equal(s.realized, 7000); assert.equal(s.priceFromOp, false);
  const early = investmentStats(a, '2026-05-01'); // sin precio apuntado aún: precio de la última compra (12 €)
  assert.equal(early.value, 180000); assert.equal(early.priceFromOp, true);
  assert.equal(assetValue(a, '2026-12-15'), 162000);
  assert.equal(assetClass(a), 'inversion'); assert.equal(assetClass({ type: 'vivienda' }), 'bien'); assert.equal(assetClass({ type: 'pension' }), 'pension');
  assert.equal(investmentStats({ type: 'accion' }, '2026-01-01').value, 0);
});

test('parsePrice y parseUnits', () => {
  assert.equal(parsePrice('12,3456'), 123456);
  assert.equal(parsePrice('1.234,5'), 12345000);
  assert.equal(parsePrice('12.5'), 125000);
  assert.equal(parsePrice('abc'), null);
  assert.equal(parseUnits('10,5'), 10.5);
  assert.equal(parseUnits('0'), null);
  assert.equal(parseUnits('1,1234567'), null);
});

// ---------------------------------------------------------------- importación inteligente
import { analyzeTable, rowAmount, parseN43, parseOFX, parseQIF, parseCAMT, parseHTMLTable, parseXML2003, detectTextFormat } from '../js/smartimport.js';
import { readXLS } from '../js/xls.js';
import { readFileSync } from 'node:fs';

const importRows = (rows) => {
  const { headerRow, mapping: m, confidence } = analyzeTable(rows);
  const items = rows.slice(headerRow + 1).map((r) => [parseDate(r[m.date], m.dateOrder), rowAmount(r, m), m.description >= 0 ? r[m.description] : ''])
    .filter((x) => x[0] && x[1] !== null);
  return { m, items, confidence, headerRow };
};

test('parseDate: formatos ampliados', () => {
  assert.equal(parseDate('20260115'), '2026-01-15');
  assert.equal(parseDate('20260115120000.000[-5:EST]'), '2026-01-15');
  assert.equal(parseDate('15 ene 2026'), '2026-01-15');
  assert.equal(parseDate('15 de enero de 2026'), '2026-01-15');
  assert.equal(parseDate('Jan 15, 2026'), '2026-01-15');
  assert.equal(parseDate('01/15/2026', 'mdy'), '2026-01-15');
  assert.equal(parseDate('2026/01/15'), '2026-01-15');
});

test('importación: ING sintético conserva el mapeo de siempre', async () => {
  const buf = readFileSync(new URL('./ing-sintetico.xls', import.meta.url));
  const rows = await readXLS(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const { m, confidence, headerRow } = importRows(rows);
  assert.equal(headerRow, 3);
  assert.deepEqual([m.date, m.description, m.amount, m.balance, m.category, m.subcategory, m.invert], [0, 3, 5, 6, 1, 2, false]);
  assert.equal(confidence, 'alta');
});

test('importación: CSV con títulos encima y columna Disponible', () => {
  const r = importRows(parseCSV('Movimientos;;;\nTitular: X;;;\n\nF.Valor;Fecha;Concepto;Movimiento;Importe;Divisa;Disponible\n15/01/2026;15/01/2026;Mercadona;Tarjeta;-45,30;EUR;1.954,70\n14/01/2026;14/01/2026;Nomina;Transf;2.000,00;EUR;2.000,00\n'));
  assert.equal(r.m.balance, 6);
  assert.deepEqual(r.items[0], ['2026-01-15', -4530, 'Mercadona']);
});

test('importación: columnas Debe/Haber', () => {
  const r = importRows(parseCSV('Fecha,Descripción,Debe,Haber,Saldo\n01/02/2026,Alquiler,800.00,,1200.00\n03/02/2026,Nómina,,2000.00,3200.00\n05/02/2026,Luz,60.50,,3139.50\n'));
  assert.deepEqual(r.items.map((x) => x[1]), [-80000, 200000, -6050]);
});

test('importación: sin cabecera y fechas mes/día, deducido por el saldo', () => {
  const r = importRows(parseCSV('01/15/2026,"AMAZON",-23.99,976.01\n01/16/2026,"PAYROLL",1500.00,2476.01\n01/17/2026,"STARBUCKS",-4.50,2471.51\n'));
  assert.equal(r.headerRow, -1);
  assert.equal(r.m.dateOrder, 'mdy');
  assert.deepEqual(r.items.map((x) => x[1]), [-2399, 150000, -450]);
});

test('importación: gastos en positivo se invierten gracias al saldo', () => {
  const r = importRows(parseCSV('Fecha;Concepto;Importe;Saldo\n01/04/2026;A;10,00;90,00\n02/04/2026;B;20,00;70,00\n03/04/2026;C;-100,00;170,00\n'));
  assert.equal(r.m.invert, true);
  assert.deepEqual(r.items.map((x) => x[1]), [-1000, -2000, 10000]);
});

test('importación: columna de signo D/C', () => {
  const r = importRows(parseCSV('Date;Text;Amount;D/C\n2026-03-01;Gym;30,00;D\n2026-03-02;Salary;1500,00;C\n'));
  assert.deepEqual(r.items.map((x) => x[1]), [-3000, 150000]);
});

test('importación: Norma 43', () => {
  const n43 = ['11' + '0049' + '1234' + '0000123456' + '260101' + '260131' + '2' + '00000000100000' + '978' + '3' + 'TITULAR'.padEnd(26) + '   ',
    '22' + '    ' + '1234' + '260105' + '260105' + '12' + '000' + '1' + '00000000004530' + '0000000000' + '000000000000' + 'MERCADONA'.padEnd(16),
    '2301' + 'COMPRA TARJETA MERCADONA'.padEnd(38) + ''.padEnd(38),
    '22' + '    ' + '1234' + '260110' + '260110' + '15' + '000' + '2' + '00000000200000' + '0000000000' + '000000000000' + 'NOMINA'.padEnd(16)].join('\r\n');
  assert.equal(detectTextFormat(n43), 'n43');
  const rows = parseN43(n43);
  assert.deepEqual(rows.slice(1), [['2026-01-05', 'COMPRA TARJETA MERCADONA', '-45.30', '954.70'], ['2026-01-10', 'NOMINA', '2000.00', '2954.70']]);
});

test('importación: OFX, QIF, camt.053, HTML y Excel XML', () => {
  const ofx = 'OFXHEADER:100\n<OFX><STMTTRN><DTPOSTED>20260105<TRNAMT>-45.30<NAME>MERCADONA</STMTTRN><STMTTRN><DTPOSTED>20260110<TRNAMT>2000.00<NAME>NOMINA</STMTTRN><LEDGERBAL><BALAMT>2954.70<DTASOF>20260131</LEDGERBAL></OFX>';
  assert.equal(detectTextFormat(ofx), 'ofx');
  assert.deepEqual(parseOFX(ofx).slice(1), [['2026-01-05', 'MERCADONA', '-45.30', '954.70'], ['2026-01-10', 'NOMINA', '2000.00', '2954.70']]);
  const qif = "!Type:Bank\nD01/15'26\nT-23.99\nPAMAZON\n^\nD01/16'26\nT1,500.00\nPPAYROLL\n^\n";
  assert.deepEqual(importRows(parseQIF(qif)).items, [['2026-01-15', -2399, 'AMAZON'], ['2026-01-16', 150000, 'PAYROLL']]);
  const camt = '<Document><BkToCstmrStmt><Stmt><Ntry><Amt Ccy="EUR">45.30</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-01-05</Dt></BookgDt><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>MERCADONA</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>';
  assert.deepEqual(parseCAMT(camt).slice(1), [['2026-01-05', 'MERCADONA', '-45.30', '']]);
  const html = '<table><tr><th>Fecha</th><th>Concepto</th><th>Importe</th></tr><tr><td>05/01/2026</td><td>A &amp; B</td><td>-45,30</td></tr></table>';
  assert.deepEqual(importRows(parseHTMLTable(html)).items, [['2026-01-05', -4530, 'A & B']]);
  const xml = '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet><Table><Row><Cell><Data ss:Type="String">Fecha</Data></Cell><Cell><Data ss:Type="String">Concepto</Data></Cell><Cell><Data ss:Type="String">Importe</Data></Cell></Row><Row><Cell><Data ss:Type="DateTime">2026-01-05T00:00:00</Data></Cell><Cell><Data ss:Type="String">Luz</Data></Cell><Cell><Data ss:Type="Number">-50.5</Data></Cell></Row></Table></Worksheet></Workbook>';
  assert.equal(detectTextFormat(xml), 'xml2003');
  assert.deepEqual(importRows(parseXML2003(xml)).items, [['2026-01-05', -5050, 'Luz']]);
});
