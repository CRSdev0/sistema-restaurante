import { type Db, nowIso } from '../db/database.ts';
import { DomainError, notFound } from '../errors.ts';
import { formatPesos, suggestedTip } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';
import { attentionLabel, computeAccount, requireAttention } from './attentions.ts';
import { assertSelectionIsUnambiguous } from './payments.ts';

export type PrintDestination = 'kitchen' | 'bar' | 'cashier';
export type PhysicalPrinter = 'kitchen' | 'cashier';

/** Salida física de cada destino: la comanda del barman sale por la impresora de caja. */
export const PRINTER_FOR: Record<PrintDestination, PhysicalPrinter> = {
  kitchen: 'kitchen',
  bar: 'cashier',
  cashier: 'cashier',
};

const HEADERS: Record<'kitchen' | 'bar', string> = { kitchen: 'COMANDA DE COCINA', bar: '*** BARMAN ***' };

export class PrinterError extends Error {
  /** true solo si es seguro que no salió papel; permite reintentar sin duplicar. */
  definitelyNotPrinted: boolean;

  constructor(message: string, definitelyNotPrinted: boolean) {
    super(message);
    this.definitelyNotPrinted = definitelyNotPrinted;
  }
}

export interface PrinterDriver {
  send(text: string): Promise<void>;
}

function addJob(
  db: Db,
  job: { destination: PrintDestination; kind: 'order' | 'void_notice' | 'bill'; attentionId: number; orderId?: number; payload: string },
): number {
  const now = nowIso();
  return db.run(
    `INSERT INTO print_jobs (destination, kind, attention_id, order_id, payload, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    job.destination,
    job.kind,
    job.attentionId,
    job.orderId ?? null,
    job.payload,
    now,
    now,
  );
}

function clock(): string {
  return new Date().toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
}

/** Agrupa unidades idénticas; las que difieren en preparación siguen separadas. */
function renderUnits(db: Db, units: any[]): string[] {
  const groups = new Map<string, { unit: any; extras: string[]; count: number }>();
  for (const unit of units) {
    const extras = db
      .all<{ description: string }>("SELECT description FROM item_extras WHERE item_id = ? AND status = 'active' ORDER BY id", unit.id)
      .map((extra) => extra.description);
    const key = JSON.stringify([unit.name, unit.starter, unit.sides_json, unit.notes, unit.destination, extras]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { unit, extras, count: 1 });
  }
  const lines: string[] = [];
  for (const { unit, extras, count } of groups.values()) {
    lines.push(`${count} x ${unit.name}`);
    if (unit.starter) lines.push(`    Entrada: ${unit.starter}`);
    const sides: string[] = JSON.parse(unit.sides_json);
    if (sides.length > 0) lines.push(`    Acomp: ${sides.join(' + ')}`);
    lines.push(`    ${unit.destination === 'takeaway' ? 'PARA LLEVAR' : 'Mesa'}`);
    if (unit.notes) lines.push(`    Obs: ${unit.notes}`);
    for (const extra of extras) lines.push(`    + ${extra}`);
  }
  return lines;
}

/** La comanda agrupa cada destino y suma sus entradas sin perder observaciones. */
function renderKitchen(db: Db, attentionId: number, units: any[]): string[] {
  const attention = requireAttention(db, attentionId);
  const label = attentionLabel(db, attentionId);
  const lines: string[] = [];
  for (const destination of ['dine_in', 'takeaway'] as const) {
    const selected = units.filter((unit) => unit.destination === destination);
    if (!selected.length) continue;
    if (lines.length) lines.push('');
    if (destination === 'dine_in') lines.push(label);
    else if (attention.kind === 'takeaway') lines.push(attention.label ? `${attention.label} - Para llevar` : label);
    else lines.push(`Para llevar (${label})`);

    const groups = new Map<string, { unit: any; extras: string[]; count: number }>();
    const starters = new Map<string, number>();
    for (const unit of selected) {
      const extras = db.all<{ description: string }>("SELECT description FROM item_extras WHERE item_id = ? AND status = 'active' ORDER BY id", unit.id).map((extra) => extra.description);
      const key = JSON.stringify([unit.name, unit.sides_json, unit.notes, extras]);
      const group = groups.get(key);
      if (group) group.count++;
      else groups.set(key, { unit, extras, count: 1 });
      if (unit.starter) starters.set(unit.starter, (starters.get(unit.starter) ?? 0) + 1);
    }
    for (const { unit, extras, count } of groups.values()) {
      const sides: string[] = JSON.parse(unit.sides_json);
      lines.push(`${count} x ${unit.name}${sides.length ? ` -> ${sides.join(' + ')}` : ''}`);
      if (unit.notes) lines.push(`    Obs: ${unit.notes}`);
      for (const extra of extras) lines.push(`    + ${extra}`);
    }
    for (const [starter, count] of starters) lines.push(`${count} x ${starter}`);
  }
  return lines;
}

/** Comandas de un pedido, una por destino. Las bebidas normales no generan impresión. */
export function enqueueOrderTickets(db: Db, orderId: number): number[] {
  const order = db.get('SELECT * FROM orders WHERE id = ?', orderId);
  const units = db.all("SELECT * FROM order_items WHERE order_id = ? AND status = 'active' ORDER BY id", orderId);
  const jobs: number[] = [];
  for (const destination of ['kitchen', 'bar'] as const) {
    const selected = units.filter((unit) => unit.print_destination === destination);
    if (selected.length === 0) continue;
    const payload = [
      HEADERS[destination],
      ...(destination === 'bar' ? [`Pedido #${orderId} - ${attentionLabel(db, order.attention_id)}`, clock()] : []),
      '',
      ...(destination === 'kitchen' ? renderKitchen(db, order.attention_id, selected) : renderUnits(db, selected)),
    ].join('\n');
    jobs.push(addJob(db, { destination, kind: 'order', attentionId: order.attention_id, orderId, payload }));
  }
  return jobs;
}

