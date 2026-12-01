// Casos de aceptación de la sección 18 de LOGICA_DEL_SISTEMA.md, con su número.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeAccount,
  closeAttention,
  getAttention,
  listActiveAttentions,
  listRecentAttentions,
  mergeAttentions,
  openAttention,
} from '../src/services/attentions.ts';
import { updateProduct } from '../src/services/catalog.ts';
import { closeDay, getReport, listPending, openDay, reviewPending } from '../src/services/day.ts';
import { addExtra, listConflicts, resolveConflict, setExtraPrice, setItemPrice, submitOrder, voidItem, voidOrder } from '../src/services/orders.ts';
import { completeRefund, registerPayment, registerRefund } from '../src/services/payments.ts';
import { PrinterError, processPrintQueue, requestBill } from '../src/services/printing.ts';
import { ledgerTotal, setup } from './helpers.ts';

const received = (result: ReturnType<typeof submitOrder>) => {
  assert.ok('orderId' in result, `se esperaba un pedido recibido y llegó ${result.status}`);
  return result;
};

const jobsOf = (db: any, destination: string) => db.all('SELECT * FROM print_jobs WHERE destination = ? ORDER BY id', destination);

test('Teléfono con mesa vista libre solicita revisión si la mesa cambió', () => {
  const { db, waiter, waiter2, products } = setup();
  received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  const pending = submitOrder(db, waiter2, { clientRequestId: 'mesa-vista-libre', tableId: 1, expectedAttentionId: null,
    lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] });
  assert.equal(pending.status, 'conflict');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 1);
  db.close();
});

test('Pedido offline reintentado pronto detecta una posible carga manual', () => {
  const { db, cashier, waiter, products } = setup();
  const attentionId = openAttention(db, cashier, { kind: 'dine_in', tableIds: [1] }).id;
  const created = new Date(Date.now() - 1000).toISOString();
  const lines = [{ productId: products.carne, quantity: 1, destination: 'dine_in' as const }];
  received(submitOrder(db, cashier, { attentionId, lines }));
  const result = submitOrder(db, waiter, { clientRequestId: 'offline-corto', clientCreatedAt: created, clientWasOffline: true, attentionId, lines });
  assert.equal(result.status, 'conflict');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 1);
  db.close();
});

test('Pedido dirigido a una atención unida queda pendiente para revisión', () => {
  const { db, cashier, waiter, products } = setup();
  const first = openAttention(db, cashier, { kind: 'dine_in', tableIds: [1] }).id;
  const second = openAttention(db, cashier, { kind: 'dine_in', tableIds: [2] }).id;
  mergeAttentions(db, cashier, first, second);
  const result = submitOrder(db, waiter, { clientRequestId: 'atencion-unida', attentionId: second,
    lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] });
  assert.equal(result.status, 'conflict');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 0);
  db.close();
});

test('1. Dos carnes con distinto acompañamiento: cocina recibe cada preparación y la cuenta suma ambas', () => {
  const { db, waiter, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'dine_in', sides: ['Arroz'] },
        { productId: products.carne, quantity: 1, destination: 'dine_in', sides: ['Puré'] },
      ],
    }),
  );
  const [ticket] = jobsOf(db, 'kitchen');
  assert.match(ticket.payload, /-> Arroz/);
  assert.match(ticket.payload, /-> Puré/);
  assert.equal((ticket.payload.match(/1 x Carne al jugo/g) ?? []).length, 2);
  assert.equal(computeAccount(db, attentionId).charges, 16000);
});

test('Comanda de cocina: platos y bebidas separadas con sus observaciones', () => {
  const { db, waiter, products } = setup();
  received(submitOrder(db, waiter, {
    tableId: 1,
    lines: [
      { productId: products.carne, quantity: 1, destination: 'dine_in', notes: 'Sin sal' },
      { productId: products.carne, quantity: 1, destination: 'dine_in', notes: 'Bien cocido' },
      { productId: products.sour, quantity: 1, destination: 'dine_in' },
    ],
  }));
  const ticket = jobsOf(db, 'kitchen')[0].payload;
  assert.match(ticket, /^COMANDA DE COCINA\n/);
  assert.match(ticket, /Carne al jugo[\s\S]*Obs: Sin sal[\s\S]*Carne al jugo[\s\S]*Obs: Bien cocido/);
  assert.match(ticket, /Bien cocido[\s\S]*-{10,}[\s\S]*BEBESTIBLES[\s\S]*Pisco sour/);
  assert.doesNotMatch(ticket, /Pedido #/);
  db.close();
});

test('2. Colación con entrada Chilena: la entrada llega a cocina en el mismo grupo', () => {
  const { db, waiter, products } = setup();
  received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [{ productId: products.colacion, quantity: 1, destination: 'dine_in', starter: 'Ensalada Chilena', sides: ['Arroz'] }],
    }),
  );
  assert.match(jobsOf(db, 'kitchen')[0].payload, /Colación del día[\s\S]*1 x Ensalada Chilena/);
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 2, lines: [{ productId: products.colacion, quantity: 1, destination: 'dine_in' }] }),
    { code: 'STARTER_REQUIRED' },
  );
});

