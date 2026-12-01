import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createPrinterDrivers } from '../src/printers/config.ts';
import { ticketLines, windowsPrinter } from '../src/printers/windows.ts';
import { PrinterError, processPrintQueue, requestBill } from '../src/services/printing.ts';
import { submitOrder } from '../src/services/orders.ts';
import { setup } from './helpers.ts';

test('Raster USB: tamaños enteros y fraccionarios respetan bandas de 128 puntos y sus bytes exactos', { skip: process.platform !== 'win32' }, () => {
  const helper = fileURLToPath(new URL('../scripts/windows-print.ps1', import.meta.url));
  for (const scale of [1, 1.25, 2, 4]) {
    const lines = ticketLines('Colación de pollo\n'.repeat(20), Math.floor(48 / scale));
    const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper], {
      windowsHide: true, encoding: 'utf8', timeout: 30_000,
      input: JSON.stringify({ renderOnly: true, fontScale: scale, lines }), maxBuffer: 2_000_000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const bytes = Buffer.from(JSON.parse(result.stdout).data, 'base64');
    assert.deepEqual([...bytes.subarray(0, 5)], [27, 64, 27, 97, 0]);
    let offset = 5;
    let totalHeight = 0;
    while (bytes[offset] === 29 && bytes[offset + 1] === 118) {
      assert.deepEqual([...bytes.subarray(offset, offset + 4)], [29, 118, 48, 0]);
      const width = bytes.readUInt16LE(offset + 4);
      const height = bytes.readUInt16LE(offset + 6);
      assert.equal(width, 72);
      assert.ok(height > 0 && height <= 24, `Banda demasiado alta: ${height}`);
      totalHeight += height;
      offset += 8 + width * height;
    }
    assert.equal(totalHeight, lines.length * Math.ceil(26 * scale));
    assert.deepEqual([...bytes.subarray(offset)], [27, 100, 4, 29, 86, 1]);
  }
});

test('Ticket USB: conserva español, limita el ancho y elimina controles de impresora', () => {
  assert.deepEqual(ticketLines('Colacio\u0301n con ñ\r\n\x1b@\x1dV\x00\tfin', 48), ['Colación con ñ', '@V    fin']);
  const lines = ticketLines('á'.repeat(100));
  assert.deepEqual(lines.map((line) => line.length), [48, 48, 4]);
  assert.equal(lines.join(''), 'á'.repeat(100));
  assert.deepEqual(ticketLines('uno\n\ndos\n'), ['uno', '', 'dos', '']);
  assert.throws(() => ticketLines('texto', 0));
});

test('USB: título de cocina en texto nativo doble y platos en raster', { skip: process.platform !== 'win32' }, () => {
  const helper = fileURLToPath(new URL('../scripts/windows-print.ps1', import.meta.url));
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper], {
    windowsHide: true, encoding: 'utf8', timeout: 30_000,
    input: JSON.stringify({ renderOnly: true, fontScale: 1, lines: ['COMANDA DE COCINA', 'Plato'], largeLines: [0] }),
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const bytes = Buffer.from(JSON.parse(result.stdout).data, 'base64');
  const heading = Buffer.from('COMANDA DE COCINA\n', 'ascii');
  assert.deepEqual([...bytes.subarray(5, 8)], [27, 33, 48]);
  assert.deepEqual(bytes.subarray(8, 8 + heading.length), heading);
  assert.deepEqual([...bytes.subarray(8 + heading.length, 11 + heading.length)], [27, 33, 0]);
  let offset = 11 + heading.length;
  const heights: number[] = [];
  while (bytes[offset] === 29 && bytes[offset + 1] === 118) {
    const height = bytes.readUInt16LE(offset + 6);
    heights.push(height);
    offset += 8 + 72 * height;
  }
  assert.deepEqual(heights, [24, 2]);
});

