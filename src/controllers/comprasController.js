import { transaccionDeEmpresa, consultaDeEmpresa } from '../config/db.js';
import { ErrorNegocio } from '../utils/errorNegocio.js';
import { contextoCuentas, cuentaDePago } from '../utils/cuentasPago.js';
import { buscarFacturaRepetida } from '../utils/facturaCompraRepetida.js';

// La factura (mismo numero, mismo proveedor) ya esta cargada: se responde 409
// para que la pantalla pregunte si igual se carga (ver crearCompra).
class FacturaRepetida extends ErrorNegocio {
    constructor(repetida, numeroFactura) {
        super(
            `Ya cargaste la factura ${numeroFactura} de este proveedor (compra del ${repetida.fecha} por Gs ${Number(repetida.total).toLocaleString('es-PY')}).`
        );
    }
}

const FORMAS_PAGO = ['efectivo', 'transferencia', 'tarjeta_credito', 'tarjeta_debito'];

// Aplica un pago de compra en efectivo "de la caja": genera un retiro de caja
// (motivo pago_proveedor) contra el turno abierto del usuario, así se refleja
// solo en la reconciliación sin tener que cargarlo aparte. Lanza si no hay caja.
async function generarRetiroPorPagoDeCompra(cliente, { empresaId, usuarioId, compraId, proveedorNombre, monto }) {
    const turnoRes = await cliente.query(
        `SELECT id, sucursal_id FROM turnos WHERE usuario_id = $1 AND estado = 'abierto' LIMIT 1`,
        [usuarioId]
    );
    const turno = turnoRes.rows[0];
    if (!turno) {
        throw new ErrorNegocio(
            'Elegiste "de la caja" pero no tenés una caja abierta. Abrí la caja o elegí "Administración".'
        );
    }
    const usuario = await cliente.query(`SELECT nombre FROM usuarios WHERE id = $1`, [usuarioId]);
    await cliente.query(
        `INSERT INTO retiros_caja
            (empresa_id, turno_id, sucursal_id, monto, motivo, motivo_detalle, persona_retira, usuario_id, autorizado_por, compra_id)
         VALUES ($1, $2, $3, $4, 'pago_proveedor', $5, $6, $7, $7, $8)`,
        [
            empresaId,
            turno.id,
            turno.sucursal_id,
            monto,
            `Compra a ${proveedorNombre}`,
            usuario.rows[0]?.nombre || 'Compra a proveedor',
            usuarioId,
            compraId,
        ]
    );
}

// Borra los retiros de caja autogenerados por una compra cuyo turno sigue
// abierto (los de turnos ya cerrados no se pueden deshacer sin descuadrar un
// cierre). Devuelve true si algún retiro quedó en un turno cerrado.
async function revertirRetirosDeCompra(cliente, compraId) {
    const bloqueados = await cliente.query(
        `SELECT r.id FROM retiros_caja r JOIN turnos t ON t.id = r.turno_id
          WHERE r.compra_id = $1 AND t.estado <> 'abierto'`,
        [compraId]
    );
    await cliente.query(
        `DELETE FROM retiros_caja r
          USING turnos t
          WHERE r.turno_id = t.id AND r.compra_id = $1 AND t.estado = 'abierto'`,
        [compraId]
    );
    return bloqueados.rows.length > 0;
}

// Misma logica que calcularVuelto en ventasController, pero para una
// compra no tiene sentido "vuelto" — si sobra plata en la sumatoria de
// pagos es un error de carga, no un vuelto que nos den a nosotros.
function validarPagos(pagos, total) {
    if (!Array.isArray(pagos) || pagos.length === 0) {
        throw new ErrorNegocio('Elegí cómo se pagó: efectivo, transferencia, tarjeta de crédito o débito');
    }
    let suma = 0;
    for (const p of pagos) {
        if (!FORMAS_PAGO.includes(p.formaPago) || !(Number(p.monto) > 0)) {
            throw new ErrorNegocio('Cada pago necesita una forma de cobro válida y un monto mayor a cero');
        }
        suma += Number(p.monto);
    }
    if (Math.abs(suma - total) > 0.01) {
        throw new ErrorNegocio(`Los pagos (Gs ${suma.toLocaleString('es-PY')}) no coinciden con el total (Gs ${total.toLocaleString('es-PY')})`);
    }
}

