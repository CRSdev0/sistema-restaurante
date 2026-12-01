-- Permite a los meseros solicitar desde el teléfono la impresión de la pre-cuenta en la impresora de caja.
INSERT OR IGNORE INTO role_permissions (role, action) VALUES
  ('waiter', 'attention.prebill'),
  ('cashier', 'attention.prebill'),
  ('admin', 'attention.prebill');
