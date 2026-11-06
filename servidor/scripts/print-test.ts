import { windowsPrinter } from '../src/printers/windows.ts';

const name = process.env.PRINTER_CASHIER_NAME ?? 'POS80 USB';
await windowsPrinter(name).send([
  'RESTAURANTE - PRUEBA POS80 USB',
  '------------------------------------------',
  new Date().toLocaleString('es-CL'),
  '',
  'Conexión USB desde el programa prototipo',
  'Tildes y eñe: á é í ó ú ü ñ Ñ ¿Qué tal?',
  '',
  '1 x Colación de pollo                $5.500',
  '    Entrada: Ensalada Chilena',
  '    Arroz + Puré / Para llevar',
  '    Observación: sin sal',
  'Recargo para llevar                    $500',
  '',
  'Total sin propina:                   $6.000',
  'Propina sugerida (10%):                $600',
  'Total con propina:                   $6.600',
  '',
  'PRUEBA - NO ES UNA VENTA',
].join('\n'));
console.log(`Ticket de prueba enviado a la cola de Windows: ${name}. Comprueba el papel.`);
