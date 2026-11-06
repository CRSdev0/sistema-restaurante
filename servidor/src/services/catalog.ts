import type { Db } from '../db/database.ts';
import { invalid, notFound } from '../errors.ts';
import { MAX_SIDES } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';

export type ProductKind = 'colacion' | 'carta' | 'bebestible_especial' | 'bebida' | 'otro';

export type ProductInput = {
  name: string;
  category: string;
  kind: ProductKind;
  price: number;
  defaultSides?: string[];
  sidesChangeable?: boolean;
};

const PRINT_DESTINATION: Record<ProductKind, 'kitchen' | 'bar' | 'none'> = {
  colacion: 'kitchen',
  carta: 'kitchen',
  otro: 'kitchen',
  bebestible_especial: 'bar',
  bebida: 'none',
};

export const isFood = (kind: string): boolean => kind === 'colacion' || kind === 'carta' || kind === 'otro';

export function assertValidSides(db: Db, sides: string[]): void {
  if (sides.length > MAX_SIDES) {
    throw invalid('TOO_MANY_SIDES', `Se pueden combinar como máximo ${MAX_SIDES} acompañamientos`);
  }
  for (const side of sides) {
    if (!db.get('SELECT 1 FROM sides WHERE name = ? AND active = 1', side)) {
      throw invalid('UNKNOWN_SIDE', `El acompañamiento «${side}» no existe`);
    }
  }
}

export function createProduct(db: Db, actor: Actor, input: ProductInput): { id: number } {
  assertCan(db, actor, 'catalog.manage');
  const sides = input.defaultSides ?? [];
  if (sides.length > 0 && !isFood(input.kind)) throw invalid('SIDES_NOT_ALLOWED', 'Solo la comida lleva acompañamientos');
  assertValidSides(db, sides);
  return db.tx(() => {
    const id = db.run(
      `INSERT INTO products (name, category, kind, price, print_destination, sides_changeable)
       VALUES (?, ?, ?, ?, ?, ?)`,
      input.name,
      input.category,
      input.kind,
      input.price,
      PRINT_DESTINATION[input.kind],
      input.sidesChangeable === false ? 0 : 1,
    );
    sides.forEach((side, position) => {
      db.run('INSERT INTO product_default_sides (product_id, side_name, position) VALUES (?, ?, ?)', id, side, position);
    });
    audit(db, actor, 'product.created', { entity: 'product', entityId: id, after: input });
    return { id };
  });
}

/** Cambiar el catálogo no altera ventas anteriores: cada consumo guardó su nombre y precio. */
export function updateProduct(
  db: Db,
  actor: Actor,
  productId: number,
  changes: { name?: string; category?: string; price?: number; active?: boolean; sidesChangeable?: boolean },
): void {
  assertCan(db, actor, 'catalog.manage');
  db.tx(() => {
    const before = db.get('SELECT * FROM products WHERE id = ?', productId);
    if (!before) throw notFound('El producto');
    db.run(
      'UPDATE products SET name = ?, category = ?, price = ?, active = ?, sides_changeable = ? WHERE id = ?',
      changes.name ?? before.name,
      changes.category ?? before.category,
      changes.price ?? before.price,
      changes.active === undefined ? before.active : changes.active ? 1 : 0,
      changes.sidesChangeable === undefined ? before.sides_changeable : changes.sidesChangeable ? 1 : 0,
      productId,
    );
    audit(db, actor, 'product.updated', { entity: 'product', entityId: productId, before, after: changes });
  });
}

export function defaultSides(db: Db, productId: number): string[] {
  return db
    .all<{ side_name: string }>(
      'SELECT side_name FROM product_default_sides WHERE product_id = ? ORDER BY position',
      productId,
    )
    .map((row) => row.side_name);
}

export function listCatalog(db: Db, options: { includeInactive?: boolean } = {}) {
  const filter = options.includeInactive ? '' : 'WHERE active = 1';
  const products = db.all(`SELECT * FROM products ${filter} ORDER BY active DESC, category, name`);
  return {
    settings: {
      takeawaySurcharge: Number(db.get("SELECT value FROM settings WHERE key = 'takeaway_two_sides_surcharge'").value),
      tipPercent: Number(db.get("SELECT value FROM settings WHERE key = 'tip_percent'").value),
    },
    products: products.map((product) => ({ ...product, default_sides: defaultSides(db, product.id) })),
    sides: db.all('SELECT id, name FROM sides WHERE active = 1 ORDER BY id'),
    starters: db.all('SELECT id, name FROM starters WHERE active = 1 ORDER BY id'),
  };
}
