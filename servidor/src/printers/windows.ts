import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PrinterError, type PrinterDriver } from '../services/printing.ts';

const HELPER = fileURLToPath(new URL('../../scripts/windows-print.ps1', import.meta.url));

/** El texto del usuario nunca puede convertirse en órdenes ESC/POS. */
export function ticketLines(text: string, columns = 48): string[] {
  if (!Number.isInteger(columns) || columns < 1) throw new Error('Ancho de ticket inválido');
  return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
    .split('\n').flatMap((line) => {
      const chars = Array.from(line);
      if (chars.length === 0) return [''];
      const wrapped: string[] = [];
      while (chars.length > 0) wrapped.push(chars.splice(0, columns).join(''));
      return wrapped;
    });
}

/** Windows recibe un ticket raster ESC/POS: tildes y ñ no dependen de la página de códigos. */
export function windowsPrinter(printerName: string, fontScale = 1): PrinterDriver {
  return {
    queueKey: `windows:${printerName.trim().toLocaleLowerCase('en-US')}`,
    async send(text) {
      if (process.platform !== 'win32') throw new PrinterError('La impresión USB de Windows requiere Windows', true);
      if (!printerName.trim()) throw new PrinterError('Falta el nombre de la impresora de Windows', true);
      if (!Number.isFinite(fontScale) || fontScale < 0.5 || fontScale > 4) throw new PrinterError('Tamaño de letra inválido', true);
      const rawHeader = text.replace(/^\*\*\* COPIA \*\*\*\r?\n/, '').split(/\r?\n/, 1)[0]?.trim() ?? '';
      const isBarTicket = rawHeader === '*** BARMAN ***';
      const effectiveScale = isBarTicket ? Math.max(fontScale, 2) : fontScale;
      const lines = ticketLines(text, Math.floor(48 / effectiveScale));
      // Encabezados del sistema y título de Emma Restaurant usan letra doble; también en copias.
      const headerIndex = lines[0] === '*** COPIA ***' ? 1 : 0;
      const largeLines: number[] = [];
      if (['COMANDA COCINA', 'COMANDA DE COCINA', '*** BARMAN ***', 'EMMA RESTAURANT', 'CUENTA CLIENTE', 'CUENTA COMERCIO'].includes(lines[headerIndex])) {
        largeLines.push(headerIndex);
      }
      const input = JSON.stringify({ printerName, fontScale: effectiveScale, lines, largeLines });
      await new Promise<void>((resolve, reject) => {
        const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER], {
          windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        });
        let output = '';
        let diagnostics = '';
        const timer = setTimeout(() => child.kill(), 30_000);
        child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk) => { diagnostics += chunk; });
        child.stdin.on('error', () => {}); // Un cierre anticipado se resuelve en close/error.
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(new PrinterError(`No se pudo iniciar la impresión: ${error.message}`, true));
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          try {
            const result = JSON.parse(output.trim());
            if (code === 0 && result.ok === true && Number.isInteger(result.jobId) && result.jobId > 0) {
              resolve();
            } else {
              reject(new PrinterError(result.message ?? 'Windows rechazó la impresión', result.definitelyNotPrinted === true));
            }
          } catch {
            // Si el proceso se interrumpe, Windows pudo haber recibido el ticket.
            reject(new PrinterError(`Resultado de impresión incierto. Revisa el papel y la cola de Windows. ${diagnostics.slice(0, 300)}`, false));
          }
        });
        child.stdin.end(input, 'utf8');
      });
    },
  };
}