test('Comanda mixta agrupa mesa y para llevar, y suma entradas por destino', () => {
  const { db, cashier, products } = setup();
  received(submitOrder(db, cashier, { tableId: 11, lines: [
    { productId: products.colacion, quantity: 2, destination: 'dine_in', starter: 'Ensalada Chilena', sides: ['Arroz'], notes: 'Sin sal' },
    { productId: products.colacion, quantity: 1, destination: 'takeaway', starter: 'Ensalada Mixta', sides: ['Puré'] },
  ] }));
  const payload = jobsOf(db, 'kitchen')[0].payload;
  assert.match(payload, /Mesa 11\n2 x Colación del día -> Arroz\n\s+Obs: Sin sal\n2 x Ensalada Chilena\n\nPara llevar \(Mesa 11\)\n1 x Colación del día -> Puré\n1 x Ensalada Mixta/);
  db.close();
});

test('Bebestibles al final conservan destino, observaciones y cancelaciones', () => {
  const { db, cashier, products } = setup();
  try {
    const order = received(submitOrder(db, cashier, { tableId: 11, lines: [
      { productId: products.lata, quantity: 2, destination: 'takeaway', notes: 'Sin hielo' },
      { productId: products.carne, quantity: 1, destination: 'takeaway' },
      { productId: products.sour, quantity: 1, destination: 'dine_in' },
      { productId: products.carne, quantity: 1, destination: 'dine_in' },
    ] }));
    const ticket = jobsOf(db, 'kitchen')[0].payload;
    assert.match(ticket, /Para llevar \(Mesa 11\)[\s\S]*Carne al jugo[\s\S]*-{10,}[\s\S]*BEBESTIBLES\nMesa 11\n1 x Pisco sour\nPara llevar \(Mesa 11\)\n2 x Bebida en lata\n\s+Obs: Sin hielo/);
    voidOrder(db, cashier, order.orderId, 'Prueba');
    const notice = jobsOf(db, 'kitchen').find((job: { kind: string }) => job.kind === 'void_notice');
    assert.match(notice.payload, /Bebida en lata/);
  } finally { db.close(); }
});

test('Comanda para llevar identifica al cliente una sola vez', () => {
  const { db, cashier, products } = setup();
  const { id } = openAttention(db, cashier, { kind: 'takeaway', label: 'María' });
  received(submitOrder(db, cashier, { attentionId: id, lines: [
    { productId: products.carne, quantity: 2, destination: 'takeaway', sides: ['Arroz'] },
  ] }));
  const payload = jobsOf(db, 'kitchen')[0].payload;
  assert.match(payload, /María - Para llevar\n2 x Carne al jugo -> Arroz/);
  assert.equal((payload.match(/Para llevar/gi) ?? []).length, 1);
  db.close();
});

test('3. Plato en mesa con dos acompañamientos: sin recargo', () => {
  const { db, waiter, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in', sides: ['Arroz', 'Papas fritas'] }],
    }),
  );
  assert.equal(computeAccount(db, attentionId).charges, 8000);
});

test('4. Plato para llevar con dos acompañamientos: $500 por unidad; con uno, sin recargo', () => {
  const { db, cashier, products } = setup();
  const { id: attentionId } = openAttention(db, cashier, { kind: 'takeaway' });
  received(
    submitOrder(db, cashier, {
      attentionId,
      lines: [
        { productId: products.carne, quantity: 2, destination: 'takeaway', sides: ['Arroz', 'Puré'] },
        { productId: products.carne, quantity: 1, destination: 'takeaway', sides: ['Arroz'] },
      ],
    }),
  );
  assert.equal(computeAccount(db, attentionId).charges, 8000 * 3 + 500 * 2);
});

test('4b. Guarnición fija doble para llevar también recibe el recargo y no se puede cambiar', () => {
  const { db, cashier, products } = setup();
  const { id: attentionId } = openAttention(db, cashier, { kind: 'takeaway' });
  received(submitOrder(db, cashier, { attentionId, lines: [{ productId: products.fijo, quantity: 1, destination: 'takeaway' }] }));
  assert.equal(computeAccount(db, attentionId).charges, 10500);
  assert.throws(
    () => submitOrder(db, cashier, { attentionId, lines: [{ productId: products.fijo, quantity: 1, destination: 'takeaway', sides: ['Arroz'] }] }),
    { code: 'SIDES_FIXED' },
  );
});

test('4c. Una atención admite consumos en mesa y para llevar; solo el plato que cumple recibe el recargo', () => {
  const { db, waiter, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'dine_in', sides: ['Arroz', 'Puré'] },
        { productId: products.carne, quantity: 1, destination: 'takeaway', sides: ['Arroz', 'Puré'] },
      ],
    }),
  );
  assert.equal(computeAccount(db, attentionId).charges, 16500);
});

