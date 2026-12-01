-- Control de tiempo de espera en cocina/mesa y marca opcional de «Mesa servida» en caja.
ALTER TABLE attentions ADD COLUMN timer_started_at TEXT;
ALTER TABLE attentions ADD COLUMN served_at TEXT;
