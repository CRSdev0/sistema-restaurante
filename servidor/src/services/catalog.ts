import type { Db } from '../db/database.ts';
import { invalid, notFound } from '../errors.ts';
import { MAX_SIDES } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';

export type ProductKind = 'colacion' | 'carta' | 'bebestible_especial' | 'bebida' | 'otro';
export const SPICY_LEVELS = ['Bajo', 'Medio', 'Alto'] as const;
export const COOKING_LEVELS = ['Rojo Ingles', 'Termino Medio', '3 Cuartos', 'Bien Cocido'] as const;
export type CookingLevel = 'Default' | (typeof COOKING_LEVELS)[number];
export function cookingOptions(name: string): string[] {
  const normalized = name.trim().toLocaleLowerCase('es').replace(/\s+/g, ' ');
  if (normalized === 'lomo a lo pobre') return [...COOKING_LEVELS];
  if (normalized === 'lomo saltado') return ['Default', ...COOKING_LEVELS];
  return [];
}
export type SpicyLevel = (typeof SPICY_LEVELS)[number];

export type ProductInput = {
  name: string;
  category: string;
  kind: ProductKind;
  price: number;
  takeawayPrice?: number | null;
  defaultSides?: string[];
  sidesChangeable?: boolean;
  spicyRequired?: boolean;
};

const PRINT_DESTINATION: Record<ProductKind, 'kitchen' | 'bar' | 'none'> = {
  colacion: 'kitchen',
  carta: 'kitchen',
  otro: 'kitchen',
  bebestible_especial: 'bar',
  bebida: 'none',
};

export const isFood = (kind: string): boolean => kind === 'colacion' || kind === 'carta' || kind === 'otro';

