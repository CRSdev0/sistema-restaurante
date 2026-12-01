/** Calcula el vuelto sin inventar uno cuando falta el monto o la parte por cobrar. */
export function cashChange(tendered, due) {
  if (tendered === null || due === null || due <= 0) return null;
  return Math.max(0, tendered - due);
}
