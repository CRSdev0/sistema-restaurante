-- Control de stock opcional por plato y bloqueo directo de platos para meseros y cajero.

ALTER TABLE products ADD COLUMN stock INTEGER CHECK (stock IS NULL OR stock >= 0);
ALTER TABLE products ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1));

INSERT OR IGNORE INTO role_permissions (role, action) VALUES
  ('cashier', 'stock.manage'),
  ('admin', 'stock.manage');
