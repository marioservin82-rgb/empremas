import { consultaDeEmpresa } from '../config/db.js';
import { buscarFacturaRepetida } from '../utils/facturaCompraRepetida.js';
import {
    consultarFacturaRecibida,
    leerXmlFacturaRecibida,
    ErrorConector,
} from '../services/conectorSifen.js';

// Importar una factura electronica de un proveedor a Compras.
//
// POST /api/compras/importar-factura   { cdc }  o  { xml }
//
// Trae la factura (del SIFEN por CDC, o del XML que mando el proveedor), ubica
// a cada linea entre MIS productos y devuelve todo listo para armar la compra.
// Es solo lectura: no crea ni cambia nada. Quien arma la compra es el
// frontend, y recien al confirmar se guarda (y se recuerda el vinculo
// codigo-del-proveedor -> mi producto, ver crearCompra).
//
// Orden para ubicar un producto:
//   1) vinculo ya aprendido de este proveedor (codigo del proveedor -> mi producto)
//   2) mismo codigo de barras que un producto mio
//   3) sin ubicar: el usuario lo elige o lo crea
//
// "Unidades por paquete": el proveedor factura por paquete (6 gaseosas) y yo
// vendo por unidad. Se toma del vinculo; si no, del producto; si no, se sugiere
// leyendo la descripcion ("6PF", "X12"); si no, 1.

// Lee "6PF" o "X 12" en la descripcion. Es solo una sugerencia que el usuario
// confirma en pantalla, nunca se aplica en silencio.
export function sugerirUnidadesPorPaquete(descripcion) {
    const texto = String(descripcion || '');
    const pf = /(?:^|[^\d])(\d{1,3})\s*PF\b/i.exec(texto);
    const por = /\bX\s?(\d{1,3})\b/i.exec(texto);
    const n = Number((pf || por)?.[1]);
    return n >= 2 ? n : null;
}

const MENSAJES_SIFEN = {
    '0420': 'El SIFEN no encuentra ese CDC. Revisá que estén los 44 dígitos.',
    '0421': 'El SIFEN no permite consultar esa factura con el certificado de tu empresa. Pedile el XML al proveedor y subilo.',
};

