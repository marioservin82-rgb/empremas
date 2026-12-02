-- Asistente de ayuda (chat dentro de EMPREMAS que responde "como hago X?").
-- Cada pregunta queda registrada: sirve para el limite diario por empresa y
-- para que EMPREMAS vea que cosas el asistente no supo responder (y mejorar
-- el manual). "resuelta": NULL = en proceso, true = respondida, false = no
-- supo responder (se le ofrecio el WhatsApp de soporte).
CREATE TABLE IF NOT EXISTS ayuda_consultas (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    empresa_id  UUID NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
    usuario_id  UUID REFERENCES usuarios(id) ON DELETE SET NULL,
    pregunta    TEXT NOT NULL,
    resuelta    BOOLEAN,
    creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ayuda_consultas_empresa_fecha ON ayuda_consultas (empresa_id, creado_en);
ALTER TABLE ayuda_consultas ENABLE ROW LEVEL SECURITY;
ALTER TABLE ayuda_consultas FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
    CREATE POLICY ayuda_consultas_aislamiento ON ayuda_consultas
        USING (empresa_id = current_setting('app.empresa_actual', true)::uuid);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'empremas_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON ayuda_consultas TO empremas_app;
    END IF;
END $$;
