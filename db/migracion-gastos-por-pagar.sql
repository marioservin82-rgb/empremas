-- Gastos fijos "por pagar": los gastos que nacen de una plantilla recurrente
-- se crean como PENDIENTES (monto estimado, sin forma de pago) y no cuentan
-- en el balance hasta que el dueno confirma el pago con el monto real.
-- Las filas existentes quedan 'pagado' (no cambia ningun balance pasado).
-- Idempotente.

ALTER TABLE gastos ADD COLUMN IF NOT EXISTS estado TEXT NOT NULL DEFAULT 'pagado';
ALTER TABLE gastos DROP CONSTRAINT IF EXISTS gastos_estado_check;
ALTER TABLE gastos ADD CONSTRAINT gastos_estado_check CHECK (estado IN ('pendiente', 'pagado', 'omitido'));

-- Monto que se estimo al generar el gasto desde la plantilla (monto = real al confirmar).
ALTER TABLE gastos ADD COLUMN IF NOT EXISTS monto_estimado NUMERIC(14,2);
-- Fecha en que realmente se pago (fecha_gasto queda como el mes al que corresponde).
ALTER TABLE gastos ADD COLUMN IF NOT EXISTS fecha_pago DATE;
ALTER TABLE gastos ADD COLUMN IF NOT EXISTS fecha_vencimiento DATE;

ALTER TABLE gastos_recurrentes ADD COLUMN IF NOT EXISTS dia_vencimiento SMALLINT;
ALTER TABLE gastos_recurrentes DROP CONSTRAINT IF EXISTS gastos_recurrentes_dia_vencimiento_check;
ALTER TABLE gastos_recurrentes ADD CONSTRAINT gastos_recurrentes_dia_vencimiento_check
    CHECK (dia_vencimiento IS NULL OR dia_vencimiento BETWEEN 1 AND 31);

CREATE INDEX IF NOT EXISTS idx_gastos_empresa_estado ON gastos (empresa_id, estado) WHERE estado <> 'pagado';
