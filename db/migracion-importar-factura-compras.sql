-- Importar facturas electronicas de proveedores a Compras.
--
-- 1) compras.cdc: el CDC de la factura del proveedor de la que salio la compra.
--    Evita cargar dos veces la misma factura (indice unico entre las no anuladas).
-- 2) proveedor_productos: "este codigo del proveedor es mi producto X, y viene
--    en paquetes de N unidades". Se aprende la primera vez y la proxima factura
--    de ese proveedor se carga sola.

ALTER TABLE compras ADD COLUMN IF NOT EXISTS cdc TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_compras_cdc
    ON compras (empresa_id, cdc)
    WHERE cdc IS NOT NULL AND anulada = false;

CREATE TABLE IF NOT EXISTS proveedor_productos (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    empresa_id            UUID NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
    proveedor_id          UUID NOT NULL REFERENCES proveedores(id) ON DELETE CASCADE,
    producto_id           UUID NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
    -- Codigo con el que el proveedor identifica el articulo (su codigo interno,
    -- o el codigo de barras si no manda codigo interno).
    codigo_proveedor      TEXT NOT NULL,
    descripcion_proveedor TEXT,
    -- Cuantas unidades de MI producto trae una unidad de la factura
    -- (ej. 6 gaseosas por paquete). Si el proveedor factura por unidad = 1.
    unidades_por_paquete  NUMERIC(14,3) NOT NULL DEFAULT 1 CHECK (unidades_por_paquete > 0),
    actualizado_en        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (empresa_id, proveedor_id, codigo_proveedor)
);

CREATE INDEX IF NOT EXISTS idx_proveedor_productos_producto ON proveedor_productos (empresa_id, producto_id);

ALTER TABLE proveedor_productos ENABLE ROW LEVEL SECURITY;
ALTER TABLE proveedor_productos FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS proveedor_productos_aislamiento ON proveedor_productos;
CREATE POLICY proveedor_productos_aislamiento ON proveedor_productos
    USING (empresa_id = current_setting('app.empresa_actual', true)::uuid);