/** Aviso identificable de que algo ya enviado quedó anulado: uno por destino, con todas sus unidades. */
export function enqueueVoidNotice(db: Db, items: any[], reason: string): void {
  for (const destination of ['kitchen', 'bar'] as const) {
    const selected = items.filter((item) => item.print_destination === destination);
    if (selected.length === 0) continue;
    const counts = new Map<string, number>();
    for (const item of selected) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
    const { order_id: orderId, attention_id: attentionId } = selected[0];
    const payload = [
      HEADERS[destination],
      '*** ANULACION ***',
      `Pedido #${orderId} - ${attentionLabel(db, attentionId)}`,
      clock(),
      '',
      ...[...counts].map(([name, count]) => `${count} x ${name}`),
      `Motivo: ${reason}`,
    ].join('\n');
    addJob(db, { destination, kind: 'void_notice', attentionId, orderId, payload });
  }
}

/** Imprime la cuenta vigente. Imprimirla no registra ningún pago. */
export function requestBill(db: Db, actor: Actor, attentionId: number, itemIds?: number[]) {
  assertCan(db, actor, 'attention.bill');
  return db.tx(() => {
    const attention = requireAttention(db, attentionId);
    if (attention.status !== 'open' && attention.status !== 'bill_requested') {
      throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención no está abierta');
    }
    const account = computeAccount(db, attentionId);
    if (account.pendingPrices > 0) {
      throw new DomainError('PRICES_PENDING', 'Completa los precios pendientes antes de emitir la cuenta', 409, account);
    }
    let units = db.all("SELECT * FROM order_items WHERE attention_id = ? AND status = 'active' ORDER BY id", attentionId);
    if (itemIds) {
      assertSelectionIsUnambiguous(db, attentionId);
      if (!itemIds.length || new Set(itemIds).size !== itemIds.length) throw new DomainError('INVALID_SELECTION', 'Selecciona productos sin repetir');
      units = units.filter((unit) => itemIds.includes(unit.id));
      if (units.length !== itemIds.length) throw new DomainError('INVALID_SELECTION', 'Hay productos que ya no están disponibles');
      for (const unit of units) if (db.get('SELECT 1 FROM payment_items WHERE item_id = ?', unit.id)) throw new DomainError('ITEM_ALREADY_PAID', `«${unit.name}» ya fue pagado`, 409);
    }
    const amount = itemIds ? units.reduce((sum, unit) => sum + unit.price + unit.surcharge + db.get("SELECT COALESCE(SUM(price), 0) AS n FROM item_extras WHERE item_id = ? AND status = 'active'", unit.id).n, 0) : account.charges;
    if (itemIds && amount > account.balance) throw new DomainError('OVERCHARGE', 'La selección supera el saldo pendiente', 409);
    const percent = Number(db.get("SELECT value FROM settings WHERE key = 'tip_percent'").value);
    const tip = suggestedTip(amount, percent);
    const totals = { totalWithoutTip: amount, suggestedTip: tip, totalWithTip: amount + tip };
    const lines = [`${itemIds ? 'CUENTA POR SEPARADO' : 'CUENTA'} - ${attentionLabel(db, attentionId)}`, clock(), ''];
    for (const unit of units) {
      lines.push(`${unit.name}  ${formatPesos(unit.price)}`);
      if (unit.surcharge > 0) lines.push(`    Recargo para llevar  ${formatPesos(unit.surcharge)}`);
      const extras = db.all("SELECT * FROM item_extras WHERE item_id = ? AND status = 'active' ORDER BY id", unit.id);
      for (const extra of extras) lines.push(`    + ${extra.description}  ${formatPesos(extra.price)}`);
    }
    lines.push('', `Total sin propina: ${formatPesos(totals.totalWithoutTip)}`);
    lines.push(`Propina sugerida (${percent}%): ${formatPesos(totals.suggestedTip)}`);
    lines.push(`Total con propina: ${formatPesos(totals.totalWithTip)}`);
    if (!itemIds && account.applied > 0) {
      lines.push('', `Pagado: ${formatPesos(account.applied)}`, `Saldo sin propina: ${formatPesos(account.balance)}`);
    }

    db.run("UPDATE attentions SET status = 'bill_requested' WHERE id = ?", attentionId);
    const jobId = addJob(db, { destination: 'cashier', kind: 'bill', attentionId, payload: lines.join('\n') });
    audit(db, actor, 'attention.bill_printed', { entity: 'attention', entityId: attentionId, attentionId, after: totals });
    return { jobId, ...totals, payload: lines.join('\n') };
  });
}