test('5. Tres colaciones, una con huevo: el añadido se cobra a una sola unidad', () => {
  const { db, waiter, cashier, products } = setup();
  const line = { productId: products.colacion, destination: 'dine_in' as const, starter: 'Ensalada Mixta' };
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { ...line, quantity: 2 },
        { ...line, quantity: 1, extras: ['huevo frito extra'] },
      ],
    }),
  );
  const view = getAttention(db, attentionId);
  const withExtra = view.items.filter((item: any) => item.extras.length > 0);
  assert.equal(view.items.length, 3);
  assert.equal(withExtra.length, 1);
  assert.equal(computeAccount(db, attentionId).pendingPrices, 1);
  setExtraPrice(db, cashier, withExtra[0].extras[0].id, 1000);
  assert.equal(computeAccount(db, attentionId).charges, 16000);
  assert.equal(computeAccount(db, attentionId).pendingPrices, 0);
});

test('6. Otro plato sin precio: llega a cocina, queda destacado y no se puede emitir la cuenta', () => {
  const { db, waiter, cashier } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, { tableId: 1, lines: [{ customName: 'Merluza especial', quantity: 1, destination: 'dine_in' }] }),
  );
  assert.match(jobsOf(db, 'kitchen')[0].payload, /Merluza especial/);
  assert.equal(computeAccount(db, attentionId).pendingPrices, 1);
  assert.ok(listPending(db).some((entry) => entry.type === 'item_price'));
  assert.throws(() => requestBill(db, cashier, attentionId), { code: 'PRICES_PENDING' });
  assert.throws(() => closeAttention(db, cashier, attentionId), { code: 'PRICES_PENDING' });

  const itemId = getAttention(db, attentionId).items[0].id;
  assert.throws(() => setItemPrice(db, waiter, itemId, 7000), { code: 'FORBIDDEN' });
  assert.throws(() => setItemPrice(db, cashier, itemId, 0), { code: 'REASON_REQUIRED' });
  setItemPrice(db, cashier, itemId, 7000);
  assert.equal(computeAccount(db, attentionId).charges, 7000);
});

test('7. Cocina recibe alimentos, sour y lata; barman recibe sour', () => {
  const { db, waiter, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'dine_in' },
        { productId: products.sour, quantity: 1, destination: 'dine_in' },
        { productId: products.lata, quantity: 1, destination: 'dine_in' },
      ],
    }),
  );
  const kitchen = jobsOf(db, 'kitchen');
  const bar = jobsOf(db, 'bar');
  assert.equal(kitchen.length, 1);
  assert.equal(bar.length, 1);
  assert.match(kitchen[0].payload, /Carne al jugo/);
  assert.match(kitchen[0].payload, /Carne al jugo[\s\S]*-{10,}[\s\S]*BEBESTIBLES[\s\S]*Pisco sour[\s\S]*Bebida en lata/i);
  assert.match(bar[0].payload, /BARMAN/);
  assert.match(bar[0].payload, /Pisco sour/);
  assert.doesNotMatch(bar[0].payload, /lata|Carne/i);
  assert.equal(computeAccount(db, attentionId).charges, 13500);
});

test('7b. La comanda del barman sale por la impresora de caja', async () => {
  const { db, waiter, products } = setup();
  received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.sour, quantity: 1, destination: 'dine_in' }] }));
  const sent = { kitchen: [] as string[], cashier: [] as string[] };
  await processPrintQueue(db, {
    kitchen: { send: async (text) => void sent.kitchen.push(text) },
    cashier: { send: async (text) => void sent.cashier.push(text) },
  });
  assert.equal(sent.kitchen.length, 1);
  assert.match(sent.kitchen[0], /Pisco sour/);
  assert.equal(sent.cashier.length, 1);
  assert.match(sent.cashier[0], /BARMAN/);
});

test('8. Reintento por mala señal: un solo pedido y una sola comanda', () => {
  const { db, waiter, products } = setup();
  const input = {
    clientRequestId: 'tel-1-pedido-1',
    tableId: 1,
    lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' as const }],
  };
  const first = received(submitOrder(db, waiter, input));
  const second = received(submitOrder(db, waiter, input));
  assert.equal(first.status, 'received');
  assert.equal(second.status, 'duplicate');
  assert.equal(second.orderId, first.orderId);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM order_items').n, 1);
  assert.equal(jobsOf(db, 'kitchen').length, 1);
});

test('8b. Pedido modificado tras un envío ya guardado con el mismo identificador no pierde cambios en silencio', () => {
  const { db, cashier, products } = setup();
  const first = received(
    submitOrder(db, cashier, {
      clientRequestId: 'caja-pedido-incierto',
      tableId: 1,
      lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }],
    }),
  );
  assert.throws(
    () =>
      submitOrder(db, cashier, {
        clientRequestId: 'caja-pedido-incierto',
        tableId: 1,
        lines: [
          { productId: products.carne, quantity: 1, destination: 'dine_in' },
          { productId: products.lata, quantity: 1, destination: 'dine_in' },
        ],
      }),
    { code: 'ORDER_ALREADY_RECORDED_DIFFERENT' },
  );
  assert.equal(db.get('SELECT COUNT(*) AS n FROM order_items WHERE attention_id = ?', first.attentionId).n, 1);
  db.close();
});

