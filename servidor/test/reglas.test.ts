import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { splitEqually, splitPayment, splitTips, suggestedTip, takeawaySurcharge } from '../src/domain/pricing.ts';
import { computeAccount, getAttention, moveAttention } from '../src/services/attentions.ts';
import { createBackup, verifyBackup } from '../src/services/backup.ts';
import { createProduct } from '../src/services/catalog.ts';
import { closeDay, deliverTip, distributeTips, getReport, openDay } from '../src/services/day.ts';
import { Db } from '../src/db/database.ts';
import { submitOrder } from '../src/services/orders.ts';
import { equalParts, registerCashMovement, registerPayment } from '../src/services/payments.ts';
import { processPrintQueue, recoverInterruptedJobs, requestBill, reprintJob } from '../src/services/printing.ts';
import { setup } from './helpers.ts';

test('Cálculos: recargo, propina, división y reparto', () => {
  assert.equal(takeawaySurcharge('takeaway', 2, 500), 500);
  assert.equal(takeawaySurcharge('takeaway', 1, 500), 0);
  assert.equal(takeawaySurcharge('dine_in', 2, 500), 0);
  assert.equal(suggestedTip(12345, 10), 1235);
  assert.deepEqual(splitPayment(21000, 20000), { applied: 20000, tip: 1000 });
  assert.deepEqual(splitPayment(19000, 20000), { applied: 19000, tip: 0 });
  assert.deepEqual(splitEqually(10000, 3), [3333, 3333, 3334]);
  assert.deepEqual(splitTips(10000, 3), { share: 3333, remainder: 1 });
});

function table(context: ReturnType<typeof setup>, tableId = 1) {
  const result = submitOrder(context.db, context.waiter, {
    tableId,
    lines: [{ productId: context.products.carne, quantity: 2, destination: 'dine_in' }],
  });
  assert.ok('orderId' in result);
  return result.attentionId;
}

test('División por unidades: no se cobra dos veces la misma unidad', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  const [first, second] = getAttention(db, attentionId).items;
  const payment = registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 9000, itemIds: [first.id] });
  assert.deepEqual([payment.applied, payment.tip, payment.balance], [8000, 1000, 8000]);
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 8000, itemIds: [first.id] }), { code: 'ITEM_ALREADY_PAID' });
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 7000, itemIds: [second.id] }), { code: 'PARTIAL_SELECTION' });
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 8000, itemIds: [second.id] });
  assert.equal(computeAccount(db, attentionId).balance, 0);
});

test('Cuenta por separado imprime la selección y bloquea productos solo tras el pago', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  const [first, second] = getAttention(db, attentionId).items;
  const bill = requestBill(db, cashier, attentionId, [first.id]);
  assert.equal(bill.totalWithoutTip, 8000);
  assert.equal(bill.suggestedTip, 800);
  assert.equal((bill.payload.match(/Carne al jugo/g) ?? []).length, 1);
  assert.equal(getAttention(db, attentionId).items[0].paid_by_selection, false);
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 8000, itemIds: [first.id] });
  assert.throws(() => requestBill(db, cashier, attentionId, [first.id]), { code: 'ITEM_ALREADY_PAID' });
  assert.equal(requestBill(db, cashier, attentionId, [second.id]).totalWithoutTip, 8000);
  db.close();
});

test('Cuenta por productos rechaza pagos anteriores sin asignación', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 1000 });
  const item = getAttention(db, attentionId).items[0];
  assert.throws(() => requestBill(db, cashier, attentionId, [item.id]), { code: 'UNASSIGNED_PAYMENT' });
  db.close();
});

test('División en partes iguales: la propina de cada parte se calcula sobre esa parte', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  const parts = equalParts(db, attentionId, 3);
  assert.deepEqual(parts, [5333, 5333, 5334]);
  const first = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 6000, changeGiven: 0, targetAmount: parts[0] });
  assert.deepEqual([first.applied, first.tip], [5333, 667]);
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: parts[1], targetAmount: parts[1] });
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 9000, targetAmount: 9000 }), { code: 'OVERCHARGE' });
  registerPayment(db, cashier, { attentionId, method: 'transfer', amountPaid: parts[2], targetAmount: parts[2] });
  assert.equal(computeAccount(db, attentionId).balance, 0);
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 100 }), { code: 'NOTHING_TO_PAY' });
});

test('Permisos: el mesero no cobra, no mueve mesas y nadie escribe un total', () => {
  const context = setup();
  const { db, waiter, cashier } = context;
  const attentionId = table(context);
  assert.throws(() => registerPayment(db, waiter, { attentionId, method: 'cash', cashTendered: 100 }), { code: 'FORBIDDEN' });
  assert.throws(() => moveAttention(db, waiter, attentionId, 1, 2), { code: 'FORBIDDEN' });
  assert.throws(() => requestBill(db, waiter, attentionId), { code: 'FORBIDDEN' });
  assert.throws(() => closeDay(db, waiter, 0), { code: 'FORBIDDEN' });
  moveAttention(db, cashier, attentionId, 1, 2);
  assert.equal(getAttention(db, attentionId).tables[0].id, 2);
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 3, lines: [{ quantity: 1, destination: 'dine_in' }] }),
    { code: 'INVALID_LINE' },
  );
});