export function listPrintJobs(db: Db, status?: string) {
  return status
    ? db.all('SELECT * FROM print_jobs WHERE status = ? ORDER BY id DESC LIMIT 200', status)
    : db.all('SELECT * FROM print_jobs ORDER BY id DESC LIMIT 200');
}

/** Reimpresión manual, identificada como copia. El trabajo con incidencia queda resuelto. */
export function reprintJob(db: Db, actor: Actor, jobId: number): { id: number } {
  assertCan(db, actor, 'print.manage');
  return db.tx(() => {
    const job = db.get('SELECT * FROM print_jobs WHERE id = ?', jobId);
    if (!job) throw notFound('El trabajo de impresión');
    if (job.status === 'pending' || job.status === 'processing') {
      throw new DomainError('JOB_IN_PROGRESS', 'Ese trabajo todavía se está imprimiendo');
    }
    const now = nowIso();
    const id = db.run(
      `INSERT INTO print_jobs (destination, kind, attention_id, order_id, payload, status, is_copy, copy_of, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?)`,
      job.destination,
      job.kind,
      job.attention_id,
      job.order_id,
      job.is_copy ? job.payload : `*** COPIA ***\n${job.payload}`,
      jobId,
      now,
      now,
    );
    if (job.status === 'error' || job.status === 'uncertain') {
      db.run("UPDATE print_jobs SET status = 'resolved', updated_at = ? WHERE id = ?", now, jobId);
    }
    audit(db, actor, 'print.reprinted', { entity: 'print_job', entityId: id, attentionId: job.attention_id, after: { copyOf: jobId } });
    return { id };
  });
}

