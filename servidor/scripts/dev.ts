// Entorno de ensayo: carga datos de ejemplo la primera vez y arranca el servidor.
// Usa su propia carpeta (DATA_DIR en .env.dev); no toca los datos reales.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Db } from '../src/db/database.ts';
import { type Actor, createUser } from '../src/services/auth.ts';
import { createProduct, type ProductInput } from '../src/services/catalog.ts';

const dataDir = resolve(process.env.DATA_DIR ?? 'data-dev');
mkdirSync(dataDir, { recursive: true });
const db = new Db(join(dataDir, 'restaurante.db'));

if (!db.get('SELECT 1 FROM users LIMIT 1')) {
  const system: Actor = { userId: 0, name: 'Datos de ejemplo', role: 'admin', deviceId: null };

  // PIN solo para ensayar en este entorno.
  createUser(db, system, { name: 'Gerente Ejemplo', role: 'admin', pin: '9000' });
  createUser(db, system, { name: 'Cajero Ejemplo', role: 'cashier', pin: '1000' });
  createUser(db, system, { name: 'Mesero Ejemplo', role: 'waiter', pin: '2000' });
  createUser(db, system, { name: 'Cocinero Ejemplo', role: 'kitchen' });
  createUser(db, system, { name: 'Barman Ejemplo', role: 'bar' });

  // Nombres y precios inventados, solo para ensayar.
  const products: ProductInput[] = [
    { name: 'Colación de pollo', category: 'Colaciones', kind: 'colacion', price: 5500 },
    { name: 'Colación de pescado', category: 'Colaciones', kind: 'colacion', price: 6000 },
    { name: 'Carne al jugo', category: 'A la carta', kind: 'carta', price: 9000, defaultSides: ['Arroz'] },
    { name: 'Pollo asado', category: 'A la carta', kind: 'carta', price: 8000, defaultSides: ['Papas fritas'] },
    { name: 'Lomo con guarnición doble', category: 'A la carta', kind: 'carta', price: 12000, defaultSides: ['Papas fritas', 'Arroz'], sidesChangeable: false },
    { name: 'Pisco sour', category: 'Bebestibles especiales', kind: 'bebestible_especial', price: 4500 },
    { name: 'Piscola', category: 'Bebestibles especiales', kind: 'bebestible_especial', price: 4500 },
    { name: 'Jugo natural', category: 'Bebestibles especiales', kind: 'bebestible_especial', price: 3000 },
    { name: 'Bebida familiar', category: 'Bebidas', kind: 'bebida', price: 3500 },
    { name: 'Bebida express', category: 'Bebidas', kind: 'bebida', price: 1800 },
    { name: 'Bebida en lata', category: 'Bebidas', kind: 'bebida', price: 1500 },
  ];
  for (const product of products) createProduct(db, system, product);
  console.log('Datos de ejemplo cargados.');
}
db.close();

process.env.NODE_ENV = 'development';
await import('../src/main.ts');
