-- Identificador único por intento de cobro para evitar pagos duplicados al reintentar.
ALTER TABLE payments ADD COLUMN client_request_id TEXT;
CREATE UNIQUE INDEX payments_client_request_id ON payments (client_request_id) WHERE client_request_id IS NOT NULL;