/** Catálogo real base del restaurante. */
export const INITIAL_PRODUCTS: ProductInput[] = [
  // Colaciones
  { name: 'Pechuga Plancha', category: 'Colaciones', kind: 'colacion', price: 9990, takeawayPrice: 7500 },
  { name: 'Reineta Frita', category: 'Colaciones', kind: 'colacion', price: 10990, takeawayPrice: 9500 },
  { name: 'Carne al jugo', category: 'Colaciones', kind: 'colacion', price: 9990, takeawayPrice: 7500 },
  { name: 'Albacora', category: 'Colaciones', kind: 'colacion', price: 10990, takeawayPrice: 9500 },
  { name: 'Austral', category: 'Colaciones', kind: 'colacion', price: 10990, takeawayPrice: 9500 },
  { name: 'Costillar', category: 'Colaciones', kind: 'colacion', price: 10500, takeawayPrice: 9500 },

  // Platos Criollos
  { name: 'Lomo Saltado', category: 'Platos Criollos', kind: 'carta', price: 11990, defaultSides: ['Papas fritas', 'Arroz'], sidesChangeable: true },
  { name: 'Pollo Saltado', category: 'Platos Criollos', kind: 'carta', price: 10500, defaultSides: ['Papas fritas', 'Arroz'], sidesChangeable: true },
  { name: 'Lomo a lo pobre', category: 'Platos Criollos', kind: 'carta', price: 12990, defaultSides: ['Papas fritas'], sidesChangeable: true },
  { name: 'Chaufa vacuno', category: 'Platos Criollos', kind: 'carta', price: 11990, defaultSides: [], sidesChangeable: false },
  { name: 'Chaufa Mixto', category: 'Platos Criollos', kind: 'carta', price: 12500, defaultSides: [], sidesChangeable: false },
  { name: 'Chaufa Camarones', category: 'Platos Criollos', kind: 'carta', price: 12500, defaultSides: [], sidesChangeable: false },
  { name: 'Chicharrón de Pollo', category: 'Platos Criollos', kind: 'carta', price: 10990, defaultSides: ['Papas fritas'], sidesChangeable: true },
  { name: 'Chicharrón de Reineta', category: 'Platos Criollos', kind: 'carta', price: 12990, defaultSides: ['Papas fritas'], sidesChangeable: true },
  { name: 'Ají de Gallina', category: 'Platos Criollos', kind: 'carta', price: 10500, defaultSides: ['Arroz', 'Papas cocidas'], sidesChangeable: false },
  { name: 'Tallarín de Saltado Mixto', category: 'Platos Criollos', kind: 'carta', price: 11990, defaultSides: [], sidesChangeable: false },
  { name: 'Tallarín Saltado de Vacuno', category: 'Platos Criollos', kind: 'carta', price: 10990, defaultSides: [], sidesChangeable: false },
  { name: 'Spaghetti a la huancaína', category: 'Platos Criollos', kind: 'carta', price: 12990, defaultSides: [], sidesChangeable: false },
  { name: 'Salchipapa', category: 'Platos Criollos', kind: 'carta', price: 7500, defaultSides: ['Papas fritas'], sidesChangeable: false },
  { name: 'Empanada de Pino', category: 'Platos Criollos', kind: 'carta', price: 2500, defaultSides: [], sidesChangeable: false },

  // Platos Marinos
  { name: 'Dúo Marino (2 personas)', category: 'Platos Marinos', kind: 'carta', price: 24990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Arroz con Mariscos', category: 'Platos Marinos', kind: 'carta', price: 13990, defaultSides: [], sidesChangeable: false },
  { name: 'Marisco Saltado', category: 'Platos Marinos', kind: 'carta', price: 12990, defaultSides: [], sidesChangeable: false },
  { name: 'Leche de Tigre', category: 'Platos Marinos', kind: 'carta', price: 9990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Camarón Krispy', category: 'Platos Marinos', kind: 'carta', price: 12990, defaultSides: [], sidesChangeable: false },
  { name: 'Salmón en salsa de Camarón', category: 'Platos Marinos', kind: 'carta', price: 13990, defaultSides: ['Arroz'], sidesChangeable: true },
  { name: 'Pescado a lo Macho', category: 'Platos Marinos', kind: 'carta', price: 12990, defaultSides: ['Arroz'], sidesChangeable: true },
  { name: 'Paila Marina', category: 'Platos Marinos', kind: 'carta', price: 14500, defaultSides: [], sidesChangeable: false },
  { name: 'Ceviche Mixto', category: 'Platos Marinos', kind: 'carta', price: 15990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Ceviche Reineta', category: 'Platos Marinos', kind: 'carta', price: 12990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Ceviche Salmón', category: 'Platos Marinos', kind: 'carta', price: 13990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Ceviche Reineta Camarón', category: 'Platos Marinos', kind: 'carta', price: 13990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Jardín de Mariscos', category: 'Platos Marinos', kind: 'carta', price: 16990, defaultSides: [], sidesChangeable: false, spicyRequired: true },
  { name: 'Ají de camarones', category: 'Platos Marinos', kind: 'carta', price: 12990, defaultSides: ['Arroz'], sidesChangeable: true },
  { name: 'Reineta Saltada', category: 'Platos Marinos', kind: 'carta', price: 11990, defaultSides: ['Papas fritas', 'Arroz'], sidesChangeable: true },

  // Agregados especiales
  { name: 'Papas Fritas Naturales Grande', category: 'Agregados especiales', kind: 'carta', price: 7990, defaultSides: [], sidesChangeable: false },
  { name: 'Papas Fritas Naturales Chicas', category: 'Agregados especiales', kind: 'carta', price: 4500, defaultSides: [], sidesChangeable: false },
  { name: 'Ensalada mixta especial Grande', category: 'Agregados especiales', kind: 'carta', price: 7000, defaultSides: [], sidesChangeable: false },
  { name: 'Ensalada Mixta especial', category: 'Agregados especiales', kind: 'carta', price: 3990, defaultSides: [], sidesChangeable: false },
  { name: 'Ensalada Palta Palmito', category: 'Agregados especiales', kind: 'carta', price: 4500, defaultSides: [], sidesChangeable: false },
  { name: 'Ensalada de Palta Tomate', category: 'Agregados especiales', kind: 'carta', price: 3990, defaultSides: [], sidesChangeable: false },

  // Bebestibles
  { name: 'Bebida Familiar', category: 'Bebestibles', kind: 'bebida', price: 3500 },
  { name: 'Bebida Express', category: 'Bebestibles', kind: 'bebida', price: 1900 },
  { name: 'Agua Mineral', category: 'Bebestibles', kind: 'bebida', price: 1500 },
  { name: 'Bebida en Lata', category: 'Bebestibles', kind: 'bebida', price: 2000 },
  { name: 'Bebidas Altas (plástico)', category: 'Bebestibles', kind: 'bebida', price: 2000 },
  { name: 'Té', category: 'Bebestibles', kind: 'bebida', price: 1990 },
  { name: 'Café', category: 'Bebestibles', kind: 'bebida', price: 1990 },
  { name: 'Cerveza', category: 'Bebestibles', kind: 'bebida', price: 2500 },

  // Bebestibles Especiales
  { name: 'Sour', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 6990 },
  { name: 'Sour Mango', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 7990 },
  { name: 'Sour Frutilla', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 7990 },
  { name: 'Vaina', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 6500 },
  { name: 'Mojito Tradicional', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 5990 },
  { name: 'Caipirinha', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 6990 },
  { name: 'Piscola', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 4000 },
  { name: 'Whisky', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 7000 },
  { name: 'Michelada', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 3990 },
  { name: 'Chelada', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 3990 },
  { name: 'Piña Colada', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 6990 },
  { name: 'Mojitos Frutales', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 7990 },
  { name: 'Mojito Corona', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 7500 },
  { name: 'Limonada Menta Jengibre', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 4990 },
  { name: 'Limonada Frozen', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 4990 },
  { name: 'Jugo Natural', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 3990 },
  { name: 'Vino Chico', category: 'Bebestibles Especiales', kind: 'bebestible_especial', price: 2500 },
];

export function seedInitialCatalog(db: Db, actor: Actor): void {
  db.tx(() => {
    for (const product of INITIAL_PRODUCTS) {
      if (!db.get('SELECT 1 FROM products WHERE name = ?', product.name)) {
        createProduct(db, actor, product);
      }
    }
  });
}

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
  if (input.spicyRequired && !isFood(input.kind)) throw invalid('SPICY_NOT_ALLOWED', 'Solo la comida lleva nivel de picante');
  assertValidSides(db, sides);
  return db.tx(() => {
    const id = db.run(
      `INSERT INTO products (name, category, kind, price, print_destination, sides_changeable, spicy_required, takeaway_price)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      input.name,
      input.category,
      input.kind,
      input.price,
      PRINT_DESTINATION[input.kind],
      input.sidesChangeable === false ? 0 : 1,
      input.spicyRequired ? 1 : 0,
      input.takeawayPrice ?? null,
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
  changes: { name?: string; category?: string; price?: number; takeawayPrice?: number | null; active?: boolean; sidesChangeable?: boolean; spicyRequired?: boolean },
): void {
  assertCan(db, actor, 'catalog.manage');
  db.tx(() => {
    const before = db.get('SELECT * FROM products WHERE id = ?', productId);
    if (!before) throw notFound('El producto');
    db.run(
      'UPDATE products SET name = ?, category = ?, price = ?, active = ?, sides_changeable = ?, spicy_required = ?, takeaway_price = ? WHERE id = ?',
      changes.name ?? before.name,
      changes.category ?? before.category,
      changes.price ?? before.price,
      changes.active === undefined ? before.active : changes.active ? 1 : 0,
      changes.sidesChangeable === undefined ? before.sides_changeable : changes.sidesChangeable ? 1 : 0,
      changes.spicyRequired === undefined ? before.spicy_required : changes.spicyRequired ? 1 : 0,
      changes.takeawayPrice === undefined ? before.takeaway_price : changes.takeawayPrice,
      productId,
    );
    audit(db, actor, 'product.updated', { entity: 'product', entityId: productId, before, after: changes });
  });
}

export function updateProductStock(
  db: Db,
  actor: Actor,
  productId: number,
  changes: { stock?: number | null; blocked?: boolean },
): void {
  assertCan(db, actor, 'stock.manage');
  if (changes.stock !== undefined && changes.stock !== null && (!Number.isInteger(changes.stock) || changes.stock < 0)) {
    throw invalid('INVALID_STOCK', 'El stock debe ser un número entero mayor o igual a 0');
  }
  db.tx(() => {
    const before = db.get('SELECT * FROM products WHERE id = ?', productId);
    if (!before) throw notFound('El producto');
    const nextStock = changes.stock === undefined ? before.stock : changes.stock;
    const nextBlocked = changes.blocked === undefined ? before.blocked : changes.blocked ? 1 : 0;
    db.run('UPDATE products SET stock = ?, blocked = ? WHERE id = ?', nextStock, nextBlocked, productId);
    audit(db, actor, 'product.stock_updated', {
      entity: 'product',
      entityId: productId,
      before: { name: before.name, stock: before.stock, blocked: before.blocked },
      after: { name: before.name, stock: nextStock, blocked: nextBlocked },
    });
  });
}

export function resetAllStock(db: Db, actor: Actor): void {
  assertCan(db, actor, 'stock.manage');
  db.tx(() => {
    db.run('UPDATE products SET stock = NULL, blocked = 0');
    audit(db, actor, 'catalog.stock_reset', { entity: 'catalog' });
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
  const products = db.all(`SELECT * FROM products ${filter} ORDER BY active DESC, id`);
  return {
    settings: {
      takeawaySurcharge: Number(db.get("SELECT value FROM settings WHERE key = 'takeaway_two_sides_surcharge'").value),
      tipPercent: Number(db.get("SELECT value FROM settings WHERE key = 'tip_percent'").value),
    },
    products: products.map((product) => ({ ...product, default_sides: defaultSides(db, product.id), cooking_levels: cookingOptions(product.name) })),
    sides: db.all('SELECT id, name FROM sides WHERE active = 1 ORDER BY id'),
    starters: db.all('SELECT id, name FROM starters WHERE active = 1 ORDER BY id'),
    spicyLevels: [...SPICY_LEVELS],
  };
}