export async function crearCompra(req, res) {
    const { empresaId, usuarioId, sucursalId } = req.usuario;
    const { proveedorId, tipoPago, pagos, items, numeroFactura, timbrado, fechaCompra } = req.body;
    // CDC de la factura electronica de la que se importo la compra (opcional).
    const cdc = req.body.cdc ? String(req.body.cdc).replace(/\s/g, '') : null;
    if (cdc && !/^\d{44}$/.test(cdc)) {
        return res.status(400).json({ error: 'El CDC de la factura tiene que tener 44 dígitos' });
    }

    if (!proveedorId) {
        return res.status(400).json({ error: 'La compra necesita un proveedor' });
    }
    if (!['contado', 'credito'].includes(tipoPago)) {
        return res.status(400).json({ error: 'tipoPago debe ser contado o credito' });
    }
    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'La compra necesita al menos un producto' });
    }

    try {
        const compra = await transaccionDeEmpresa(empresaId, async (cliente) => {
            if (cdc) {
                const repetida = await cliente.query(
                    `SELECT to_char(fecha_compra, 'DD/MM/YYYY') AS fecha FROM compras WHERE cdc = $1 AND anulada = false LIMIT 1`,
                    [cdc]
                );
                if (repetida.rows[0]) {
                    throw new ErrorNegocio(
                        `Esa factura ya está cargada (compra del ${repetida.rows[0].fecha}). Si fue un error, anulá esa compra primero.`
                    );
                }
            }
            // Misma factura (mismo numero) del mismo proveedor ya cargada, con o
            // sin CDC: se frena y se pregunta, para no cargarla dos veces. Si de
            // verdad es otra (ej. numeracion repetida), se confirma y sigue.
            if (numeroFactura && !req.body.confirmarFacturaRepetida) {
                const repetida = await buscarFacturaRepetida((sql, params) => cliente.query(sql, params), proveedorId, numeroFactura);
                if (repetida) throw new FacturaRepetida(repetida, numeroFactura);
            }
            let total = 0;
            const itemsCalculados = [];

            for (const { productoId, cantidad, precioUnitario, precioContado, precioCredito, precioMayorista, vinculos } of items) {
                if (!(cantidad > 0) || !(precioUnitario >= 0)) {
                    throw new ErrorNegocio('Cada producto necesita una cantidad y un precio de costo válidos');
                }
                const resultado = await cliente.query(
                    `SELECT nombre, precio_costo FROM productos WHERE id = $1 FOR UPDATE`,
                    [productoId]
                );
                if (!resultado.rows[0]) {
                    throw new ErrorNegocio('Uno de los productos ya no existe');
                }
                // Un precio de venta cargado (> 0) por debajo del costo de esta
                // compra casi siempre es un error de tipeo - se bloquea el guardado
                // hasta corregirlo. El 0 = "sin configurar" no cuenta, y el
                // mayorista se deja pasar (vender al costo al por mayor puede ser
                // deliberado); mismo criterio que el aviso del frontend.
                const preciosBajoCosto = [
                    ['contado', precioContado],
                    ['crédito', precioCredito],
                ].filter(([, p]) => Number(p) > 0 && Number(p) < precioUnitario);
                if (preciosBajoCosto.length > 0) {
                    const cuales = preciosBajoCosto.map(([n]) => n).join(' y ');
                    throw new ErrorNegocio(
                        `El precio de ${cuales} de "${resultado.rows[0].nombre}" quedó por debajo del costo de compra (Gs ${Number(precioUnitario).toLocaleString('es-PY')}). Corregilo antes de guardar.`
                    );
                }
                // Costo promedio ponderado por cantidad, no por cantidad de
                // compras: (stock actual * costo promedio actual + cantidad
                // comprada * costo de esta compra) / (stock actual + cantidad
                // comprada). Si nunca hubo costo cargado (0), se usa directo
                // el costo de esta compra en vez de diluir contra un cero
                // falso - y si el stock actual es 0 la formula ya da eso
                // mismo sola, sin necesitar un caso aparte. El stock es el
                // total de todas las sucursales (mismo criterio que
                // inventarioValorizado): el costo es del producto, no de una
                // sucursal puntual.
                const costoPromedioActual = Number(resultado.rows[0].precio_costo);
                let costoPromedioNuevo = precioUnitario;
                if (costoPromedioActual > 0) {
                    const stockResultado = await cliente.query(
                        `SELECT COALESCE(SUM(stock), 0) AS total FROM producto_stock WHERE producto_id = $1`,
                        [productoId]
                    );
                    const stockActual = Number(stockResultado.rows[0].total);
                    // Si el stock quedo en negativo (se vendio sin stock con
                    // "permitir_venta_sin_stock") y esta compra lo trae de
                    // vuelta a cero o menos, diluir contra ese stock negativo
                    // da division por cero o un promedio sin sentido - en ese
                    // caso el costo de esta compra pasa a ser el nuevo costo
                    // promedio directo, mismo criterio que cuando nunca hubo
                    // costo cargado.
                    costoPromedioNuevo =
                        stockActual + cantidad > 0
                            ? (stockActual * costoPromedioActual + cantidad * precioUnitario) / (stockActual + cantidad)
                            : precioUnitario;
                }
                const subtotal = precioUnitario * cantidad;
                total += subtotal;
                itemsCalculados.push({
                    productoId,
                    cantidad,
                    precioUnitario,
                    costoPromedioNuevo,
                    subtotal,
                    precioContado,
                    precioCredito,
                    precioMayorista,
                    vinculos,
                });
            }

            // A centavos: con un costo por unidad de un paquete (ej. 16.340 / 6)
            // la suma queda con decimales de mas, y la columna es NUMERIC(14,2).
            total = Math.round(total * 100) / 100;

            // Compra importada de una factura electronica: si la suma difiere del
            // total de la factura por menos de 1 Gs (redondeo del costo por
            // unidad), se registra el total exacto de la factura.
            const totalFactura = Number(req.body.totalFactura);
            if (cdc && totalFactura > 0 && Math.abs(total - totalFactura) < 1) {
                total = Math.round(totalFactura * 100) / 100;
            }

            if (tipoPago === 'contado') {
                validarPagos(pagos, total);
            }

            const proveedorResultado = await cliente.query(`SELECT id, nombre FROM proveedores WHERE id = $1 FOR UPDATE`, [
                proveedorId,
            ]);
            if (!proveedorResultado.rows[0]) {
                throw new ErrorNegocio('El proveedor ya no existe');
            }
            const proveedorNombre = proveedorResultado.rows[0].nombre;

            const compraInsertada = await cliente.query(
                `INSERT INTO compras (empresa_id, proveedor_id, usuario_id, sucursal_id, tipo_pago, numero_factura, timbrado, fecha_compra, total, saldo_pendiente, cdc)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, CURRENT_DATE), $9, $10, $11)
                 RETURNING id, creado_en, fecha_compra`,
                [empresaId, proveedorId, usuarioId, sucursalId, tipoPago, numeroFactura || null, timbrado || null, fechaCompra || null, total, tipoPago === 'credito' ? total : 0, cdc]
            );
            const compraId = compraInsertada.rows[0].id;

            if (tipoPago === 'contado') {
                const ctxCuentas = await contextoCuentas(cliente.query.bind(cliente));
                for (const p of pagos) {
                    const origen = p.formaPago === 'efectivo' && p.origen === 'caja' ? 'caja' : 'administracion';
                    const { cuentaId, nroOperacion } = cuentaDePago(ctxCuentas, p.formaPago, p.cuentaId, p.nroOperacion);
                    await cliente.query(
                        `INSERT INTO compra_pagos (empresa_id, compra_id, forma_pago, monto, origen, cuenta_id, nro_operacion)
                         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                        [empresaId, compraId, p.formaPago, p.monto, origen, cuentaId, nroOperacion]
                    );
                    if (origen === 'caja') {
                        await generarRetiroPorPagoDeCompra(cliente, {
                            empresaId,
                            usuarioId,
                            compraId,
                            proveedorNombre,
                            monto: p.monto,
                        });
                    }
                }
            } else {
                await cliente.query(`UPDATE proveedores SET saldo = saldo + $2 WHERE id = $1`, [proveedorId, total]);
            }

            for (const item of itemsCalculados) {
                await cliente.query(
                    `INSERT INTO compra_items (empresa_id, compra_id, producto_id, cantidad, precio_unitario, subtotal)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [empresaId, compraId, item.productoId, item.cantidad, item.precioUnitario, item.subtotal]
                );
                // La compra aumenta el stock (al reves de una venta, en la
                // sucursal de quien la carga), actualiza el costo al
                // promedio ponderado ya calculado arriba, y de paso permite
                // fijar los 3 precios de venta ahi mismo (si se mandaron)
                // para no tener que ir a Stock a cargarlos por separado.
                await cliente.query(
                    `UPDATE productos SET
                        precio_costo = $2,
                        precio_contado = COALESCE($3, precio_contado),
                        precio_credito = COALESCE($4, precio_credito),
                        precio_mayorista = COALESCE($5, precio_mayorista)
                     WHERE id = $1`,
                    [
                        item.productoId,
                        item.costoPromedioNuevo,
                        item.precioContado,
                        item.precioCredito,
                        item.precioMayorista,
                    ]
                );
                await cliente.query(
                    `INSERT INTO producto_stock (empresa_id, producto_id, sucursal_id, stock)
                     VALUES ($1, $2, $3, $4)
                     ON CONFLICT (producto_id, sucursal_id) DO UPDATE SET stock = producto_stock.stock + $4`,
                    [empresaId, item.productoId, sucursalId, item.cantidad]
                );
                // Compra importada de una factura electronica: se recuerda que ese
                // codigo del proveedor es este producto y cuantas unidades trae cada
                // paquete, para que la proxima factura se cargue sola.
                const aRecordar = Array.isArray(item.vinculos) ? item.vinculos.slice(0, 20) : [];
                for (const v of aRecordar) {
                    const codigoProveedor = String(v?.codigoProveedor || '').trim();
                    if (!codigoProveedor || !(Number(v.unidadesPorPaquete) > 0)) continue;
                    await cliente.query(
                        `INSERT INTO proveedor_productos
                            (empresa_id, proveedor_id, producto_id, codigo_proveedor, descripcion_proveedor, unidades_por_paquete)
                         VALUES ($1, $2, $3, $4, $5, $6)
                         ON CONFLICT (empresa_id, proveedor_id, codigo_proveedor) DO UPDATE SET
                            producto_id = EXCLUDED.producto_id,
                            descripcion_proveedor = EXCLUDED.descripcion_proveedor,
                            unidades_por_paquete = EXCLUDED.unidades_por_paquete,
                            actualizado_en = now()`,
                        [
                            empresaId,
                            proveedorId,
                            item.productoId,
                            codigoProveedor.slice(0, 80),
                            v.descripcionProveedor ? String(v.descripcionProveedor).slice(0, 200) : null,
                            Number(v.unidadesPorPaquete),
                        ]
                    );
                }
            }

            return {
                id: compraId,
                creadoEn: compraInsertada.rows[0].creado_en,
                fechaCompra: compraInsertada.rows[0].fecha_compra,
                proveedorId,
                tipoPago,
                pagos: tipoPago === 'contado' ? pagos : [],
                total,
                items: itemsCalculados,
            };
        });

        res.status(201).json(compra);
    } catch (error) {
        if (error instanceof FacturaRepetida) {
            return res.status(409).json({ error: error.message, facturaRepetida: true });
        }
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// GET /api/compras/verificar-factura?proveedorId=&numeroFactura=
// Para avisar en pantalla apenas se escribe el numero, antes de confirmar.
export async function verificarFacturaCompra(req, res) {
    const { empresaId } = req.usuario;
    const { proveedorId, numeroFactura } = req.query;
    const repetida = await buscarFacturaRepetida(
        (sql, params) => consultaDeEmpresa(empresaId, sql, params),
        proveedorId,
        numeroFactura
    );
    res.json({ repetida: repetida ? { id: repetida.id, fecha: repetida.fecha, total: Number(repetida.total) } : null });
}

// Ultimo precio pagado por cada producto (solo lectura), para mostrarlo al cargar
// una compra y ver si el producto subio o bajo. Sale de compra_items.precio_unitario
// (el costo exacto de cada compra, congelado), sin contar compras anuladas ni lineas
// de costo 0 (bonificaciones/muestras). Orden: fecha real de la compra, y a igual
// fecha la que se registro despues.
//   ?productoIds=<uuid>,<uuid>...   (hasta 100)
//   ?proveedorId=<uuid>             (opcional: tambien la ultima compra a ESE proveedor)
// Responde { [productoId]: { ultima, anterior, delProveedor } } - cada uno
// { precio, fecha, proveedorId, proveedorNombre } o null.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function ultimosPreciosCompra(req, res) {
    const { empresaId } = req.usuario;
    const ids = String(req.query.productoIds || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    if (ids.length === 0 || ids.length > 100 || !ids.every((id) => UUID_RE.test(id))) {
        return res.status(400).json({ error: 'productoIds debe tener entre 1 y 100 ids válidos' });
    }
    const proveedorId = req.query.proveedorId ? String(req.query.proveedorId) : null;
    if (proveedorId && !UUID_RE.test(proveedorId)) {
        return res.status(400).json({ error: 'proveedorId inválido' });
    }

    const columnas = `ci.producto_id, ci.precio_unitario, to_char(c.fecha_compra, 'YYYY-MM-DD') AS fecha,
                      c.proveedor_id, pr.nombre AS proveedor_nombre`;
    const desde = `FROM compra_items ci
                   JOIN compras c ON c.id = ci.compra_id
                   JOIN proveedores pr ON pr.id = c.proveedor_id
                   WHERE c.anulada = false AND ci.precio_unitario > 0 AND ci.producto_id = ANY($1::uuid[])`;

    const generales = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM (
            SELECT ${columnas},
                   ROW_NUMBER() OVER (PARTITION BY ci.producto_id ORDER BY c.fecha_compra DESC, c.creado_en DESC) AS rn
            ${desde}
         ) t WHERE rn <= 2`,
        [ids]
    );
    const delProveedor = proveedorId
        ? await consultaDeEmpresa(
              empresaId,
              `SELECT * FROM (
                  SELECT ${columnas},
                         ROW_NUMBER() OVER (PARTITION BY ci.producto_id ORDER BY c.fecha_compra DESC, c.creado_en DESC) AS rn
                  ${desde} AND c.proveedor_id = $2
               ) t WHERE rn = 1`,
              [ids, proveedorId]
          )
        : { rows: [] };

    const aCompra = (f) => ({
        precio: Number(f.precio_unitario),
        fecha: f.fecha,
        proveedorId: f.proveedor_id,
        proveedorNombre: f.proveedor_nombre,
    });
    const resultado = Object.fromEntries(ids.map((id) => [id, { ultima: null, anterior: null, delProveedor: null }]));
    for (const f of generales.rows) {
        resultado[f.producto_id][Number(f.rn) === 1 ? 'ultima' : 'anterior'] = aCompra(f);
    }
    for (const f of delProveedor.rows) {
        resultado[f.producto_id].delProveedor = aCompra(f);
    }
    res.json(resultado);
}

// Mismos filtros para el listado y para el resumen, asi lo que suma el
// resumen siempre coincide con lo que se ve en la lista.
function filtroCompras({ q, desde, hasta }) {
    const condiciones = [];
    const valores = [];
    if (q) {
        valores.push(`%${q}%`);
        condiciones.push(`(p.nombre ILIKE $${valores.length} OR p.documento ILIKE $${valores.length} OR c.numero_factura ILIKE $${valores.length})`);
    }
    if (desde) {
        valores.push(desde);
        condiciones.push(`c.creado_en >= $${valores.length}::date`);
    }
    if (hasta) {
        valores.push(hasta);
        condiciones.push(`c.creado_en < ($${valores.length}::date + INTERVAL '1 day')`);
    }
    return { condiciones, valores };
}

// Total comprado en el periodo, separado en contado y credito. Se calcula
// en el servidor (la lista esta limitada a 200 y trae anuladas): una compra
// anulada se devolvio, no cuenta como compra real.
export async function resumenCompras(req, res) {
    const { empresaId } = req.usuario;
    const { condiciones, valores } = filtroCompras(req.query);
    const where = ['c.anulada = false', ...condiciones].join(' AND ');

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT
            COALESCE(SUM(c.total) FILTER (WHERE c.tipo_pago = 'contado'), 0) AS contado,
            COALESCE(SUM(c.total) FILTER (WHERE c.tipo_pago = 'credito'), 0) AS credito,
            COALESCE(SUM(c.total), 0) AS total,
            COUNT(*) AS cantidad_compras,
            COUNT(*) FILTER (WHERE c.tipo_pago = 'contado') AS cantidad_contado,
            COUNT(*) FILTER (WHERE c.tipo_pago = 'credito') AS cantidad_credito
         FROM compras c
         JOIN proveedores p ON p.id = c.proveedor_id
         WHERE ${where}`,
        valores
    );

    res.json(resultado.rows[0]);
}

export async function listarCompras(req, res) {
    const { empresaId } = req.usuario;
    const { condiciones, valores } = filtroCompras(req.query);
    const where = condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '';

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT c.*, p.nombre AS proveedor_nombre
         FROM compras c
         JOIN proveedores p ON p.id = c.proveedor_id
         ${where}
         ORDER BY c.creado_en DESC LIMIT 200`,
        valores
    );

    res.json(resultado.rows);
}

// Detalle de una compra (para verla, editarla o anularla).
export async function obtenerCompra(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;

    const compra = await consultaDeEmpresa(
        empresaId,
        `SELECT c.*, p.nombre AS proveedor_nombre, u.nombre AS usuario_nombre, ua.nombre AS anulada_por_nombre
         FROM compras c
         JOIN proveedores p ON p.id = c.proveedor_id
         LEFT JOIN usuarios u ON u.id = c.usuario_id
         LEFT JOIN usuarios ua ON ua.id = c.anulada_por
         WHERE c.id = $1`,
        [id]
    );
    if (!compra.rows[0]) return res.status(404).json({ error: 'Compra no encontrada' });

    const items = await consultaDeEmpresa(
        empresaId,
        `SELECT ci.*, pr.nombre AS producto_nombre
         FROM compra_items ci JOIN productos pr ON pr.id = ci.producto_id
         WHERE ci.compra_id = $1`,
        [id]
    );
    const pagos = await consultaDeEmpresa(
        empresaId,
        `SELECT forma_pago, monto, origen FROM compra_pagos WHERE compra_id = $1`,
        [id]
    );

    res.json({ ...compra.rows[0], items: items.rows, pagos: pagos.rows });
}

// Anula una compra: revierte el stock que sumó y, si era a crédito, el saldo
// que le cargó al proveedor. La fila queda marcada (nunca se borra). NO revierte
// el costo del producto (el promedio ponderado no se puede "deshacer" con
// exactitud; queda el último costo conocido).
export async function anularCompra(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { id } = req.params;
    const motivo = String(req.body?.motivo || '').trim();

    if (!motivo) return res.status(400).json({ error: 'Indicá el motivo de la anulación' });

    try {
        const resultado = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const compraRes = await cliente.query(
                `SELECT id, tipo_pago, total, saldo_pendiente, proveedor_id, sucursal_id, usuario_id, anulada
                 FROM compras WHERE id = $1 FOR UPDATE`,
                [id]
            );
            const compra = compraRes.rows[0];
            if (!compra) throw new ErrorNegocio('Compra no encontrada');
            if (compra.anulada) throw new ErrorNegocio('Esta compra ya está anulada');
            // Igual que anularVenta: con pagos ya aplicados no se puede anular a
            // ciegas (el saldo del proveedor quedaría desajustado).
            if (compra.tipo_pago === 'credito' && Number(compra.saldo_pendiente) < Number(compra.total)) {
                throw new ErrorNegocio('Esta compra ya tiene pagos aplicados: no se puede anular. Si hace falta corregir la deuda, usá "Ajustar saldo" del proveedor.');
            }

            // Sucursal donde entró el stock (las viejas sin sucursal_id: la del
            // usuario que la cargó).
            let sucursalId = compra.sucursal_id;
            if (!sucursalId) {
                const u = await cliente.query(`SELECT sucursal_id FROM usuarios WHERE id = $1`, [compra.usuario_id]);
                sucursalId = u.rows[0]?.sucursal_id;
            }

            const items = await cliente.query(
                `SELECT producto_id, cantidad FROM compra_items WHERE compra_id = $1`,
                [id]
            );
            for (const it of items.rows) {
                await cliente.query(
                    `UPDATE producto_stock SET stock = stock - $3 WHERE producto_id = $1 AND sucursal_id = $2`,
                    [it.producto_id, sucursalId, it.cantidad]
                );
            }

            if (compra.tipo_pago === 'credito') {
                await cliente.query(
                    `UPDATE proveedores SET saldo = saldo - $2 WHERE id = $1`,
                    [compra.proveedor_id, compra.total]
                );
            }

            // Revierte los retiros de caja autogenerados (si el turno sigue abierto).
            const hayRetiroEnTurnoCerrado = await revertirRetirosDeCompra(cliente, id);

            await cliente.query(
                `UPDATE compras
                    SET anulada = true, anulada_en = now(), anulada_por = $2, motivo_anulacion = $3, saldo_pendiente = 0
                  WHERE id = $1`,
                [id, usuarioId, motivo]
            );
            return { hayRetiroEnTurnoCerrado };
        });
        res.json({
            ok: true,
            aviso: resultado.hayRetiroEnTurnoCerrado
                ? 'Esta compra tenía un pago de caja de un turno ya cerrado: no se pudo revertir automáticamente, ajustá esa caja a mano si hace falta.'
                : null,
        });
    } catch (error) {
        if (error instanceof ErrorNegocio) return res.status(400).json({ error: error.message });
        throw error;
    }
}

// Corrige los datos de una compra ya registrada SIN tocar los ítems: fecha,
// número/timbrado de factura y forma de pago (contado <-> crédito, ajustando
// el saldo del proveedor y los pagos). Para cambiar los productos hay que
// anular y volver a cargar.
export async function editarCompra(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { id } = req.params;
    const b = req.body || {};

    try {
        const compra = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const actualRes = await cliente.query(
                `SELECT c.id, c.tipo_pago, c.total, c.saldo_pendiente, c.proveedor_id, c.anulada, p.nombre AS proveedor_nombre
                 FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
                 WHERE c.id = $1 FOR UPDATE OF c`,
                [id]
            );
            const actual = actualRes.rows[0];
            if (!actual) throw new ErrorNegocio('Compra no encontrada');
            if (actual.anulada) throw new ErrorNegocio('No se puede editar una compra anulada');

            const nuevoTipo = b.tipoPago !== undefined ? b.tipoPago : actual.tipo_pago;
            if (!['contado', 'credito'].includes(nuevoTipo)) {
                throw new ErrorNegocio('tipoPago debe ser contado o credito');
            }

            // Cambio de forma de pago -> ajustar saldo del proveedor y pagos.
            let nuevoSaldoPendiente = Number(actual.saldo_pendiente);
            if (nuevoTipo !== actual.tipo_pago) {
                if (nuevoTipo === 'contado') {
                    if (Number(actual.saldo_pendiente) < Number(actual.total)) {
                        throw new ErrorNegocio('Esta compra ya tiene pagos aplicados: no se puede pasar a contado. Si hace falta corregir la deuda, usá "Ajustar saldo" del proveedor.');
                    }
                    nuevoSaldoPendiente = 0;
                    validarPagos(b.pagos, Number(actual.total));
                    await cliente.query(`DELETE FROM compra_pagos WHERE compra_id = $1`, [id]);
                    const ctxCuentas = await contextoCuentas(cliente.query.bind(cliente));
                    for (const p of b.pagos) {
                        const origen = p.formaPago === 'efectivo' && p.origen === 'caja' ? 'caja' : 'administracion';
                        const { cuentaId, nroOperacion } = cuentaDePago(ctxCuentas, p.formaPago, p.cuentaId, p.nroOperacion);
                        await cliente.query(
                            `INSERT INTO compra_pagos (empresa_id, compra_id, forma_pago, monto, origen, cuenta_id, nro_operacion)
                             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                            [empresaId, id, p.formaPago, p.monto, origen, cuentaId, nroOperacion]
                        );
                        if (origen === 'caja') {
                            await generarRetiroPorPagoDeCompra(cliente, {
                                empresaId,
                                usuarioId,
                                compraId: id,
                                proveedorNombre: actual.proveedor_nombre,
                                monto: p.monto,
                            });
                        }
                    }
                    // Era crédito: se le saca del saldo lo que se le había cargado.
                    await cliente.query(`UPDATE proveedores SET saldo = saldo - $2 WHERE id = $1`, [actual.proveedor_id, actual.total]);
                } else {
                    nuevoSaldoPendiente = Number(actual.total);
                    // Pasa a crédito: se elimina el detalle de pagos y se cargan al saldo;
                    // se revierten los retiros de caja que hubiera generado.
                    await cliente.query(`DELETE FROM compra_pagos WHERE compra_id = $1`, [id]);
                    await revertirRetirosDeCompra(cliente, id);
                    await cliente.query(`UPDATE proveedores SET saldo = saldo + $2 WHERE id = $1`, [actual.proveedor_id, actual.total]);
                }
            }

            await cliente.query(
                `UPDATE compras SET
                    tipo_pago = $2,
                    fecha_compra = COALESCE($3, fecha_compra),
                    numero_factura = CASE WHEN $4::boolean THEN $5 ELSE numero_factura END,
                    timbrado       = CASE WHEN $6::boolean THEN $7 ELSE timbrado END,
                    saldo_pendiente = $8
                 WHERE id = $1`,
                [
                    id,
                    nuevoTipo,
                    b.fechaCompra || null,
                    b.numeroFactura !== undefined,
                    b.numeroFactura || null,
                    b.timbrado !== undefined,
                    b.timbrado || null,
                    nuevoSaldoPendiente,
                ]
            );

            const r = await cliente.query(`SELECT * FROM compras WHERE id = $1`, [id]);
            return r.rows[0];
        });
        res.json(compra);
    } catch (error) {
        if (error instanceof ErrorNegocio) return res.status(400).json({ error: error.message });
        throw error;
    }
}
