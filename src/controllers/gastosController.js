import pool, { consultaDeEmpresa, transaccionDeEmpresa } from '../config/db.js';
import { rangoDelMes } from '../utils/rangoDelMes.js';
import { ErrorNegocio } from '../utils/errorNegocio.js';
import { contextoCuentas, cuentaDePago } from '../utils/cuentasPago.js';

const CATEGORIAS_VALIDAS = [
    'servicios_fijos', 'software_suscripciones', 'personal',
    'vehiculo_transporte', 'equipos_inversion', 'otros',
];
const FORMAS_PAGO_VALIDAS = ['efectivo', 'transferencia', 'tarjeta_credito', 'tarjeta_debito'];

function validarCategoria(categoria) {
    return CATEGORIAS_VALIDAS.includes(categoria);
}

// Mismo patron que generarRetiroPorPagoDeCompra (comprasController): pagar
// un gasto en efectivo "de la caja" genera un retiro contra el turno
// abierto del usuario, asi la reconciliacion de cierre lo refleja solo -
// sin esto, ese efectivo saldria del cajon sin ninguna explicacion en el
// cierre de turno.
async function generarRetiroPorGasto(cliente, { empresaId, usuarioId, gastoId, descripcion, monto }) {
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
            (empresa_id, turno_id, sucursal_id, monto, motivo, motivo_detalle, persona_retira, usuario_id, autorizado_por, gasto_id)
         VALUES ($1, $2, $3, $4, 'gasto_puntual', $5, $6, $7, $7, $8)`,
        [empresaId, turno.id, turno.sucursal_id, monto, descripcion, usuario.rows[0]?.nombre || 'Gasto puntual', usuarioId, gastoId]
    );
}

// Borra el retiro autogenerado por un gasto si su turno sigue abierto
// (uno de un turno ya cerrado no se puede deshacer sin descuadrar un
// cierre) - mismo criterio que revertirRetirosDeCompra.
async function revertirRetiroPorGasto(cliente, gastoId) {
    const bloqueado = await cliente.query(
        `SELECT r.id FROM retiros_caja r JOIN turnos t ON t.id = r.turno_id
          WHERE r.gasto_id = $1 AND t.estado <> 'abierto'`,
        [gastoId]
    );
    await cliente.query(
        `DELETE FROM retiros_caja r
          USING turnos t
          WHERE r.turno_id = t.id AND r.gasto_id = $1 AND t.estado = 'abierto'`,
        [gastoId]
    );
    return bloqueado.rows.length > 0;
}

// ---------------------------------------------------------------------
// Gastos puntuales
// ---------------------------------------------------------------------

export async function listarGastos(req, res) {
    const { empresaId } = req.usuario;
    const { desde, hasta } = req.query;

    // Solo gastos efectivamente pagados: los pendientes viven en "Por pagar"
    // y los omitidos no cuentan para nada.
    const condiciones = [`estado = 'pagado'`];
    const valores = [];
    if (desde) {
        valores.push(desde);
        condiciones.push(`fecha_gasto >= $${valores.length}::date`);
    }
    if (hasta) {
        valores.push(hasta);
        condiciones.push(`fecha_gasto < ($${valores.length}::date + INTERVAL '1 day')`);
    }
    const where = condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '';

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM gastos ${where} ORDER BY fecha_gasto DESC, creado_en DESC LIMIT 300`,
        valores
    );
    res.json(resultado.rows);
}

