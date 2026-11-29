-- Libro Diario (para el contador de la empresa): rol "contador" de solo
-- lectura + plan de cuentas basico editable. Idempotente.

ALTER TYPE rol_usuario ADD VALUE IF NOT EXISTS 'contador';

-- Una fila por cuenta que el contador renombro / recodifico. Si una cuenta no
-- tiene fila, se usa el codigo y nombre por defecto (ver libroDiarioController).
CREATE TABLE IF NOT EXISTS libro_cuentas (
    empresa_id  UUID NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
    clave       TEXT NOT NULL CHECK (clave IN ('caja', 'bancos', 'deudores', 'ventas', 'iva10', 'iva5')),
    codigo      TEXT NOT NULL,
    nombre      TEXT NOT NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (empresa_id, clave)
);

ALTER TABLE libro_cuentas ENABLE ROW LEVEL SECURITY;
ALTER TABLE libro_cuentas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS libro_cuentas_aislamiento ON libro_cuentas;
CREATE POLICY libro_cuentas_aislamiento ON libro_cuentas
    USING (empresa_id = current_setting('app.empresa_actual', true)::uuid);