test('9. Impresora desconectada: el pedido se conserva, caja ve la incidencia y solo se reintenta si es seguro', async () => {
  const { db, waiter, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }),
  );
  const failing = (definite: boolean) => ({
    send: async () => {
      throw new PrinterError('Sin conexión', definite);
    },
  });
  await processPrintQueue(db, { kitchen: failing(true), cashier: failing(true) });
  assert.equal(computeAccount(db, attentionId).charges, 8000);
  assert.equal(jobsOf(db, 'kitchen')[0].status, 'error');
  assert.equal(jobsOf(db, 'kitchen')[0].retryable, 1);
  assert.ok(listPending(db).some((entry) => entry.type === 'print'));

  // Se pudo haber impreso: nunca se reintenta a ciegas.
  received(submitOrder(db, waiter, { tableId: 2, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  db.run("UPDATE print_jobs SET status = 'sent' WHERE id = 1");
  await processPrintQueue(db, { kitchen: failing(false), cashier: failing(false) });
  assert.equal(jobsOf(db, 'kitchen')[1].status, 'uncertain');
  let calls = 0;
  await processPrintQueue(db, {
    kitchen: { send: async () => void calls++ },
    cashier: { send: async () => void calls++ },
  });
  assert.equal(calls, 0);
});

test('10. Cuenta impresa sin pago: la atención sigue pendiente de cobro', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }),
  );
  requestBill(db, cashier, attentionId);
  assert.equal(computeAccount(db, attentionId).balance, 8000);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM payments').n, 0);
  assert.throws(() => closeAttention(db, cashier, attentionId), { code: 'BALANCE_NOT_ZERO' });
});

test('11. Pago con efectivo y tarjeta: cada parte conserva su medio sin duplicar la venta', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 2, destination: 'dine_in' }] }),
  );
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 6000 });
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 10000 });
  const account = computeAccount(db, attentionId);
  assert.equal(account.charges, 16000);
  assert.equal(account.balance, 0);
  closeAttention(db, cashier, attentionId);
  const day = db.get('SELECT id FROM business_days').id;
  const report = getReport(db, cashier, day);
  assert.equal(report.sales.net, 16000);
  assert.equal(report.collections.find((row: any) => row.method === 'cash').applied, 6000);
  assert.equal(report.collections.find((row: any) => row.method === 'card').applied, 10000);
});

test('11b. Reintento de pago tras respuesta perdida registra un solo abono', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 2, destination: 'dine_in' }] }),
  );
  const first = registerPayment(db, cashier, {
    clientRequestId: 'pago-parcial-1',
    attentionId,
    method: 'cash',
    cashTendered: 6000,
    targetAmount: 6000,
  });
  const second = registerPayment(db, cashier, {
    clientRequestId: 'pago-parcial-1',
    attentionId,
    method: 'cash',
    cashTendered: 6000,
    targetAmount: 6000,
  });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
  assert.equal(computeAccount(db, attentionId).balance, 10000);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM payments WHERE attention_id = ?', attentionId).n, 1);

  assert.throws(
    () =>
      registerPayment(db, cashier, {
        clientRequestId: 'pago-parcial-1',
        attentionId,
        method: 'card',
        amountPaid: 10000,
      }),
    { code: 'PAYMENT_REQUEST_CONFLICT' },
  );
  db.close();
});

test('12. Unión de mesas con abonos: consumos y pagos una sola vez, conservando el origen', () => {
  const { db, waiter, cashier, products } = setup();
  const a = received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  const b = received(submitOrder(db, waiter, { tableId: 2, lines: [{ productId: products.lata, quantity: 2, destination: 'dine_in' }] }));
  registerPayment(db, cashier, { attentionId: b.attentionId, method: 'cash', cashTendered: 1000 });
  const printed = db.get('SELECT COUNT(*) AS n FROM print_jobs').n;

  assert.throws(() => mergeAttentions(db, waiter, a.attentionId, b.attentionId), { code: 'FORBIDDEN' });
  mergeAttentions(db, cashier, a.attentionId, b.attentionId, 'Se juntaron');

  const view = getAttention(db, a.attentionId);
  assert.equal(view.items.length, 3);
  assert.equal(view.account.charges, 11000);
  assert.equal(view.account.applied, 1000);
  assert.equal(view.account.balance, 10000);
  assert.deepEqual(view.tables.map((t: any) => t.id).sort(), [1, 2]);
  assert.equal(view.orders.find((o: any) => o.id === b.orderId).origin_attention_id, b.attentionId);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM print_jobs').n, printed);

  // Un teléfono que aún conoce la atención anterior llega al resultado de la unión.
  const late = received(
    submitOrder(db, waiter, { attentionId: b.attentionId, lines: [{ productId: products.lata, quantity: 1, destination: 'dine_in' }] }),
  );
  assert.equal(late.attentionId, a.attentionId);
});

test('13. Producto agotado antes del pago: se anula sin devolución ficticia y cocina recibe aviso', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'dine_in' },
        { productId: products.lata, quantity: 1, destination: 'dine_in' },
      ],
    }),
  );
  const carne = getAttention(db, attentionId).items.find((item: any) => item.name === 'Carne al jugo');
  assert.throws(() => voidItem(db, waiter, carne.id, 'Sin disponibilidad'), { code: 'FORBIDDEN' });
  voidItem(db, cashier, carne.id, 'Sin disponibilidad');
  assert.equal(computeAccount(db, attentionId).charges, 1500);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM refunds').n, 0);
  assert.equal(getAttention(db, attentionId).items.length, 2);
  assert.ok(jobsOf(db, 'kitchen').some((job: any) => job.kind === 'void_notice' && /ANULACION/.test(job.payload)));
});