export async function crearGasto(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { categoria, descripcion, monto, fechaGasto, ordenProduccionId, formaPago, origen, cuentaId: cuentaIdBody, nroOperacion: nroOperacionBody } = req.body;

    if (!validarCategoria(categoria)) {
        return res.status(400).json({ error: 'Categoría inválida' });
    }
    if (!descripcion || !descripcion.trim()) {
        return res.status(400).json({ error: 'La descripción es obligatoria' });
    }
    if (!(Number(monto) > 0)) {
        return res.status(400).json({ error: 'El monto debe ser mayor a cero' });
    }
    if (!FORMAS_PAGO_VALIDAS.includes(formaPago)) {
        return res.status(400).json({ error: 'Indicá cómo se pagó este gasto' });
    }
    const origenFinal = formaPago === 'efectivo' && origen === 'caja' ? 'caja' : formaPago === 'efectivo' ? 'administracion' : null;

    try {
        const gasto = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const ctxCuentas = await contextoCuentas(cliente.query.bind(cliente));
            const { cuentaId, nroOperacion } = cuentaDePago(ctxCuentas, formaPago, cuentaIdBody, nroOperacionBody);
            const gastoInsertado = await cliente.query(
                `INSERT INTO gastos (empresa_id, categoria, descripcion, monto, fecha_gasto, usuario_id, orden_produccion_id, forma_pago, origen, cuenta_id, nro_operacion)
                 VALUES ($1, $2, $3, $4, COALESCE($5, CURRENT_DATE), $6, $7, $8, $9, $10, $11)
                 RETURNING *`,
                [empresaId, categoria, descripcion.trim(), monto, fechaGasto || null, usuarioId, ordenProduccionId || null, formaPago, origenFinal, cuentaId, nroOperacion]
            );
            const nuevoGasto = gastoInsertado.rows[0];

            if (origenFinal === 'caja') {
                await generarRetiroPorGasto(cliente, {
                    empresaId,
                    usuarioId,
                    gastoId: nuevoGasto.id,
                    descripcion: nuevoGasto.descripcion,
                    monto: nuevoGasto.monto,
                });
            }

            return nuevoGasto;
        });
        res.status(201).json(gasto);
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

export async function actualizarGasto(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    const { categoria, descripcion, monto, fechaGasto } = req.body;

    if (categoria !== undefined && !validarCategoria(categoria)) {
        return res.status(400).json({ error: 'Categoría inválida' });
    }

    const resultado = await consultaDeEmpresa(
        empresaId,
        `UPDATE gastos SET
            categoria = COALESCE($2, categoria),
            descripcion = COALESCE($3, descripcion),
            monto = COALESCE($4, monto),
            fecha_gasto = COALESCE($5, fecha_gasto)
         WHERE id = $1
         RETURNING *`,
        [id, categoria, descripcion, monto, fechaGasto]
    );
    if (!resultado.rows[0]) {
        return res.status(404).json({ error: 'Gasto no encontrado' });
    }
    res.json(resultado.rows[0]);
}

