ALTER TABLE cash_movements ADD COLUMN requires_review INTEGER NOT NULL DEFAULT 0 CHECK (requires_review IN (0, 1));
ALTER TABLE cash_movements ADD COLUMN reviewed_by INTEGER REFERENCES users(id);
ALTER TABLE cash_movements ADD COLUMN reviewed_at TEXT;
ALTER TABLE cash_movements ADD COLUMN review_reason TEXT;
ALTER TABLE cash_movements ADD COLUMN client_request_id TEXT;
CREATE UNIQUE INDEX cash_movements_client_request ON cash_movements(client_request_id) WHERE client_request_id IS NOT NULL;