test('14. Producto agotado después del pago: se anula, se devuelve y se conserva la historia', () => {
  const { db, cashier, products } = setup();
  const { id: attentionId } = openAttention(db, cashier, { kind: 'takeaway' });
  received(
    submitOrder(db, cashier, {
      attentionId,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'takeaway', sides: ['Arroz', 'Puré'], extras: ['huevo'] },
        { productId: products.lata, quantity: 1, destination: 'takeaway' },
      ],
    }),
  );
  const view = getAttention(db, attentionId);
  const carne = view.items.find((item: any) => item.name === 'Carne al jugo');
  setExtraPrice(db, cashier, carne.extras[0].id, 1000);
  const payment = registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 11000 });
  assert.equal(computeAccount(db, attentionId).balance, 0);
  closeAttention(db, cashier, attentionId);

  // El plato incluye su recargo y su añadido: no quedan cobros huérfanos.
  const { voidedAmount } = voidItem(db, cashier, carne.id, 'Sin disponibilidad');
  assert.equal(voidedAmount, 9500);
  let account = computeAccount(db, attentionId);
  assert.equal(account.charges, 1500);
  assert.equal(account.balance, -9500);
  assert.equal(account.availableForRefund, 9500);
  assert.ok(listPending(db).some((entry) => entry.type === 'settlement'));

  assert.throws(
    () => registerRefund(db, cashier, { attentionId, paymentId: payment.id, amount: 9600, method: 'card', delivered: true, reason: 'x' }),
    { code: 'REFUND_EXCEEDS_AVAILABLE' },
  );
  registerRefund(db, cashier, { attentionId, paymentId: payment.id, itemId: carne.id, amount: 9500, method: 'cash', delivered: true, reason: 'Sin disponibilidad' });
  account = computeAccount(db, attentionId);
  assert.equal(account.balance, 0);
  assert.equal(account.availableForRefund, 0);
  assert.ok(!listPending(db).some((entry) => entry.type === 'settlement'));
  assert.throws(
    () => registerRefund(db, cashier, { attentionId, paymentId: payment.id, amount: 1, method: 'cash', delivered: true, reason: 'x' }),
    { code: 'REFUND_EXCEEDS_AVAILABLE' },
  );
  assert.equal(db.get("SELECT status FROM order_items WHERE id = ?", carne.id).status, 'voided');
  assert.equal(ledgerTotal(db, attentionId), account.charges);
});

test('14c. Para llevar anulado completo sin pago: deja de estar en curso y queda cancelado, con su historia', () => {
  const { db, cashier, products } = setup();
  const { id: attentionId } = openAttention(db, cashier, { kind: 'takeaway', label: 'Juan' });
  const { orderId } = received(
    submitOrder(db, cashier, { attentionId, lines: [{ productId: products.carne, quantity: 2, destination: 'takeaway' }] }),
  );
  const [first] = getAttention(db, attentionId).items;
  voidItem(db, cashier, first.id, 'Cliente desistió');
  assert.equal(getAttention(db, attentionId).status, 'open', 'aún queda una unidad vigente');
  voidOrder(db, cashier, orderId, 'Cliente desistió');

  const view = getAttention(db, attentionId);
  assert.equal(view.status, 'cancelled');
  assert.equal(view.close_reason, 'Cliente desistió');
  assert.equal(view.items.length, 2);
  assert.ok(!listActiveAttentions(db).some((attention) => attention.id === attentionId));
  assert.ok(listRecentAttentions(db).some((attention) => attention.id === attentionId));
  assert.ok(!listPending(db).some((entry) => entry.type === 'open_attention'));
});

test('14d. Para llevar anulado después de pagar: sigue en curso hasta devolver y entonces se cierra', () => {
  const { db, cashier, products } = setup();
  const { id: attentionId } = openAttention(db, cashier, { kind: 'takeaway' });
  received(submitOrder(db, cashier, { attentionId, lines: [{ productId: products.carne, quantity: 1, destination: 'takeaway' }] }));
  const payment = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 8000 });
  voidItem(db, cashier, getAttention(db, attentionId).items[0].id, 'Sin disponibilidad');
  assert.equal(getAttention(db, attentionId).status, 'open', 'todavía se le debe dinero al cliente');

  const refund = registerRefund(db, cashier, { attentionId, paymentId: payment.id, amount: 8000, method: 'cash', delivered: false, reason: 'Sin disponibilidad' });
  assert.equal(getAttention(db, attentionId).status, 'open', 'la devolución aún no se entrega');
  completeRefund(db, cashier, refund.id);
  assert.equal(getAttention(db, attentionId).status, 'closed');
});