export async function eliminarGasto(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;

    try {
        const resultado = await transaccionDeEmpresa(empresaId, async (cliente) => {
            // Si este gasto genero un retiro de caja (efectivo "de la caja")
            // y su turno ya cerro, no se puede deshacer sin descuadrar ese
            // cierre - se avisa en vez de dejar un retiro huerfano o fallar
            // con un error de base de datos por la referencia (gasto_id).
            const bloqueado = await revertirRetiroPorGasto(cliente, id);
            if (bloqueado) {
                throw new ErrorNegocio(
                    'Este gasto generó un retiro de caja en un turno que ya cerró — no se puede eliminar sin descuadrar ese cierre.'
                );
            }
            // Un gasto que nacio de una plantilla recurrente no se borra: si se
            // borrara, la precarga lo volveria a crear al abrir el mes. Se
            // marca "omitido" (no cuenta en ningun lado y no se regenera).
            const omitido = await cliente.query(
                `UPDATE gastos SET estado = 'omitido' WHERE id = $1 AND recurrente_id IS NOT NULL RETURNING id`,
                [id]
            );
            if (omitido.rows[0]) return omitido.rows[0];
            const borrado = await cliente.query(`DELETE FROM gastos WHERE id = $1 RETURNING id`, [id]);
            return borrado.rows[0];
        });
        if (!resultado) {
            return res.status(404).json({ error: 'Gasto no encontrado' });
        }
        res.json({ ok: true });
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// ---------------------------------------------------------------------
// Gastos recurrentes (plantillas)
// ---------------------------------------------------------------------

export async function listarRecurrentes(req, res) {
    const { empresaId } = req.usuario;
    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM gastos_recurrentes ORDER BY activo DESC, descripcion ASC`,
        []
    );
    res.json(resultado.rows);
}

export async function crearRecurrente(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { categoria, descripcion, montoAproximado, diaVencimiento } = req.body;

    if (!validarCategoria(categoria)) {
        return res.status(400).json({ error: 'Categoría inválida' });
    }
    if (!descripcion || !descripcion.trim()) {
        return res.status(400).json({ error: 'La descripción es obligatoria' });
    }
    if (!(Number(montoAproximado) > 0)) {
        return res.status(400).json({ error: 'El monto debe ser mayor a cero' });
    }
    const dia = diaVencimiento === undefined || diaVencimiento === null || diaVencimiento === '' ? null : Number(diaVencimiento);
    if (dia !== null && !(Number.isInteger(dia) && dia >= 1 && dia <= 31)) {
        return res.status(400).json({ error: 'El día de vencimiento debe estar entre 1 y 31' });
    }

    const resultado = await consultaDeEmpresa(
        empresaId,
        `INSERT INTO gastos_recurrentes (empresa_id, categoria, descripcion, monto_aproximado, dia_vencimiento, usuario_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [empresaId, categoria, descripcion.trim(), montoAproximado, dia, usuarioId]
    );
    res.status(201).json(resultado.rows[0]);
}

export async function actualizarRecurrente(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    const { categoria, descripcion, montoAproximado, activo, diaVencimiento } = req.body;

    if (categoria !== undefined && !validarCategoria(categoria)) {
        return res.status(400).json({ error: 'Categoría inválida' });
    }
    // diaVencimiento: undefined = no tocar, null/'' = quitar, 1-31 = fijar.
    const tocaDia = diaVencimiento !== undefined;
    const dia = diaVencimiento === null || diaVencimiento === '' ? null : Number(diaVencimiento);
    if (tocaDia && dia !== null && !(Number.isInteger(dia) && dia >= 1 && dia <= 31)) {
        return res.status(400).json({ error: 'El día de vencimiento debe estar entre 1 y 31' });
    }

    const resultado = await consultaDeEmpresa(
        empresaId,
        `UPDATE gastos_recurrentes SET
            categoria = COALESCE($2, categoria),
            descripcion = COALESCE($3, descripcion),
            monto_aproximado = COALESCE($4, monto_aproximado),
            activo = COALESCE($5, activo),
            dia_vencimiento = CASE WHEN $6::boolean THEN $7::smallint ELSE dia_vencimiento END
         WHERE id = $1
         RETURNING *`,
        [id, categoria, descripcion, montoAproximado, activo, tocaDia, dia]
    );
    if (!resultado.rows[0]) {
        return res.status(404).json({ error: 'Gasto recurrente no encontrado' });
    }
    res.json(resultado.rows[0]);
}

// ---------------------------------------------------------------------
// Prestamos
// ---------------------------------------------------------------------

export async function listarPrestamos(req, res) {
    const { empresaId } = req.usuario;
    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM prestamos ORDER BY activo DESC, creado_en DESC`,
        []
    );
    res.json(resultado.rows);
}

export async function crearPrestamo(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { montoRecibido, saldoPendiente, cuotaMensual, tasaInteres, proximoVencimiento } = req.body;

    if (!(Number(montoRecibido) > 0)) {
        return res.status(400).json({ error: 'El monto recibido debe ser mayor a cero' });
    }
    if (!(Number(cuotaMensual) > 0)) {
        return res.status(400).json({ error: 'La cuota mensual debe ser mayor a cero' });
    }

    const resultado = await consultaDeEmpresa(
        empresaId,
        `INSERT INTO prestamos (empresa_id, monto_recibido, saldo_pendiente, cuota_mensual, tasa_interes, proximo_vencimiento, usuario_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
            empresaId,
            montoRecibido,
            saldoPendiente ?? montoRecibido,
            cuotaMensual,
            tasaInteres || null,
            proximoVencimiento || null,
            usuarioId,
        ]
    );
    res.status(201).json(resultado.rows[0]);
}

export async function actualizarPrestamo(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    const { saldoPendiente, cuotaMensual, tasaInteres, proximoVencimiento, activo } = req.body;

    const resultado = await consultaDeEmpresa(
        empresaId,
        `UPDATE prestamos SET
            saldo_pendiente = COALESCE($2, saldo_pendiente),
            cuota_mensual = COALESCE($3, cuota_mensual),
            tasa_interes = COALESCE($4, tasa_interes),
            proximo_vencimiento = COALESCE($5, proximo_vencimiento),
            activo = COALESCE($6, activo)
         WHERE id = $1
         RETURNING *`,
        [id, saldoPendiente, cuotaMensual, tasaInteres, proximoVencimiento, activo]
    );
    if (!resultado.rows[0]) {
        return res.status(404).json({ error: 'Préstamo no encontrado' });
    }
    res.json(resultado.rows[0]);
}

// Registra el pago de la cuota del mes: resta cuota_mensual (o un monto
// puntual) del saldo pendiente y adelanta un mes el proximo vencimiento.
export async function pagarCuotaPrestamo(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    const { monto } = req.body;

    const actual = await consultaDeEmpresa(empresaId, `SELECT * FROM prestamos WHERE id = $1`, [id]);
    const prestamo = actual.rows[0];
    if (!prestamo) {
        return res.status(404).json({ error: 'Préstamo no encontrado' });
    }

    const montoPagado = Number(monto) > 0 ? Number(monto) : Number(prestamo.cuota_mensual);
    const nuevoSaldo = Math.max(0, Number(prestamo.saldo_pendiente) - montoPagado);
    const nuevoVencimiento = prestamo.proximo_vencimiento
        ? new Date(new Date(prestamo.proximo_vencimiento).setMonth(new Date(prestamo.proximo_vencimiento).getMonth() + 1))
            .toISOString()
            .slice(0, 10)
        : null;

    const resultado = await consultaDeEmpresa(
        empresaId,
        `UPDATE prestamos SET saldo_pendiente = $2, proximo_vencimiento = $3 WHERE id = $1 RETURNING *`,
        [id, nuevoSaldo, nuevoVencimiento]
    );
    res.json(resultado.rows[0]);
}

// ---------------------------------------------------------------------
// Balance mensual
// ---------------------------------------------------------------------

export async function obtenerBalanceMensual(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    // Un periodo personalizado (desde/hasta) no dispara la precarga de
    // recurrentes: esa precarga es un concepto mensual (un gasto por mes),
    // y generarla para una ventana arbitraria duplicaria gastos cada vez
    // que se elige un rango distinto dentro del mismo mes.
    const rangoPersonalizado = Boolean(req.query.desde && req.query.hasta);
    const { desde, hasta } = rangoPersonalizado
        ? { desde: req.query.desde, hasta: req.query.hasta }
        : rangoDelMes(req.query.mes);

    if (!rangoPersonalizado) {
        await precargarRecurrentes(empresaId, usuarioId, desde, hasta);
    }

    const whereFecha = (columna) => `${columna} >= $1::date AND ${columna} < ($2::date + INTERVAL '1 day')`;

    const ventasContado = await consultaDeEmpresa(
        empresaId,
        `SELECT COALESCE(SUM(total), 0) AS total FROM ventas WHERE anulada = false AND tipo_pago <> 'credito' AND ${whereFecha('creado_en')}`,
        [desde, hasta]
    );
    const cobrosFiado = await consultaDeEmpresa(
        empresaId,
        `SELECT COALESCE(SUM(monto), 0) AS total FROM cobros WHERE ${whereFecha('creado_en')}`,
        [desde, hasta]
    );
    const gastosPorCategoria = await consultaDeEmpresa(
        empresaId,
        `SELECT categoria, COALESCE(SUM(monto), 0) AS total FROM gastos
         WHERE estado = 'pagado' AND ${whereFecha('fecha_gasto')} GROUP BY categoria`,
        [desde, hasta]
    );
    // Gastos fijos del periodo que todavia no se confirmaron: no cuentan en el
    // resultado, se muestran aparte como "por pagar" (monto estimado).
    const porPagar = await consultaDeEmpresa(
        empresaId,
        `SELECT COUNT(*)::int AS cantidad, COALESCE(SUM(monto), 0) AS total FROM gastos
         WHERE estado = 'pendiente' AND ${whereFecha('fecha_gasto')}`,
        [desde, hasta]
    );
    // Costo de lo efectivamente vendido en el periodo (a costo promedio
    // ponderado, congelado por venta - ver venta_items.costo_unitario), no
    // lo que se pago a proveedores ese mes: pagar stock que todavia no se
    // vendio no es una perdida, y contarlo aparte de la venta que lo
    // origina inflaria o desinflaria el resultado segun cuando se compro.
    // Se cuentan tanto ventas de contado como a credito - el costo sale de
    // la mercaderia cuando se vende, no cuando se cobra.
    const costoMercaderiaVendida = await consultaDeEmpresa(
        empresaId,
        `SELECT COALESCE(SUM(vi.cantidad * vi.costo_unitario), 0) AS total
         FROM venta_items vi
         JOIN ventas v ON v.id = vi.venta_id
         WHERE v.anulada = false AND ${whereFecha('v.creado_en')}`,
        [desde, hasta]
    );
    const consumoInterno = await consultaDeEmpresa(
        empresaId,
        `SELECT COALESCE(SUM(cantidad * costo_unitario), 0) AS total FROM salidas_stock
         WHERE motivo = 'consumo_interno' AND ${whereFecha('fecha')}`,
        [desde, hasta]
    );
    const merma = await consultaDeEmpresa(
        empresaId,
        `SELECT COALESCE(SUM(cantidad * costo_unitario), 0) AS total FROM salidas_stock
         WHERE motivo IN ('merma_vencimiento', 'rotura_robo') AND ${whereFecha('fecha')}`,
        [desde, hasta]
    );
    const prestamos = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM prestamos WHERE activo = true ORDER BY creado_en DESC`,
        []
    );
    // Se separa "pago_proveedor" segun si esta vinculado a una compra
    // (compra_id) y "gasto_puntual" segun si esta vinculado a un gasto
    // (gasto_id) o fue cargado suelto a mano desde Caja - ver el desglose
    // de retirosOperativos mas abajo para el porque.
    const retirosPorMotivo = await consultaDeEmpresa(
        empresaId,
        `SELECT motivo, (compra_id IS NULL) AS sin_compra, (gasto_id IS NULL) AS sin_gasto,
                COALESCE(SUM(monto), 0) AS total
         FROM retiros_caja WHERE ${whereFecha('creado_en')} GROUP BY motivo, (compra_id IS NULL), (gasto_id IS NULL)`,
        [desde, hasta]
    );

    const desglose = Object.fromEntries(gastosPorCategoria.rows.map((f) => [f.categoria, Number(f.total)]));
    const inversionEquipos = desglose.equipos_inversion || 0;
    const gastosOperativos = gastosPorCategoria.rows
        .filter((f) => f.categoria !== 'equipos_inversion')
        .reduce((acumulado, f) => acumulado + Number(f.total), 0);

    // Retiros de caja: segun el motivo se cuentan como gasto operativo
    // (pago a proveedor sin compra asociada / gasto puntual), quedan aparte
    // sin afectar el resultado (retiro personal del dueno, mismo trato que
    // prestamos e inversion en equipos), o quedan marcados para revisar a
    // mano (envio con tercero / otro) - no se sabe de antemano si son gasto
    // del negocio o no, asi que no se cuentan solos en ningun lado.
    //
    // "pago_proveedor" con compra_id (el retiro que el sistema genera solo
    // al pagar una compra en efectivo) NO se cuenta como gasto operativo:
    // esa mercaderia ya se va a descontar como costoMercaderiaVendida el
    // dia que se venda (o queda como inversion en stock sin vender todavia,
    // igual que "pagar stock que no se vendio no es una perdida" en el
    // comentario de costoMercaderiaVendida mas arriba). Contarlo aca de
    // nuevo duplicaba el mismo costo. Se muestra aparte, informativo, para
    // que no desaparezca de la vista sin explicacion.
    //
    // "gasto_puntual" con gasto_id (el retiro que el sistema genera solo
    // al pagar un gasto en efectivo "de la caja") tampoco se cuenta aca:
    // ese mismo monto ya esta adentro de gastosOperativos, via la tabla
    // gastos. Solo el "gasto puntual" cargado suelto desde Caja (sin pasar
    // por Gastos) es un gasto real que no esta contado en ningun otro lado.
    let pagoProveedorSinCompra = 0;
    let pagoProveedorConCompra = 0;
    let gastoPuntualSinGasto = 0;
    let gastoPuntualConGasto = 0;
    let retirosPersonales = 0;
    let retirosARevisar = 0;
    for (const fila of retirosPorMotivo.rows) {
        const monto = Number(fila.total);
        if (fila.motivo === 'pago_proveedor') {
            if (fila.sin_compra) pagoProveedorSinCompra += monto;
            else pagoProveedorConCompra += monto;
        } else if (fila.motivo === 'gasto_puntual') {
            if (fila.sin_gasto) gastoPuntualSinGasto += monto;
            else gastoPuntualConGasto += monto;
        } else if (fila.motivo === 'retiro_personal') {
            retirosPersonales += monto;
        } else if (fila.motivo === 'envio_tercero' || fila.motivo === 'otro') {
            retirosARevisar += monto;
        }
    }
    const retirosOperativos = pagoProveedorSinCompra + gastoPuntualSinGasto;

    const ingresos = Math.round(Number(ventasContado.rows[0].total) + Number(cobrosFiado.rows[0].total));
    const montoCostoMercaderiaVendida = Math.round(Number(costoMercaderiaVendida.rows[0].total));
    const montoConsumoInterno = Math.round(Number(consumoInterno.rows[0].total));
    const montoMerma = Math.round(Number(merma.rows[0].total));
    const resultadoOperativo =
        ingresos - gastosOperativos - montoCostoMercaderiaVendida - montoConsumoInterno - montoMerma - retirosOperativos;

    res.json({
        desde,
        hasta,
        ingresos,
        ventasContado: Number(ventasContado.rows[0].total),
        cobrosFiado: Number(cobrosFiado.rows[0].total),
        gastosOperativos,
        gastosPorCategoria: desglose,
        costoMercaderiaVendida: montoCostoMercaderiaVendida,
        consumoInterno: montoConsumoInterno,
        merma: montoMerma,
        retirosOperativos,
        resultadoOperativo,
        inversionEquipos,
        prestamos: prestamos.rows,
        retirosPersonales,
        retirosARevisar,
        pagoProveedorYaEnCosto: pagoProveedorConCompra,
        porPagar: { cantidad: porPagar.rows[0].cantidad, total: Number(porPagar.rows[0].total) },
    });
}

// ---------------------------------------------------------------------
// Gastos fijos "por pagar": precarga + confirmacion de pago y monto real
// ---------------------------------------------------------------------

// Precarga perezosa (no hay scheduler): cada plantilla activa que todavia no
// tenga un gasto generado para el mes [desde, hasta] se crea como PENDIENTE,
// con el monto aproximado como estimado y sin forma de pago. No cuenta en el
// balance hasta que el dueno confirma el pago con el monto real. No se genera
// para meses futuros ni anteriores a la creacion de la plantilla.
async function precargarRecurrentes(empresaId, usuarioId, desde, hasta) {
    await transaccionDeEmpresa(empresaId, async (cliente) => {
        await cliente.query(
            `INSERT INTO gastos
                (empresa_id, categoria, descripcion, monto, monto_estimado, fecha_gasto, fecha_vencimiento,
                 recurrente_id, usuario_id, estado)
             SELECT gr.empresa_id, gr.categoria, gr.descripcion, gr.monto_aproximado, gr.monto_aproximado, $1::date,
                    CASE WHEN gr.dia_vencimiento IS NULL THEN NULL
                         ELSE $1::date + (LEAST(gr.dia_vencimiento,
                              EXTRACT(day FROM (date_trunc('month', $1::date) + INTERVAL '1 month - 1 day'))::int) - 1)
                    END,
                    gr.id, $3::uuid, 'pendiente'
               FROM gastos_recurrentes gr
              WHERE gr.activo = true
                AND gr.creado_en::date <= $2::date
                AND $1::date <= CURRENT_DATE
                AND NOT EXISTS (
                    SELECT 1 FROM gastos g
                     WHERE g.recurrente_id = gr.id
                       AND g.fecha_gasto >= $1::date AND g.fecha_gasto <= $2::date
                )`,
            [desde, hasta, usuarioId]
        );
    });
}

export async function listarPorPagar(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { desde, hasta } = rangoDelMes();
    await precargarRecurrentes(empresaId, usuarioId, desde, hasta);

    const pendientes = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM gastos WHERE estado = 'pendiente'
          ORDER BY fecha_vencimiento NULLS LAST, fecha_gasto, descripcion`,
        []
    );
    // Gastos fijos del mes ya pagados: los que no tienen datos de pago son los
    // precargados antes de esta funcion (se cuentan en el balance, pero sin
    // forma de pago ni monto confirmado) y se pueden completar.
    const delMes = await consultaDeEmpresa(
        empresaId,
        `SELECT * FROM gastos
          WHERE estado = 'pagado' AND recurrente_id IS NOT NULL
            AND fecha_gasto >= $1::date AND fecha_gasto <= $2::date
          ORDER BY descripcion`,
        [desde, hasta]
    );
    res.json({
        pendientes: pendientes.rows,
        sinDatos: delMes.rows.filter((g) => !g.forma_pago),
        confirmados: delMes.rows.filter((g) => g.forma_pago),
    });
}

