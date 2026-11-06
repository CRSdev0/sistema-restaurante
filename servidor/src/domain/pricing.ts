// Reglas de cálculo puras: sin base de datos, en pesos enteros.

export const MAX_SIDES = 2;

export type Destination = 'dine_in' | 'takeaway';

/** El recargo aplica solo a un plato para llevar con dos acompañamientos. */
export function takeawaySurcharge(destination: Destination, sidesCount: number, amount: number): number {
  return destination === 'takeaway' && sidesCount === MAX_SIDES ? amount : 0;
}

/** Propina sugerida al peso entero más cercano; no se redondea a decenas ni centenas. */
export function suggestedTip(total: number, percent: number): number {
  return Math.round((total * percent) / 100);
}

/**
 * Separa lo pagado entre la cuenta y la propina. La propina nace solo de lo que
 * excede lo que se está cobrando; un pago menor es un pago parcial, nunca propina negativa.
 */
export function splitPayment(paid: number, due: number): { applied: number; tip: number } {
  const applied = Math.min(paid, due);
  return { applied, tip: paid - applied };
}

/** Divide un importe en partes iguales; el sobrante del redondeo va a la última parte. */
export function splitEqually(amount: number, parts: number): number[] {
  const share = Math.floor(amount / parts);
  const result = new Array<number>(parts).fill(share);
  result[parts - 1] = share + (amount - share * parts);
  return result;
}

/** Reparte propinas en partes iguales. El sobrante no se asigna: su regla sigue pendiente. */
export function splitTips(total: number, participants: number): { share: number; remainder: number } {
  const share = Math.floor(total / participants);
  return { share, remainder: total - share * participants };
}

export function formatPesos(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}$${Math.abs(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}