test('13b. Anular todo un pedido: un solo aviso por destino, sin tocar otros pedidos ni repetir la anulación', () => {
  const { db, waiter, cashier, products } = setup();
  const first = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 2, destination: 'dine_in', extras: ['huevo'] },
        { productId: products.sour, quantity: 1, destination: 'dine_in' },
        { productId: products.lata, quantity: 1, destination: 'dine_in' },
      ],
    }),
  );
  const second = received(submitOrder(db, waiter, { attentionId: first.attentionId, lines: [{ productId: products.lata, quantity: 1, destination: 'dine_in' }] }));

  assert.throws(() => voidOrder(db, waiter, first.orderId, 'x'), { code: 'FORBIDDEN' });
  voidOrder(db, cashier, first.orderId, 'Cliente desistió');

  const notices = db.all("SELECT * FROM print_jobs WHERE kind = 'void_notice' ORDER BY id");
  assert.deepEqual(notices.map((job: any) => job.destination), ['kitchen', 'bar']);
  assert.match(notices[0].payload, /ANULACION[\s\S]*2 x Carne al jugo[\s\S]*Motivo: Cliente desistió/);
  assert.match(notices[1].payload, /BARMAN[\s\S]*1 x Pisco sour/);

  const account = computeAccount(db, first.attentionId);
  assert.equal(account.charges, 1500);
  assert.equal(account.pendingPrices, 0);
  assert.equal(ledgerTotal(db, first.attentionId), 1500);
  assert.ok(getAttention(db, first.attentionId).items.some((item: any) => item.order_id === second.orderId && item.status === 'active'));
  assert.throws(() => voidOrder(db, cashier, first.orderId, 'Otra vez'), { code: 'ALREADY_VOIDED' });
});

test('14e. Mesa con todo anulado: sigue abierta porque el grupo puede pedir otra cosa', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  voidItem(db, cashier, getAttention(db, attentionId).items[0].id, 'Sin disponibilidad');
  assert.equal(getAttention(db, attentionId).status, 'open');
});

test('14b. Una devolución pendiente no se declara como salida de efectivo', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  const payment = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 8000 });
  voidItem(db, cashier, getAttention(db, attentionId).items[0].id, 'Sin disponibilidad');
  registerRefund(db, cashier, { attentionId, paymentId: payment.id, amount: 8000, method: 'cash', delivered: false, reason: 'Sin disponibilidad' });
  const day = db.get('SELECT id FROM business_days').id;
  assert.equal(getReport(db, cashier, day).cashDrawer.expected, 58000);
  assert.throws(() => closeAttention(db, cashier, attentionId), { code: 'REFUND_PENDING' });
});

test('15. Cambiar el precio del menú no altera cuentas anteriores', () => {
  const { db, admin, waiter, products } = setup();
  const { attentionId } = received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  updateProduct(db, admin, products.carne, { price: 9999, name: 'Carne nueva' });
  const [item] = getAttention(db, attentionId).items;
  assert.equal(item.price, 8000);
  assert.equal(item.name, 'Carne al jugo');
  assert.equal(computeAccount(db, attentionId).charges, 8000);
});

test('16. Reporte cerrado y corrección posterior: el original no cambia y la corrección queda en el día siguiente', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  const payment = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 8000 });
  closeAttention(db, cashier, attentionId);
  const closed = closeDay(db, cashier, 58000);
  assert.equal(closed.cashDrawer.difference, 0);
  const firstDay = closed.day.id;
  const snapshot = JSON.stringify(getReport(db, cashier, firstDay));

  assert.throws(() => db.run('UPDATE business_days SET counted_cash = 1 WHERE id = ?', firstDay), /no se puede modificar/);
  assert.throws(() => db.run('DELETE FROM attentions WHERE id = ?', attentionId), /no se puede borrar/);

  const { id: secondDay } = openDay(db, cashier, 58000);
  voidItem(db, cashier, getAttention(db, attentionId).items[0].id, 'Error de cocina');
  registerRefund(db, cashier, { attentionId, paymentId: payment.id, amount: 8000, method: 'cash', delivered: true, reason: 'Error de cocina' });

  assert.equal(JSON.stringify(getReport(db, cashier, firstDay)), snapshot);
  const today = getReport(db, cashier, secondDay);
  assert.equal(today.sales.net, -8000);
  assert.equal(today.cashDrawer.expected, 50000);
  assert.ok(db.get("SELECT 1 FROM audit_log WHERE action = 'item.voided' AND attention_id = ?", attentionId));
});

test('17. Pedido cargado en caja durante una desconexión: se vincula sin duplicar y no se reenvía', () => {
  const { db, waiter, cashier, products } = setup();
  const { id: attentionId } = openAttention(db, waiter, { kind: 'dine_in', tableIds: [1] });
  const line = { productId: products.carne, quantity: 2, destination: 'dine_in' as const };
  const createdAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const manual = received(submitOrder(db, cashier, { attentionId, lines: [line] }));

  const phone = { clientRequestId: 'tel-1-offline', clientCreatedAt: createdAt, attentionId, lines: [line] };
  const first = submitOrder(db, waiter, phone);
  assert.equal(first.status, 'conflict');
  assert.ok('kind' in first && first.kind === 'possible_manual_duplicate');
  assert.equal(computeAccount(db, attentionId).charges, 16000);

  assert.ok('conflictId' in first);
  assert.deepEqual(listConflicts(db)[0].summary, ['2 x Carne al jugo']);
  resolveConflict(db, cashier, first.conflictId, { action: 'link', orderId: manual.orderId, reason: 'Ya cargado en caja' });
  const retry = received(submitOrder(db, waiter, phone));
  assert.equal(retry.status, 'reconciled');
  assert.equal(retry.orderId, manual.orderId);
  assert.equal(computeAccount(db, attentionId).charges, 16000);
  assert.equal(jobsOf(db, 'kitchen').length, 1);
});

