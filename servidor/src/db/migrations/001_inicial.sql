-- Esquema inicial. Los importes son números enteros de pesos.
-- price NULL significa "precio pendiente"; nunca equivale a $0.

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES
  ('tip_percent', '10'),
  ('takeaway_two_sides_surcharge', '500');

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('waiter', 'cashier', 'admin', 'kitchen', 'bar')),
  pin_salt TEXT,
  pin_hash TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  PRIMARY KEY (role, action)
);
INSERT INTO role_permissions (role, action) VALUES
  ('waiter', 'order.submit'),
  ('cashier', 'order.submit'),
  ('cashier', 'attention.open_takeaway'),
  ('cashier', 'attention.merge'),
  ('cashier', 'attention.move'),
  ('cashier', 'attention.close'),
  ('cashier', 'attention.bill'),
  ('cashier', 'item.price'),
  ('cashier', 'item.void'),
  ('cashier', 'payment.register'),
  ('cashier', 'refund.register'),
  ('cashier', 'cash.movement'),
  ('cashier', 'day.open'),
  ('cashier', 'day.close'),
  ('cashier', 'day.report'),
  ('cashier', 'print.manage'),
  ('cashier', 'tips.manage'),
  ('cashier', 'conflict.resolve'),
  ('cashier', 'device.authorize'),
  ('cashier', 'backup.run'),
  ('admin', 'order.submit'),
  ('admin', 'attention.open_takeaway'),
  ('admin', 'attention.merge'),
  ('admin', 'attention.move'),
  ('admin', 'attention.close'),
  ('admin', 'attention.bill'),
  ('admin', 'item.price'),
  ('admin', 'item.void'),
  ('admin', 'payment.register'),
  ('admin', 'refund.register'),
  ('admin', 'cash.movement'),
  ('admin', 'day.open'),
  ('admin', 'day.close'),
  ('admin', 'day.report'),
  ('admin', 'day.review_pending'),
  ('admin', 'print.manage'),
  ('admin', 'tips.manage'),
  ('admin', 'conflict.resolve'),
  ('admin', 'device.authorize'),
  ('admin', 'backup.run'),
  ('admin', 'catalog.manage'),
  ('admin', 'users.manage');

