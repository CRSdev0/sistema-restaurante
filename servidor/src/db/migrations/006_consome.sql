-- Consomé de cortesía seleccionable para colaciones y platos a la carta servidos en mesa.

ALTER TABLE order_items ADD COLUMN consome INTEGER NOT NULL DEFAULT 0 CHECK (consome IN (0, 1));