test('17b. Pedido antiguo no se suma en silencio a un grupo nuevo de la misma mesa', () => {
  const { db, waiter, cashier, products } = setup();
  const createdAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const line = { productId: products.lata, quantity: 1, destination: 'dine_in' as const };
  const { id: oldGroup } = openAttention(db, waiter, { kind: 'dine_in', tableIds: [1] });
  closeAttention(db, cashier, oldGroup);
  const { id: newGroup } = openAttention(db, waiter, { kind: 'dine_in', tableIds: [1] });

  const byAttention = submitOrder(db, waiter, { clientRequestId: 'a', clientCreatedAt: createdAt, attentionId: oldGroup, lines: [line] });
  assert.equal(byAttention.status, 'conflict');
  const byTable = submitOrder(db, waiter, { clientRequestId: 'b', clientCreatedAt: createdAt, tableId: 1, lines: [line] });
  assert.equal(byTable.status, 'conflict');
  assert.equal(computeAccount(db, newGroup).charges, 0);

  assert.ok('conflictId' in byTable);
  resolveConflict(db, cashier, byTable.conflictId, { action: 'accept', attentionId: newGroup, reason: 'Sí era de este grupo' });
  assert.equal(computeAccount(db, newGroup).charges, 1500);
  assert.equal(submitOrder(db, waiter, { clientRequestId: 'b', clientCreatedAt: createdAt, tableId: 1, lines: [line] }).status, 'duplicate');
});

test('17c. Precio cambiado durante la desconexión: se usa el vigente y caja lo revisa', () => {
  const { db, waiter, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in', seenPrice: 7000 }] }),
  );
  const [item] = getAttention(db, attentionId).items;
  assert.equal(item.price, 8000);
  assert.equal(item.seen_price, 7000);
  assert.ok(listPending(db).some((entry) => entry.type === 'price_review'));
});

test('18. La cuenta imprime total sin propina, propina sugerida y total con propina', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 2, destination: 'dine_in' },
        { productId: products.sour, quantity: 1, destination: 'dine_in' },
      ],
    }),
  );
  const bill = requestBill(db, cashier, attentionId);
  assert.deepEqual([bill.totalWithoutTip, bill.suggestedTip, bill.totalWithTip], [20000, 2000, 22000]);
  const lines = bill.payload.split('\n');
  const position = (text: string) => lines.findIndex((line) => line.includes(text));
  assert.ok(position('Total sin propina: $20.000') >= 0);
  assert.ok(position('Propina sugerida (10%): $2.000') > position('Total sin propina'));
  assert.ok(position('Total con propina: $22.000') > position('Propina sugerida'));
});

function billOf20000() {
  const context = setup();
  const { attentionId } = received(
    submitOrder(context.db, context.waiter, {
      tableId: 1,
      lines: [
        { productId: context.products.carne, quantity: 2, destination: 'dine_in' },
        { productId: context.products.sour, quantity: 1, destination: 'dine_in' },
      ],
    }),
  );
  return { ...context, attentionId };
}

test('19. Propina incompleta: paga $21.000 de $20.000 y quedan $1.000 de propina', () => {
  const { db, cashier, attentionId } = billOf20000();
  const payment = registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 21000 });
  assert.deepEqual([payment.applied, payment.tip, payment.balance], [20000, 1000, 0]);
  closeAttention(db, cashier, attentionId);
});

test('19b. Sin propina y con la propina sugerida', () => {
  const none = billOf20000();
  assert.equal(registerPayment(none.db, none.cashier, { attentionId: none.attentionId, method: 'card', amountPaid: 20000 }).tip, 0);
  const full = billOf20000();
  assert.equal(registerPayment(full.db, full.cashier, { attentionId: full.attentionId, method: 'transfer', amountPaid: 22000 }).tip, 2000);
});

test('20. Pago menor que la cuenta: queda saldo, no hay propina y no se cierra', () => {
  const { db, cashier, attentionId } = billOf20000();
  const payment = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 19000 });
  assert.deepEqual([payment.applied, payment.tip, payment.balance], [19000, 0, 1000]);
  assert.throws(() => closeAttention(db, cashier, attentionId), { code: 'BALANCE_NOT_ZERO' });
});

test('21. Efectivo con vuelto: entrega $25.000, recibe $4.000 y quedan $1.000 de propina', () => {
  const { db, cashier, attentionId } = billOf20000();
  const payment = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 25000, changeGiven: 4000 });
  assert.deepEqual([payment.applied, payment.tip], [20000, 1000]);
  const day = db.get('SELECT id FROM business_days').id;
  const { cashDrawer, tips } = getReport(db, cashier, day);
  assert.equal(cashDrawer.expected, 50000 + 21000);
  assert.equal(tips.received, 1000);
});

test('21b. Efectivo mayor que la cuenta sin indicar vuelto: se rechaza para no inventar una propina', () => {
  const { db, cashier, attentionId } = billOf20000();
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 25000 }), { code: 'CHANGE_REQUIRED' });
  const left = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 25000, changeGiven: 0 });
  assert.equal(left.tip, 5000);
});

