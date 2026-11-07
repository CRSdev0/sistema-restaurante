import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrinterError, type PhysicalPrinter, type PrinterDriver } from '../services/printing.ts';
import { windowsPrinter } from './windows.ts';

export function createPrinterDrivers(dataDir: string, env: NodeJS.ProcessEnv = process.env): Record<PhysicalPrinter, PrinterDriver> {
  const driver = (printer: PhysicalPrinter, label: string): PrinterDriver => {
    const prefix = `PRINTER_${printer.toUpperCase()}`;
    const kind = env[`${prefix}_DRIVER`] ?? env.PRINTER_DRIVER;
    if (kind === 'windows') return windowsPrinter(env[`${prefix}_NAME`] ?? '', printer === 'kitchen' ? 2 : 1);
    if (kind === 'file') return { async send(text) {
      appendFileSync(join(dataDir, `impresora-${label}.txt`), `${text}\n\n----------\n\n`);
    } };
    if (kind && kind !== 'unconfigured') throw new Error(`Controlador de impresión desconocido: ${kind}`);
    return { async send() { throw new PrinterError(`La impresora de ${label} no está configurada`, true); } };
  };
  return { kitchen: driver('kitchen', 'cocina'), cashier: driver('cashier', 'caja') };
}
