-- Sorteo: las ventas a credito de plazo corto tambien participan, cuando se
-- cobran a tiempo (el cupon sale con el recibo de cobro).
--   sorteos.credito_max_dias: plazo maximo (en dias) del credito que participa;
--   NULL = el credito no participa.
--   sorteo_cupones.cobro_id: de que cobro salio el cupon (NULL = de una venta
--   al contado).
ALTER TABLE sorteos ADD COLUMN IF NOT EXISTS credito_max_dias INTEGER
    CHECK (credito_max_dias IS NULL OR credito_max_dias > 0);
ALTER TABLE sorteo_cupones ADD COLUMN IF NOT EXISTS cobro_id UUID REFERENCES cobros(id);
CREATE INDEX IF NOT EXISTS idx_sorteo_cupones_cobro ON sorteo_cupones (cobro_id) WHERE cobro_id IS NOT NULL;
