ALTER TABLE products ADD COLUMN takeaway_price INTEGER CHECK (takeaway_price IS NULL OR takeaway_price >= 0);
UPDATE products SET takeaway_price = 7500 WHERE kind = 'colacion' AND name COLLATE NOCASE IN ('Carne al jugo', 'Pechuga Plancha');
UPDATE products SET takeaway_price = 9500 WHERE kind = 'colacion' AND name COLLATE NOCASE IN ('Costillar', 'Albacora', 'Austral', 'Reineta Frita');
UPDATE settings SET value = '500' WHERE key = 'takeaway_two_sides_surcharge';
