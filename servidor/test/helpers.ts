import { Db } from '../src/db/database.ts';
import { type Actor, createUser, type Role } from '../src/services/auth.ts';
import { createProduct } from '../src/services/catalog.ts';
import { openDay } from '../src/services/day.ts';

export function setup(options: { openDay?: boolean } = {}) {
  const db = new Db(':memory:');
  const root: Actor = { userId: 0, name: 'root', role: 'admin', deviceId: 1 };
  const first = db.run(
    "INSERT INTO users (name, role, created_at) VALUES ('Administrador', 'admin', '2026-01-01T00:00:00.000Z')",
  );
  root.userId = first;

  const makeActor = (name: string, role: Role, deviceId: number | null): Actor => {
    const { id } = createUser(db, root, { name, role, pin: '1234' });
    return { userId: id, name, role, deviceId };
  };
  const phone = db.run(
    "INSERT INTO devices (name, token_hash, authorized_at) VALUES ('Teléfono', 'hash-telefono', '2026-01-01T00:00:00.000Z')",
  );
  const admin = root;
  const cashier = makeActor('Cajera', 'cashier', 1);
  const waiter = makeActor('Mesero Uno', 'waiter', phone);
  const waiter2 = makeActor('Mesero Dos', 'waiter', phone);

  const product = (name: string, kind: Parameters<typeof createProduct>[2]['kind'], price: number, defaultSides?: string[], sidesChangeable?: boolean) =>
    createProduct(db, admin, { name, category: kind, kind, price, defaultSides, sidesChangeable }).id;

  const products = {
    carne: product('Carne al jugo', 'carta', 8000),
    fijo: product('Lomo a lo pobre', 'carta', 10000, ['Papas fritas', 'Arroz'], false),
    colacion: product('Colación del día', 'colacion', 5000),
    sour: product('Pisco sour', 'bebestible_especial', 4000),
    lata: product('Bebida en lata', 'bebida', 1500),
  };

  if (options.openDay !== false) openDay(db, cashier, 50000);
  return { db, admin, cashier, waiter, waiter2, products };
}

/** Suma del libro de ventas por atención: debe coincidir siempre con la cuenta derivada. */
export function ledgerTotal(db: Db, attentionId: number): number {
  return db.get(
    `SELECT COALESCE(SUM(l.amount), 0) AS amount FROM sales_ledger l
     JOIN order_items i ON i.id = l.item_id WHERE i.attention_id = ?`,
    attentionId,
  ).amount;
}