test('Máximo dos acompañamientos, y las bebidas no llevan', () => {
  const { db, waiter, products } = setup();
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in', sides: ['Arroz', 'Puré', 'Papas mayo'] }] }),
    { code: 'TOO_MANY_SIDES' },
  );
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.lata, quantity: 1, destination: 'dine_in', sides: ['Arroz'] }] }),
    { code: 'SIDES_NOT_ALLOWED' },
  );
  assert.equal(db.get('SELECT COUNT(*) AS n FROM attentions').n, 0);
});

test('Propinas: reparto por día, sobrante visible, una sola entrega y efectivo esperado correcto', () => {
  const context = setup();
  const { db, cashier, waiter, waiter2 } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 20000, changeGiven: 3000 });
  const cook = db.run("INSERT INTO users (name, role, created_at) VALUES ('Cocinero', 'kitchen', '2026-01-01')");
  const distribution = distributeTips(db, cashier, [waiter.userId, waiter2.userId, cook]);
  assert.deepEqual([distribution.total, distribution.share, distribution.remainder], [1000, 333, 1]);

  const shares = db.all('SELECT * FROM tip_shares ORDER BY id');
  deliverTip(db, cashier, shares[0].id, 'cash');
  assert.throws(() => deliverTip(db, cashier, shares[0].id, 'cash'), { code: 'TIP_ALREADY_DELIVERED' });
  assert.throws(() => distributeTips(db, cashier, [waiter.userId]), { code: 'TIPS_ALREADY_DELIVERED' });

  const day = db.get('SELECT id FROM business_days').id;
  const report = getReport(db, cashier, day);
  assert.equal(report.tips.undistributedRemainder, 1);
  assert.equal(report.cashDrawer.expected, 50000 + 16000 + 1000 - 333);
});

test('Caja física: gastos y retiros salen una vez y se muestra la diferencia', () => {
  const context = setup();
  const { db, admin, cashier } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 16000 });
  registerCashMovement(db, cashier, { direction: 'out', kind: 'gasto', amount: 2000, reason: 'Gas' });
  db.run("UPDATE attentions SET status = 'closed' WHERE id = ?", attentionId);
  const report = closeDay(db, cashier, 63500);
  assert.equal(report.cashDrawer.expected, 64000);
  assert.equal(report.cashDrawer.difference, -500);
  assert.equal(admin.role, 'admin');
});

test('Reimpresión identificada como copia', () => {
  const context = setup();
  const { db, cashier } = context;
  table(context);
  db.run("UPDATE print_jobs SET status = 'sent'");
  const { id } = reprintJob(db, cashier, 1);
  const copy = db.get('SELECT * FROM print_jobs WHERE id = ?', id);
  assert.equal(copy.is_copy, 1);
  assert.match(copy.payload, /^\*\*\* COPIA \*\*\*/);
});

test('Pedido sin caja abierta: no se registra y el teléfono lo conserva', () => {
  const { db, waiter, products } = setup({ openDay: false });
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }),
    { code: 'DAY_NOT_OPEN' },
  );
});

test('Respaldo: la copia se restaura con sus datos y solo se conservan las versiones recientes', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 10000 });
  const directory = mkdtempSync(join(tmpdir(), 'restaurante-respaldo-'));
  try {
    const { path } = createBackup(db, directory);
    assert.deepEqual(verifyBackup(path), { ok: true, attentions: 1, payments: 1 });

    const restored = new Db(path);
    assert.deepEqual(
      [computeAccount(restored, attentionId).charges, computeAccount(restored, attentionId).balance],
      [16000, 6000],
    );
    restored.close();

    createBackup(db, directory, 1);
    assert.equal(readdirSync(directory).filter((name) => name.endsWith('.db')).length, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Reinicio: un pedido confirmado sigue en el archivo y la impresión interrumpida no se reintenta', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'restaurante-reinicio-'));
  const path = join(directory, 'restaurante.db');
  try {
    const db = new Db(path);
    const adminId = db.run("INSERT INTO users (name, role, created_at) VALUES ('Admin', 'admin', '2026-01-01')");
    const admin = { userId: adminId, name: 'Admin', role: 'admin' as const, deviceId: 1 };
    openDay(db, admin, 1000);
    const product = createProduct(db, admin, { name: 'Carne', category: 'Carta', kind: 'carta', price: 8000 }).id;
    const order = submitOrder(db, admin, { tableId: 1, lines: [{ productId: product, quantity: 1, destination: 'dine_in' }] });
    assert.ok('orderId' in order);
    // Simula un corte mientras la impresora recibía la comanda.
    db.run("UPDATE print_jobs SET status = 'processing'");
    db.close();

    const reopened = new Db(path);
    assert.equal(computeAccount(reopened, order.attentionId).charges, 8000);
    recoverInterruptedJobs(reopened);
    let sends = 0;
    const driver = { send: async () => void sends++ };
    await processPrintQueue(reopened, { kitchen: driver, cashier: driver });
    assert.equal(sends, 0);
    assert.equal(reopened.get('SELECT status FROM print_jobs').status, 'uncertain');
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