test('22. Cierre con pendientes: el cajero no cierra hasta que el gerente los revise con su perfil', () => {
  const { db, admin, cashier, attentionId } = billOf20000();
  assert.throws(() => closeDay(db, cashier, 50000), { code: 'PENDING_REVIEW_REQUIRED' });
  assert.throws(() => reviewPending(db, cashier, 'Yo mismo'), { code: 'FORBIDDEN' });
  reviewPending(db, admin, 'Mesa sigue comiendo; pasa a mañana');
  const report = closeDay(db, cashier, 50000);
  assert.equal(report.exceptions.pending.length, 1);
  assert.equal(report.exceptions.reviews.length, 1);

  // Siguen visibles al día siguiente, y un pendiente nuevo vuelve a requerir revisión.
  openDay(db, cashier, 50000);
  assert.ok(listPending(db).some((entry) => entry.type === 'open_attention' && entry.id === attentionId));
  assert.throws(() => closeDay(db, cashier, 50000), { code: 'PENDING_REVIEW_REQUIRED' });
});

test('22b. Si un pendiente ya revisado cambia de saldo antes de cerrar, exige nueva revisión', () => {
  const { db, admin, cashier, attentionId } = billOf20000();
  reviewPending(db, admin, 'Autorizado con saldo de $20.000');
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 5000, targetAmount: 5000 });
  assert.throws(() => closeDay(db, cashier, 55000), { code: 'PENDING_REVIEW_REQUIRED' });
  reviewPending(db, admin, 'Revisado nuevamente con saldo de $15.000');
  const report = closeDay(db, cashier, 55000);
  assert.equal(report.exceptions.reviews.length, 2);
  db.close();
});

test('23. Dos meseros en una misma mesa: misma atención y queda quién envió cada pedido', () => {
  const { db, waiter, waiter2, products } = setup();
  const line = { productId: products.lata, quantity: 1, destination: 'dine_in' as const };
  const first = received(submitOrder(db, waiter, { tableId: 1, lines: [line] }));
  const second = received(submitOrder(db, waiter2, { tableId: 1, lines: [line] }));
  assert.equal(first.attentionId, second.attentionId);
  const orders = getAttention(db, first.attentionId).orders;
  assert.deepEqual(orders.map((order: any) => order.created_by), [waiter.userId, waiter2.userId]);
});

test('23b. Un mesero envía justo después de que otro abrió la mesa: no es un conflicto', () => {
  const { db, waiter, waiter2, products } = setup();
  const line = { productId: products.lata, quantity: 1, destination: 'dine_in' as const };
  const pressedSend = new Date(Date.now() - 5_000).toISOString();
  const first = received(submitOrder(db, waiter, { tableId: 1, lines: [line] }));
  const second = submitOrder(db, waiter2, { clientRequestId: 'seguido', clientCreatedAt: pressedSend, tableId: 1, lines: [line] });
  assert.equal(second.status, 'received');
  assert.equal(computeAccount(db, first.attentionId).charges, 3000);
});

test('Atención cerrada a la que una corrección le deja saldo: se puede cobrar y vuelve a cuadrar', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }));
  const itemId = getAttention(db, attentionId).items[0].id;
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 8000 });
  closeAttention(db, cashier, attentionId);

  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 100 }), { code: 'ATTENTION_NOT_ACTIVE' });
  assert.throws(() => addExtra(db, waiter, itemId, 'Sin precio'), { code: 'ATTENTION_NOT_ACTIVE' });

  addExtra(db, cashier, itemId, 'Salsa olvidada', 1000);
  assert.ok(listPending(db).some((entry) => entry.type === 'settlement'));
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 1000 });
  assert.equal(computeAccount(db, attentionId).balance, 0);
  assert.ok(!listPending(db).some((entry) => entry.type === 'settlement'));
});

test('El libro de ventas coincide con la cuenta tras precios, añadidos, ajustes y anulaciones', () => {
  const { db, waiter, cashier, products } = setup();
  const { attentionId } = received(
    submitOrder(db, waiter, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'takeaway', sides: ['Arroz', 'Puré'], extras: ['huevo'] },
        { customName: 'Plato especial', quantity: 1, destination: 'dine_in' },
        { productId: products.lata, quantity: 1, destination: 'dine_in' },
      ],
    }),
  );
  const items = getAttention(db, attentionId).items;
  setExtraPrice(db, cashier, items[0].extras[0].id, 1000);
  setItemPrice(db, cashier, items[1].id, 6000);
  setItemPrice(db, cashier, items[0].id, 9000, 'Porción grande');
  const extra = addExtra(db, cashier, items[1].id, 'Salsa', 500);
  setExtraPrice(db, cashier, extra.id, 700, 'Corrección');
  voidItem(db, cashier, items[2].id, 'Cliente desistió');
  const account = computeAccount(db, attentionId);
  assert.equal(account.charges, 9000 + 500 + 1000 + 6000 + 700);
  assert.equal(ledgerTotal(db, attentionId), account.charges);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'item.price_adjusted'").n, 1);
});
