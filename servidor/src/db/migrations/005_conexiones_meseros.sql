-- Seguimiento de conexiones, desconexiones y última actividad de teléfonos de meseros.

ALTER TABLE devices ADD COLUMN last_seen_at TEXT;
ALTER TABLE devices ADD COLUMN last_ip TEXT;
ALTER TABLE devices ADD COLUMN last_activity TEXT;
ALTER TABLE devices ADD COLUMN online INTEGER NOT NULL DEFAULT 0 CHECK (online IN (0, 1));

CREATE TABLE device_connection_events (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id),
  waiter_user_id INTEGER REFERENCES users (id),
  name TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('connected', 'disconnected', 'paired', 'revoked')),
  ip TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_device_connection_events_created ON device_connection_events (id DESC);