test('Cada impresora tiene configuración propia; cocina no cambia al conectar caja por USB', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'restaurante-impresoras-'));
  try {
    const drivers = createPrinterDrivers(directory, {
      PRINTER_DRIVER: 'file', PRINTER_CASHIER_DRIVER: 'windows', PRINTER_CASHIER_NAME: '',
    });
    await drivers.kitchen.send('Comanda cocina');
    assert.match(readFileSync(join(directory, 'impresora-cocina.txt'), 'utf8'), /Comanda cocina/);
    await assert.rejects(drivers.cashier.send('Cuenta'), (error: unknown) => error instanceof PrinterError && error.definitelyNotPrinted);
    assert.throws(() => createPrinterDrivers(directory, { PRINTER_DRIVER: 'desconocido' }), /desconocido/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('La espera de reintento y los resultados inciertos bloquean ambas salidas si comparten impresora', async () => {
  const { db, cashier, products } = setup();
  try {
    const result = submitOrder(db, cashier, { tableId: 1, lines: [
      { productId: products.carne, quantity: 1, destination: 'dine_in' },
      { productId: products.sour, quantity: 1, destination: 'dine_in' },
    ] });
    assert.ok('orderId' in result);
    const sent: string[] = [];
    const shared = { queueKey: 'same', send: async (payload: string) => { sent.push(payload); throw new PrinterError('Sin papel', true); } };
    await processPrintQueue(db, { kitchen: shared, cashier: shared });
    assert.equal(sent.length, 1);
    await processPrintQueue(db, { kitchen: shared, cashier: shared });
    assert.equal(sent.length, 1, 'no debe adelantarse el trabajo posterior durante la espera');
    db.run("UPDATE print_jobs SET status='uncertain', retryable=0 WHERE id=(SELECT MIN(id) FROM print_jobs)");
    await processPrintQueue(db, { kitchen: shared, cashier: shared });
    assert.equal(sent.length, 1, 'un resultado incierto requiere revisión antes de continuar');
    db.run("UPDATE print_jobs SET status='resolved' WHERE status='uncertain'");
    await processPrintQueue(db, { kitchen: shared, cashier: shared });
    assert.equal(sent.length, 2);
  } finally { db.close(); }
});

test('Cola: cocina, barman y cuenta respetan la configuración de impresoras', async () => {
  const { db, cashier, products } = setup();
  const directory = mkdtempSync(join(tmpdir(), 'restaurante-destinos-'));
  try {
    const result = submitOrder(db, cashier, {
      tableId: 1,
      lines: [
        { productId: products.carne, quantity: 1, destination: 'dine_in' },
        { productId: products.sour, quantity: 1, destination: 'dine_in' },
      ],
    });
    assert.ok('attentionId' in result);
    requestBill(db, cashier, result.attentionId);
    await processPrintQueue(db, createPrinterDrivers(directory, { PRINTER_DRIVER: 'file' }));
    const kitchen = readFileSync(join(directory, 'impresora-cocina.txt'), 'utf8');
    const cashierText = readFileSync(join(directory, 'impresora-caja.txt'), 'utf8');
    assert.match(kitchen, /Carne al jugo/);
    assert.match(kitchen, /Pisco sour/);
    assert.doesNotMatch(kitchen, /Total sin propina/);
    assert.match(cashierText, /BARMAN/);
    assert.match(cashierText, /Pisco sour/);
    assert.match(cashierText, /CUENTA CLIENTE/);
    assert.match(cashierText, /CUENTA COMERCIO/);
    assert.match(cashierText, /Total sin propina/);
    assert.equal(db.get("SELECT COUNT(*) AS n FROM print_jobs WHERE status = 'sent'").n, 4);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('USB: una cola inexistente falla antes de enviar y conserva el pedido con incidencia', { skip: process.platform !== 'win32' }, async () => {
  const { db, cashier, products } = setup();
  try {
    const result = submitOrder(db, cashier, { tableId: 1, lines: [{ productId: products.sour, quantity: 1, destination: 'dine_in' }] });
    assert.ok('orderId' in result);
    const missing = windowsPrinter('Restaurante-prueba-inexistente-85fd5a5c');
    await processPrintQueue(db, { kitchen: missing, cashier: missing });
    const job = db.get('SELECT status, retryable, last_error FROM print_jobs');
    assert.equal(job.status, 'error');
    assert.equal(job.retryable, 1);
    assert.ok(job.last_error);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 1);
  } finally { db.close(); }
});