CREATE TABLE devices (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  authorized_by INTEGER REFERENCES users (id),
  authorized_at TEXT NOT NULL,
  revoked_at TEXT
);
-- Puesto de caja: se reconoce por conectarse desde el propio laptop, no por token.
INSERT INTO devices (id, name, token_hash, authorized_at)
VALUES (1, 'Caja', 'sin-token-puesto-local', '1970-01-01T00:00:00.000Z');

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id),
  device_id INTEGER NOT NULL REFERENCES devices (id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE dining_tables (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO dining_tables (name) VALUES
  ('Mesa 1'), ('Mesa 2'), ('Mesa 3'), ('Mesa 4'), ('Mesa 5'), ('Mesa 6'), ('Mesa 7'),
  ('Mesa 8'), ('Mesa 9'), ('Mesa 10'), ('Mesa 11'), ('Mesa 12'), ('Mesa 13'), ('Mesa 14');

CREATE TABLE sides (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO sides (name) VALUES ('Arroz'), ('Puré'), ('Papas mayo'), ('Papas fritas');

CREATE TABLE starters (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO starters (name) VALUES ('Ensalada Mixta'), ('Ensalada Chilena');

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('colacion', 'carta', 'bebestible_especial', 'bebida', 'otro')),
  price INTEGER NOT NULL CHECK (price >= 0),
  print_destination TEXT NOT NULL CHECK (print_destination IN ('kitchen', 'bar', 'none')),
  sides_changeable INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE product_default_sides (
  product_id INTEGER NOT NULL REFERENCES products (id),
  side_name TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (product_id, position)
);

CREATE TABLE business_days (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opening_float INTEGER NOT NULL CHECK (opening_float >= 0),
  opened_by INTEGER NOT NULL REFERENCES users (id),
  opened_at TEXT NOT NULL,
  closed_by INTEGER REFERENCES users (id),
  closed_at TEXT,
  counted_cash INTEGER,
  expected_cash INTEGER,
  report_json TEXT
);
CREATE UNIQUE INDEX one_open_day ON business_days (status) WHERE status = 'open';

CREATE TABLE attentions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dine_in', 'takeaway')),
  status TEXT NOT NULL CHECK (status IN ('open', 'bill_requested', 'closed', 'cancelled', 'merged')),
  merged_into_id INTEGER REFERENCES attentions (id),
  -- Atención cerrada que recibió una corrección y aún no cuadra.
  settlement_pending INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  opened_by INTEGER NOT NULL REFERENCES users (id),
  opened_at TEXT NOT NULL,
  closed_by INTEGER REFERENCES users (id),
  closed_at TEXT,
  close_reason TEXT,
  business_day_id INTEGER NOT NULL REFERENCES business_days (id)
);
CREATE INDEX attentions_active ON attentions (status);
CREATE INDEX attentions_settlement ON attentions (settlement_pending) WHERE settlement_pending = 1;

CREATE TABLE attention_tables (
  attention_id INTEGER NOT NULL REFERENCES attentions (id),
  table_id INTEGER NOT NULL REFERENCES dining_tables (id),
  origin_attention_id INTEGER NOT NULL REFERENCES attentions (id),
  PRIMARY KEY (attention_id, table_id, origin_attention_id)
);
CREATE INDEX attention_tables_table ON attention_tables (table_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  attention_id INTEGER NOT NULL REFERENCES attentions (id),
  origin_attention_id INTEGER NOT NULL REFERENCES attentions (id),
  client_request_id TEXT UNIQUE,
  client_created_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users (id),
  device_id INTEGER REFERENCES devices (id),
  business_day_id INTEGER NOT NULL REFERENCES business_days (id),
  received_at TEXT NOT NULL
);
CREATE INDEX orders_attention ON orders (attention_id);

-- Cada fila es una unidad, para que preparaciones, añadidos, pagos y devoluciones
-- se apliquen a la unidad correcta. Las cantidades se agrupan al imprimir y reportar.
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders (id),
  attention_id INTEGER NOT NULL REFERENCES attentions (id),
  product_id INTEGER REFERENCES products (id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  destination TEXT NOT NULL CHECK (destination IN ('dine_in', 'takeaway')),
  starter TEXT,
  sides_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  print_destination TEXT NOT NULL CHECK (print_destination IN ('kitchen', 'bar', 'none')),
  price INTEGER CHECK (price IS NULL OR price >= 0),
  original_price INTEGER,
  surcharge INTEGER NOT NULL DEFAULT 0,
  free_reason TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
  void_reason TEXT,
  voided_by INTEGER REFERENCES users (id),
  voided_at TEXT,
  voided_amount INTEGER,
  price_review INTEGER NOT NULL DEFAULT 0,
  seen_price INTEGER,
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
);
CREATE INDEX items_attention ON order_items (attention_id);
CREATE INDEX items_order ON order_items (order_id);
CREATE INDEX items_pending ON order_items (attention_id) WHERE price IS NULL AND status = 'active';

CREATE TABLE item_extras (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES order_items (id),
  description TEXT NOT NULL,
  price INTEGER CHECK (price IS NULL OR price >= 0),
  free_reason TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
  void_reason TEXT,
  voided_by INTEGER REFERENCES users (id),
  voided_at TEXT,
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
);
CREATE INDEX extras_item ON item_extras (item_id);

-- Libro de movimientos de venta. Cada cambio del importe vendido queda una sola vez,
-- en el día en que se registró; por eso una corrección no altera un cierre anterior.
-- La cuenta de la atención se deriva de sus detalles, no de este libro.
CREATE TABLE sales_ledger (
  id INTEGER PRIMARY KEY,
  business_day_id INTEGER NOT NULL REFERENCES business_days (id),
  item_id INTEGER NOT NULL REFERENCES order_items (id),
  extra_id INTEGER REFERENCES item_extras (id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('sale', 'surcharge', 'extra', 'adjustment', 'void')),
  amount INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
);
CREATE INDEX ledger_day ON sales_ledger (business_day_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  attention_id INTEGER NOT NULL REFERENCES attentions (id),
  origin_attention_id INTEGER NOT NULL REFERENCES attentions (id),
  business_day_id INTEGER NOT NULL REFERENCES business_days (id),
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  applied_amount INTEGER NOT NULL CHECK (applied_amount > 0),
  tip_amount INTEGER NOT NULL CHECK (tip_amount >= 0),
  cash_tendered INTEGER,
  change_given INTEGER,
  created_by INTEGER NOT NULL REFERENCES users (id),
  device_id INTEGER REFERENCES devices (id),
  created_at TEXT NOT NULL
);
CREATE INDEX payments_attention ON payments (attention_id);
CREATE INDEX payments_day ON payments (business_day_id);

-- Unidades pagadas al dividir la cuenta por selección de productos.
CREATE TABLE payment_items (
  payment_id INTEGER NOT NULL REFERENCES payments (id),
  item_id INTEGER NOT NULL REFERENCES order_items (id),
  amount INTEGER NOT NULL,
  PRIMARY KEY (payment_id, item_id)
);
CREATE INDEX payment_items_item ON payment_items (item_id);

CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  attention_id INTEGER NOT NULL REFERENCES attentions (id),
  payment_id INTEGER NOT NULL REFERENCES payments (id),
  item_id INTEGER REFERENCES order_items (id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'done')),
  reason TEXT NOT NULL,
  requested_by INTEGER NOT NULL REFERENCES users (id),
  requested_day_id INTEGER NOT NULL REFERENCES business_days (id),
  created_at TEXT NOT NULL,
  done_by INTEGER REFERENCES users (id),
  done_at TEXT,
  done_day_id INTEGER REFERENCES business_days (id)
);
CREATE INDEX refunds_attention ON refunds (attention_id);
CREATE INDEX refunds_done_day ON refunds (done_day_id);
CREATE INDEX refunds_pending ON refunds (status) WHERE status = 'pending';

