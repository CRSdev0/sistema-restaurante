-- Acompañamiento adicional del menú real y selección obligatoria de nivel de picante en platos que lo requieren.
INSERT OR IGNORE INTO sides (name) VALUES ('Papas cocidas');
ALTER TABLE products ADD COLUMN spicy_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN spicy TEXT CHECK (spicy IS NULL OR spicy IN ('Bajo', 'Medio', 'Alto'));