/** Cierra una incidencia sin imprimir, por ejemplo si se confirmó que el papel sí salió. */
export function dismissJob(db: Db, actor: Actor, jobId: number, reason: string): void {
  assertCan(db, actor, 'print.manage');
  db.tx(() => {
    const job = db.get('SELECT * FROM print_jobs WHERE id = ?', jobId);
    if (!job) throw notFound('El trabajo de impresión');
    if (job.status !== 'error' && job.status !== 'uncertain') {
      throw new DomainError('JOB_NOT_FAILED', 'Ese trabajo no tiene una incidencia abierta');
    }
    db.run("UPDATE print_jobs SET status = 'resolved', updated_at = ? WHERE id = ?", nowIso(), jobId);
    audit(db, actor, 'print.dismissed', { entity: 'print_job', entityId: jobId, attentionId: job.attention_id, reason });
  });
}

/** Tras un reinicio, lo que estaba imprimiéndose pudo haber salido: nunca se reintenta a ciegas. */
export function recoverInterruptedJobs(db: Db): void {
  db.run(
    "UPDATE print_jobs SET status = 'uncertain', retryable = 0, last_error = ?, updated_at = ? WHERE status = 'processing'",
    'El programa se detuvo durante la impresión; revisar si salió el papel',
    nowIso(),
  );
}

const RETRY_MS = 15_000;

/** Envía los trabajos en orden. Solo reintenta cuando es seguro que no salió papel. */
export async function processPrintQueue(db: Db, drivers: Record<PhysicalPrinter, PrinterDriver>): Promise<number> {
  const retryBefore = new Date(Date.now() - RETRY_MS).toISOString();
  const jobs = db.all(
    `SELECT * FROM print_jobs
     WHERE status = 'pending' OR (status = 'error' AND retryable = 1 AND updated_at <= ?)
     ORDER BY id`,
    retryBefore,
  );
  const blocked = new Set<PhysicalPrinter>();
  let processed = 0;
  for (const job of jobs) {
    const printer = PRINTER_FOR[job.destination as PrintDestination];
    if (blocked.has(printer)) continue;
    db.run("UPDATE print_jobs SET status = 'processing', updated_at = ? WHERE id = ?", nowIso(), job.id);
    const attempt = db.run('INSERT INTO print_attempts (job_id, started_at) VALUES (?, ?)', job.id, nowIso());
    try {
      await drivers[printer].send(job.payload);
      db.run("UPDATE print_jobs SET status = 'sent', retryable = 0, last_error = NULL, updated_at = ? WHERE id = ?", nowIso(), job.id);
      db.run("UPDATE print_attempts SET finished_at = ?, result = 'sent' WHERE id = ?", nowIso(), attempt);
    } catch (error) {
      const definite = error instanceof PrinterError && error.definitelyNotPrinted;
      const message = error instanceof Error ? error.message : String(error);
      db.run(
        'UPDATE print_jobs SET status = ?, retryable = ?, last_error = ?, updated_at = ? WHERE id = ?',
        definite ? 'error' : 'uncertain',
        definite ? 1 : 0,
        message,
        nowIso(),
        job.id,
      );
      db.run('UPDATE print_attempts SET finished_at = ?, result = ?, error = ? WHERE id = ?', nowIso(), definite ? 'error' : 'uncertain', message, attempt);
      // Si la impresora falla, no se adelantan comandas posteriores a la que quedó trabada.
      blocked.add(printer);
    }
    processed++;
  }
  return processed;
}