-- Solo gastos, retiros y otras entradas. El fondo inicial, los pagos, las devoluciones
-- y las propinas entregadas ya tienen su registro y no se repiten aquí.
CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY,
  business_day_id INTEGER NOT NULL REFERENCES business_days (id),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
);
CREATE INDEX cash_movements_day ON cash_movements (business_day_id);

CREATE TABLE closure_reviews (
  id INTEGER PRIMARY KEY,
  business_day_id INTEGER NOT NULL REFERENCES business_days (id),
  reviewed_by INTEGER NOT NULL REFERENCES users (id),
  reason TEXT NOT NULL,
  pending_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE tip_distributions (
  id INTEGER PRIMARY KEY,
  business_day_id INTEGER NOT NULL UNIQUE REFERENCES business_days (id),
  total INTEGER NOT NULL,
  undistributed_remainder INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL
);

CREATE TABLE tip_shares (
  id INTEGER PRIMARY KEY,
  distribution_id INTEGER NOT NULL REFERENCES tip_distributions (id),
  user_id INTEGER NOT NULL REFERENCES users (id),
  name TEXT NOT NULL,
  amount INTEGER NOT NULL,
  delivered_at TEXT,
  delivered_by INTEGER REFERENCES users (id),
  delivered_day_id INTEGER REFERENCES business_days (id),
  delivery_method TEXT CHECK (delivery_method IS NULL OR delivery_method IN ('cash', 'card', 'transfer'))
);
CREATE INDEX tip_shares_delivered_day ON tip_shares (delivered_day_id);

CREATE TABLE print_jobs (
  id INTEGER PRIMARY KEY,
  destination TEXT NOT NULL CHECK (destination IN ('kitchen', 'bar', 'cashier')),
  kind TEXT NOT NULL CHECK (kind IN ('order', 'void_notice', 'bill')),
  attention_id INTEGER REFERENCES attentions (id),
  order_id INTEGER REFERENCES orders (id),
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'sent', 'error', 'uncertain', 'resolved')),
  retryable INTEGER NOT NULL DEFAULT 0,
  is_copy INTEGER NOT NULL DEFAULT 0,
  copy_of INTEGER REFERENCES print_jobs (id),
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX print_jobs_status ON print_jobs (status);

