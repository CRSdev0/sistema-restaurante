ALTER TABLE order_items ADD COLUMN cooking_level TEXT CHECK (cooking_level IS NULL OR cooking_level IN ('Default', 'Rojo Ingles', 'Termino Medio', '3 Cuartos', 'Bien Cocido'));