export async function importarFacturaCompra(req, res) {
    const { empresaId } = req.usuario;
    const cdc = String(req.body?.cdc || '').replace(/\s/g, '');
    const xml = typeof req.body?.xml === 'string' ? req.body.xml : '';

    if (!xml.trim() && !/^\d{44}$/.test(cdc)) {
        return res.status(400).json({ error: 'Pegá el CDC (los 44 dígitos de la factura) o subí el XML que te mandó el proveedor' });
    }

    let lectura;
    try {
        if (xml.trim()) {
            lectura = await leerXmlFacturaRecibida(xml);
        } else {
            const emp = await consultaDeEmpresa(empresaId, `SELECT sifen_conector_tenant_id FROM empresas WHERE id = $1`, [empresaId]);
            const tenantId = emp.rows[0]?.sifen_conector_tenant_id;
            if (!tenantId) {
                return res.status(409).json({
                    error: 'La facturación electrónica todavía no está configurada. Subí el XML que te mandó el proveedor.',
                });
            }
            lectura = await consultarFacturaRecibida(tenantId, cdc);
        }
    } catch (error) {
        if (error instanceof ErrorConector) {
            return res.status(502).json({ error: error.message });
        }
        throw error;
    }

    if (!lectura?.encontrado || !lectura.factura) {
        return res.status(404).json({
            error: MENSAJES_SIFEN[lectura?.codigo] || lectura?.mensaje || 'No se pudo leer la factura',
        });
    }

    const factura = lectura.factura;
    if (!factura.esFactura) {
        return res.status(422).json({ error: 'Ese documento no es una factura (puede ser una nota de crédito, de débito o de remisión).' });
    }
    if (factura.cancelada) {
        return res.status(422).json({ error: 'Esa factura fue cancelada por el proveedor en el SIFEN: no se puede cargar como compra.' });
    }
    if (factura.moneda && factura.moneda !== 'PYG') {
        return res.status(422).json({ error: `La factura está en ${factura.moneda}. Por ahora solo se importan facturas en guaraníes.` });
    }

    // Proveedor por RUC (sin el digito verificador, que cada uno guarda a su manera).
    const rucEmisor = String(factura.emisor.ruc || '').replace(/\D/g, '');
    const proveedorRes = await consultaDeEmpresa(
        empresaId,
        `SELECT id, nombre, documento FROM proveedores
          WHERE activo = true AND regexp_replace(split_part(COALESCE(documento, ''), '-', 1), '\\D', '', 'g') = $1
          ORDER BY creado_en LIMIT 1`,
        [rucEmisor]
    );
    const proveedor = proveedorRes.rows[0] || null;

    const yaCargadaRes = await consultaDeEmpresa(
        empresaId,
        `SELECT id, to_char(fecha_compra, 'YYYY-MM-DD') AS fecha FROM compras WHERE cdc = $1 AND anulada = false LIMIT 1`,
        [factura.cdc]
    );
    // Tambien si la cargaron antes a mano (sin CDC): mismo proveedor y mismo
    // numero de factura.
    if (!yaCargadaRes.rows[0] && proveedor) {
        const repetida = await buscarFacturaRepetida(
            (sql, params) => consultaDeEmpresa(empresaId, sql, params),
            proveedor.id,
            factura.numero
        );
        if (repetida) {
            yaCargadaRes.rows[0] = { id: repetida.id, fecha: repetida.fecha.split('/').reverse().join('-') };
        }
    }

    // Vinculos aprendidos de este proveedor.
    const claveDe = (it) => it.codigo || it.codigoBarras || null;
    const claves = [...new Set(factura.items.map(claveDe).filter(Boolean))];
    const vinculos = new Map();
    if (proveedor && claves.length > 0) {
        const r = await consultaDeEmpresa(
            empresaId,
            `SELECT codigo_proveedor, producto_id, unidades_por_paquete FROM proveedor_productos
              WHERE proveedor_id = $1 AND codigo_proveedor = ANY($2::text[])`,
            [proveedor.id, claves]
        );
        for (const v of r.rows) vinculos.set(v.codigo_proveedor, v);
    }

    // Productos mios por codigo de barras.
    const barras = [...new Set(factura.items.map((i) => i.codigoBarras).filter(Boolean))];
    const porBarras = new Map();
    if (barras.length > 0) {
        const r = await consultaDeEmpresa(
            empresaId,
            `SELECT id, codigo_barras FROM productos WHERE activo = true AND codigo_barras = ANY($1::text[]) ORDER BY creado_en`,
            [barras]
        );
        for (const p of r.rows) if (!porBarras.has(p.codigo_barras)) porBarras.set(p.codigo_barras, p.id);
    }

    // Ficha de cada producto ubicado + ultimo costo de compra.
    const idsProductos = new Set();
    const ubicacion = factura.items.map((it) => {
        const vinculo = vinculos.get(claveDe(it));
        if (vinculo) {
            idsProductos.add(vinculo.producto_id);
            return { productoId: vinculo.producto_id, origen: 'vinculo', vinculo };
        }
        const porCodigo = it.codigoBarras ? porBarras.get(it.codigoBarras) : null;
        if (porCodigo) {
            idsProductos.add(porCodigo);
            return { productoId: porCodigo, origen: 'codigo_barras', vinculo: null };
        }
        return { productoId: null, origen: null, vinculo: null };
    });

    const productos = new Map();
    const ultimoCosto = new Map();
    if (idsProductos.size > 0) {
        const ids = [...idsProductos];
        const r = await consultaDeEmpresa(
            empresaId,
            `SELECT id, nombre, codigo_barras, unidad_medida, precio_costo, precio_contado, precio_credito,
                    precio_mayorista, tasa_iva, equivalencia_unidad_compra
               FROM productos WHERE id = ANY($1::uuid[])`,
            [ids]
        );
        for (const p of r.rows) productos.set(p.id, p);
        const u = await consultaDeEmpresa(
            empresaId,
            `SELECT DISTINCT ON (ci.producto_id) ci.producto_id, ci.precio_unitario
               FROM compra_items ci JOIN compras c ON c.id = ci.compra_id
              WHERE c.anulada = false AND ci.precio_unitario > 0 AND ci.producto_id = ANY($1::uuid[])
              ORDER BY ci.producto_id, c.fecha_compra DESC, c.creado_en DESC`,
            [ids]
        );
        for (const f of u.rows) ultimoCosto.set(f.producto_id, Number(f.precio_unitario));
    }

    const items = factura.items.map((it, indice) => {
        const { productoId, origen, vinculo } = ubicacion[indice];
        const p = productoId ? productos.get(productoId) : null;
        let unidadesPorPaquete = 1;
        let unidadesOrigen = 'defecto';
        if (vinculo) {
            unidadesPorPaquete = Number(vinculo.unidades_por_paquete);
            unidadesOrigen = 'vinculo';
        } else if (p && Number(p.equivalencia_unidad_compra) > 0) {
            unidadesPorPaquete = Number(p.equivalencia_unidad_compra);
            unidadesOrigen = 'producto';
        } else {
            const sugerida = sugerirUnidadesPorPaquete(it.descripcion);
            if (sugerida) {
                unidadesPorPaquete = sugerida;
                unidadesOrigen = 'descripcion';
            }
        }
        return {
            indice,
            ...it,
            clave: claveDe(it),
            origen,
            producto: p
                ? {
                      id: p.id,
                      nombre: p.nombre,
                      codigoBarras: p.codigo_barras,
                      unidadMedida: p.unidad_medida,
                      precioCosto: Number(p.precio_costo),
                      precioContado: Number(p.precio_contado),
                      precioCredito: Number(p.precio_credito),
                      precioMayorista: Number(p.precio_mayorista),
                  }
                : null,
            unidadesPorPaquete,
            unidadesOrigen,
            ultimoCosto: p ? ultimoCosto.get(p.id) ?? null : null,
        };
    });

    res.json({
        fuente: xml.trim() ? 'xml' : 'sifen',
        factura: {
            cdc: factura.cdc,
            numero: factura.numero,
            timbrado: factura.timbrado,
            fechaEmision: factura.fechaEmision,
            condicion: factura.condicion,
            emisor: factura.emisor,
            receptor: factura.receptor,
            totales: factura.totales,
            aprobada: !!factura.protocoloAutorizacion,
        },
        proveedor,
        yaCargada: yaCargadaRes.rows[0] || null,
        items,
    });
}