CREATE TABLE print_attempts (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES print_jobs (id),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  result TEXT,
  error TEXT
);

-- Envíos de teléfonos que requieren revisión explícita.
CREATE TABLE sync_conflicts (
  id INTEGER PRIMARY KEY,
  client_request_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  submitted_by INTEGER NOT NULL REFERENCES users (id),
  device_id INTEGER REFERENCES devices (id),
  status TEXT NOT NULL CHECK (status IN ('open', 'linked', 'accepted', 'discarded')),
  resolved_order_id INTEGER REFERENCES orders (id),
  resolved_by INTEGER REFERENCES users (id),
  resolved_at TEXT,
  resolution_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX conflicts_status ON sync_conflicts (status);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  attention_id INTEGER,
  user_id INTEGER,
  device_id INTEGER,
  business_day_id INTEGER,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX audit_attention ON audit_log (attention_id);
CREATE INDEX audit_day ON audit_log (business_day_id, action);

-- Registros históricos: la aplicación no puede borrarlos ni alterar lo ya asentado.
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'La auditoría no se puede modificar'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'La auditoría no se puede borrar'); END;

CREATE TRIGGER ledger_no_update BEFORE UPDATE ON sales_ledger
BEGIN SELECT RAISE(ABORT, 'El libro de ventas no se puede modificar'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON sales_ledger
BEGIN SELECT RAISE(ABORT, 'El libro de ventas no se puede borrar'); END;

CREATE TRIGGER closed_day_no_update BEFORE UPDATE ON business_days
WHEN OLD.status = 'closed'
BEGIN SELECT RAISE(ABORT, 'Un cierre diario no se puede modificar'); END;
CREATE TRIGGER day_no_delete BEFORE DELETE ON business_days
BEGIN SELECT RAISE(ABORT, 'Un día de operación no se puede borrar'); END;

CREATE TRIGGER attention_no_delete BEFORE DELETE ON attentions
BEGIN SELECT RAISE(ABORT, 'Una atención no se puede borrar'); END;
CREATE TRIGGER order_no_delete BEFORE DELETE ON orders
BEGIN SELECT RAISE(ABORT, 'Un pedido no se puede borrar'); END;
CREATE TRIGGER item_no_delete BEFORE DELETE ON order_items
BEGIN SELECT RAISE(ABORT, 'Un consumo no se puede borrar'); END;
CREATE TRIGGER extra_no_delete BEFORE DELETE ON item_extras
BEGIN SELECT RAISE(ABORT, 'Un añadido no se puede borrar'); END;
CREATE TRIGGER payment_no_delete BEFORE DELETE ON payments
BEGIN SELECT RAISE(ABORT, 'Un pago no se puede borrar'); END;
CREATE TRIGGER payment_no_update BEFORE UPDATE OF method, applied_amount, tip_amount, cash_tendered, change_given, business_day_id ON payments
BEGIN SELECT RAISE(ABORT, 'Un pago registrado no se puede modificar'); END;
CREATE TRIGGER refund_no_delete BEFORE DELETE ON refunds
BEGIN SELECT RAISE(ABORT, 'Una devolución no se puede borrar'); END;
CREATE TRIGGER movement_no_delete BEFORE DELETE ON cash_movements
BEGIN SELECT RAISE(ABORT, 'Un movimiento de caja no se puede borrar'); END;
