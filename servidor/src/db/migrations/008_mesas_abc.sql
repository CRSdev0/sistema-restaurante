-- Reorganización de mesas: Mesa A, Mesa B, Mesa C y Mesa 1 a Mesa 12.
ALTER TABLE dining_tables ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO dining_tables (name, active, sort_order) VALUES
  ('Mesa A', 1, 1),
  ('Mesa B', 1, 2),
  ('Mesa C', 1, 3);

UPDATE dining_tables SET sort_order = 1, active = 1 WHERE name = 'Mesa A';
UPDATE dining_tables SET sort_order = 2, active = 1 WHERE name = 'Mesa B';
UPDATE dining_tables SET sort_order = 3, active = 1 WHERE name = 'Mesa C';
UPDATE dining_tables SET sort_order = 4, active = 1 WHERE name = 'Mesa 1';
UPDATE dining_tables SET sort_order = 5, active = 1 WHERE name = 'Mesa 2';
UPDATE dining_tables SET sort_order = 6, active = 1 WHERE name = 'Mesa 3';
UPDATE dining_tables SET sort_order = 7, active = 1 WHERE name = 'Mesa 4';
UPDATE dining_tables SET sort_order = 8, active = 1 WHERE name = 'Mesa 5';
UPDATE dining_tables SET sort_order = 9, active = 1 WHERE name = 'Mesa 6';
UPDATE dining_tables SET sort_order = 10, active = 1 WHERE name = 'Mesa 7';
UPDATE dining_tables SET sort_order = 11, active = 1 WHERE name = 'Mesa 8';
UPDATE dining_tables SET sort_order = 12, active = 1 WHERE name = 'Mesa 9';
UPDATE dining_tables SET sort_order = 13, active = 1 WHERE name = 'Mesa 10';
UPDATE dining_tables SET sort_order = 14, active = 1 WHERE name = 'Mesa 11';
UPDATE dining_tables SET sort_order = 15, active = 1 WHERE name = 'Mesa 12';
UPDATE dining_tables SET active = 0, sort_order = 99 WHERE name IN ('Mesa 13', 'Mesa 14');
