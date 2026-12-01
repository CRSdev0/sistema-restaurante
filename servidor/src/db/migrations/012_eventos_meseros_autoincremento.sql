-- Evita reutilizar identificadores de eventos después de limpiar el entorno de prueba.
CREATE TABLE device_connection_events_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices (id),
  waiter_user_id INTEGER REFERENCES users (id),
  name TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('connected', 'disconnected', 'paired', 'revoked')),
  ip TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
INSERT INTO device_connection_events_new SELECT * FROM device_connection_events;
DROP TABLE device_connection_events;
ALTER TABLE device_connection_events_new RENAME TO device_connection_events;
CREATE INDEX idx_device_connection_events_created ON device_connection_events (id DESC);