export async function confirmarPagoGasto(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { id } = req.params;
    const { monto, fechaPago, formaPago, origen, cuentaId: cuentaIdBody, nroOperacion: nroOperacionBody } = req.body;

    if (!(Number(monto) > 0)) {
        return res.status(400).json({ error: 'Poné el monto real que pagaste' });
    }
    if (!FORMAS_PAGO_VALIDAS.includes(formaPago)) {
        return res.status(400).json({ error: 'Indicá cómo se pagó' });
    }
    const origenFinal = formaPago === 'efectivo' && origen === 'caja' ? 'caja' : formaPago === 'efectivo' ? 'administracion' : null;

    try {
        const gasto = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const actual = await cliente.query(`SELECT * FROM gastos WHERE id = $1 FOR UPDATE`, [id]);
            const g = actual.rows[0];
            if (!g) throw new ErrorNegocio('Gasto no encontrado');
            // Se puede confirmar uno pendiente o completar uno precargado
            // antes de existir este flujo (pagado, de plantilla, sin datos).
            const completaViejo = g.estado === 'pagado' && g.recurrente_id && !g.forma_pago;
            if (g.estado !== 'pendiente' && !completaViejo) {
                throw new ErrorNegocio('Este gasto ya fue confirmado u omitido');
            }
            const ctxCuentas = await contextoCuentas(cliente.query.bind(cliente));
            const { cuentaId, nroOperacion } = cuentaDePago(ctxCuentas, formaPago, cuentaIdBody, nroOperacionBody);
            const actualizado = await cliente.query(
                `UPDATE gastos SET
                    estado = 'pagado', monto = $2, monto_estimado = COALESCE(monto_estimado, monto),
                    fecha_pago = COALESCE($3::date, CURRENT_DATE),
                    forma_pago = $4, origen = $5, cuenta_id = $6, nro_operacion = $7
                  WHERE id = $1 RETURNING *`,
                [id, monto, fechaPago || null, formaPago, origenFinal, cuentaId, nroOperacion]
            );
            const confirmado = actualizado.rows[0];
            if (origenFinal === 'caja') {
                await generarRetiroPorGasto(cliente, {
                    empresaId,
                    usuarioId,
                    gastoId: confirmado.id,
                    descripcion: confirmado.descripcion,
                    monto: confirmado.monto,
                });
            }
            return confirmado;
        });
        res.json(gasto);
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// Deshace una confirmacion (se confirmo con un dato mal): vuelve a pendiente
// con el monto estimado y revierte el retiro de caja si el turno sigue abierto.
export async function deshacerPagoGasto(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    try {
        const gasto = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const actual = await cliente.query(`SELECT * FROM gastos WHERE id = $1 FOR UPDATE`, [id]);
            const g = actual.rows[0];
            if (!g || !g.recurrente_id || g.estado !== 'pagado') {
                throw new ErrorNegocio('Este gasto no se puede volver a "por pagar"');
            }
            const bloqueado = await revertirRetiroPorGasto(cliente, id);
            if (bloqueado) {
                throw new ErrorNegocio(
                    'Este pago salió de una caja que ya cerró — no se puede deshacer sin descuadrar ese cierre.'
                );
            }
            const r = await cliente.query(
                `UPDATE gastos SET estado = 'pendiente', monto = COALESCE(monto_estimado, monto),
                        forma_pago = NULL, origen = NULL, cuenta_id = NULL, nro_operacion = NULL, fecha_pago = NULL
                  WHERE id = $1 RETURNING *`,
                [id]
            );
            return r.rows[0];
        });
        res.json(gasto);
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// "Este mes no llegó / no se paga": el pendiente deja de aparecer y no cuenta.
export async function omitirPagoGasto(req, res) {
    const { empresaId } = req.usuario;
    const resultado = await consultaDeEmpresa(
        empresaId,
        `UPDATE gastos SET estado = 'omitido' WHERE id = $1 AND estado = 'pendiente' RETURNING id`,
        [req.params.id]
    );
    if (!resultado.rows[0]) {
        return res.status(404).json({ error: 'No hay un gasto pendiente con ese id' });
    }
    res.json({ ok: true });
}
