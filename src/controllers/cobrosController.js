import { transaccionDeEmpresa, consultaDeEmpresa } from '../config/db.js';
import { ErrorNegocio } from '../utils/errorNegocio.js';
import { turnoAbiertoDe } from './turnosController.js';
import { calcularCodigoVerificacion } from '../utils/verificacionRecibo.js';
import { tienePermiso } from '../utils/permisos.js';
import { contextoCuentas, cuentaDePago } from '../utils/cuentasPago.js';
import { emitirCuponesDeCobro } from '../utils/cuponesSorteo.js';

const FORMAS_PAGO = ['efectivo', 'transferencia', 'tarjeta_credito', 'tarjeta_debito'];

function validarPagos(pagos, monto) {
    if (!Array.isArray(pagos) || pagos.length === 0) {
        throw new ErrorNegocio('Elegí cómo se cobró: efectivo, transferencia, tarjeta de crédito o débito');
    }
    let suma = 0;
    for (const p of pagos) {
        if (!FORMAS_PAGO.includes(p.formaPago) || !(Number(p.monto) > 0)) {
            throw new ErrorNegocio('Cada pago necesita una forma de cobro válida y un monto mayor a cero');
        }
        suma += Number(p.monto);
    }
    if (Math.abs(suma - monto) > 0.01) {
        throw new ErrorNegocio(`Los pagos (Gs ${suma.toLocaleString('es-PY')}) no coinciden con el monto a cobrar (Gs ${monto.toLocaleString('es-PY')})`);
    }
}

// Facturas (ventas a credito) pendientes de un cliente, para elegir antes
// de cobrar a cual(es) corresponde el pago. numero_ticket/numero_formateado
// van igual que en crearCobro, para armar la misma etiqueta de referencia
// que ya usa el recibo ("Factura X" / "Ticket N° Y") en el selector.
export async function facturasPendientes(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT v.id, v.total, v.saldo_pendiente, v.vencimiento, v.creado_en,
                v.numero_ticket, de.numero_formateado AS de_numero_formateado
         FROM ventas v
         LEFT JOIN documentos_electronicos de ON de.venta_id = v.id AND de.estado = 'aprobado'
         WHERE v.cliente_id = $1 AND v.tipo_pago = 'credito' AND v.saldo_pendiente > 0
         ORDER BY v.vencimiento ASC, v.creado_en ASC`,
        [id]
    );

    res.json(resultado.rows);
}

// Registra un cobro (con recibo numerado) y lo aplica a las facturas que el
// usuario eligio (facturaIds), de la mas vencida a la mas nueva dentro de
// esa seleccion, hasta agotar el monto. El tope de cuanto se puede cobrar
// sigue siendo el saldo total del cliente (no la suma de lo seleccionado):
// clientes.saldo no siempre esta respaldado por una fila de ventas (saldo
// migrado/ajustado a mano via ajustes_saldo_cliente o importacion CSV), asi
// que limitar el cobro a la suma de facturas elegidas dejaria imposible de
// cobrar esa parte no rastreada. Si el monto supera lo que suman las
// facturas elegidas, el excedente baja clientes.saldo sin quedar aplicado
// a ninguna factura puntual (mismo comportamiento que ya existia).
export async function crearCobro(req, res) {
    const { empresaId, usuarioId } = req.usuario;
    const { id: clienteId } = req.params;
    const { monto, pagos, facturaIds, incluirSaldoSinFactura } = req.body;

    if (!Array.isArray(facturaIds)) {
        return res.status(400).json({ error: 'facturaIds debe ser una lista (puede ser vacía si el cliente no tiene facturas pendientes)' });
    }

    if (!(Number(monto) > 0)) {
        return res.status(400).json({ error: 'El monto debe ser mayor a cero' });
    }
    try {
        validarPagos(pagos, Number(monto));
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }

    try {
        const cobro = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const clienteResultado = await cliente.query(`SELECT nombre, saldo FROM clientes WHERE id = $1 FOR UPDATE`, [
                clienteId,
            ]);
            const clienteFila = clienteResultado.rows[0];
            if (!clienteFila) {
                throw new ErrorNegocio('El cliente no existe');
            }
            if (Number(monto) > Number(clienteFila.saldo)) {
                throw new ErrorNegocio(
                    `No te debe tanto: el saldo es Gs ${Number(clienteFila.saldo).toLocaleString('es-PY')}`
                );
            }

            // Numeracion correlativa: el UPDATE bloquea la fila de la empresa,
            // asi dos cobros al mismo tiempo nunca sacan el mismo numero.
            const numeroResultado = await cliente.query(
                `UPDATE empresas SET siguiente_numero_recibo = siguiente_numero_recibo + 1
                 WHERE id = $1
                 RETURNING siguiente_numero_recibo - 1 AS numero`,
                [empresaId]
            );
            const numeroRecibo = numeroResultado.rows[0].numero;
            const turnoId = await turnoAbiertoDe(cliente, usuarioId);

            const cobroInsertado = await cliente.query(
                `INSERT INTO cobros (empresa_id, cliente_id, usuario_id, turno_id, numero_recibo, monto)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id, creado_en`,
                [empresaId, clienteId, usuarioId, turnoId, numeroRecibo, monto]
            );
            const cobroId = cobroInsertado.rows[0].id;

            const ctxCuentas = await contextoCuentas(cliente.query.bind(cliente));
            for (const p of pagos) {
                const { cuentaId, nroOperacion } = cuentaDePago(ctxCuentas, p.formaPago, p.cuentaId, p.nroOperacion);
                await cliente.query(
                    `INSERT INTO cobro_pagos (empresa_id, cobro_id, forma_pago, monto, cuenta_id, nro_operacion)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [empresaId, cobroId, p.formaPago, p.monto, cuentaId, nroOperacion]
                );
            }

            // Facturas elegidas por el usuario (nunca todas las pendientes
            // sin preguntar, como antes) - numero_ticket/numero_formateado
            // se traen para armar la misma referencia que ya usa el recibo.
            let facturas = { rows: [] };
            if (facturaIds.length > 0) {
                facturas = await cliente.query(
                    `SELECT v.id, v.saldo_pendiente, v.numero_ticket, de.numero_formateado AS de_numero_formateado
                     FROM ventas v
                     LEFT JOIN documentos_electronicos de ON de.venta_id = v.id AND de.estado = 'aprobado'
                     WHERE v.id = ANY($1::uuid[]) AND v.cliente_id = $2 AND v.tipo_pago = 'credito' AND v.saldo_pendiente > 0
                     ORDER BY v.vencimiento ASC, v.creado_en ASC
                     FOR UPDATE OF v`,
                    [facturaIds, clienteId]
                );
                if (facturas.rows.length !== facturaIds.length) {
                    throw new ErrorNegocio('Una de las facturas elegidas ya no está pendiente — actualizá la pantalla e intentá de nuevo');
                }
            } else if (!incluirSaldoSinFactura) {
                // facturaIds vacio sin marcar "incluir saldo sin factura" solo
                // es valido si el cliente realmente no tiene ninguna factura
                // pendiente (saldo migrado/ajustado sin ventas asociadas) - si
                // tiene alguna, hay que elegir explicitamente que cobrar (una
                // factura, el saldo sin factura, o ambos).
                const pendientesResultado = await cliente.query(
                    `SELECT 1 FROM ventas WHERE cliente_id = $1 AND tipo_pago = 'credito' AND saldo_pendiente > 0 LIMIT 1`,
                    [clienteId]
                );
                if (pendientesResultado.rows.length > 0) {
                    throw new ErrorNegocio('Elegí a qué factura(s) corresponde este pago');
                }
            }
            // Si incluirSaldoSinFactura vino true, se acepta facturaIds vacio
            // sin este chequeo aunque el cliente tenga otras facturas
            // pendientes sin elegir - el usuario decidio a proposito cobrar
            // solo la parte sin factura, dejando esas otras intactas.

            let restante = Number(monto);
            const aplicaciones = [];
            for (const factura of facturas.rows) {
                if (restante <= 0) break;
                const aplicado = Math.min(restante, Number(factura.saldo_pendiente));
                await cliente.query(`UPDATE ventas SET saldo_pendiente = saldo_pendiente - $2 WHERE id = $1`, [
                    factura.id,
                    aplicado,
                ]);
                await cliente.query(
                    `INSERT INTO cobro_aplicaciones (empresa_id, cobro_id, venta_id, monto_aplicado) VALUES ($1, $2, $3, $4)`,
                    [empresaId, cobroId, factura.id, aplicado]
                );
                aplicaciones.push({
                    ventaId: factura.id,
                    numeroTicket: factura.numero_ticket,
                    numeroFacturaLegal: factura.de_numero_formateado,
                    montoAplicado: aplicado,
                });
                restante -= aplicado;
            }
            // Si sobra (el cliente pago mas de lo que suman las facturas que
            // eligio, cubriendo tambien saldo no rastreado por ninguna
            // venta): el resto simplemente reduce el saldo general sin
            // quedar aplicado a una factura puntual.

            const saldoAnterior = Number(clienteFila.saldo);
            const saldoRestante = saldoAnterior - Number(monto);
            await cliente.query(`UPDATE clientes SET saldo = saldo - $2 WHERE id = $1`, [clienteId, monto]);

            const creadoEn = cobroInsertado.rows[0].creado_en;
            // Codigo de verificacion para el QR del recibo (ver
            // utils/verificacionRecibo.js) - se calcula con los mismos datos
            // ya guardados, nunca con nada que dependa de como se imprima
            // despues.
            const codigoVerificacion = calcularCodigoVerificacion({
                id: cobroId,
                empresaId,
                clienteId,
                monto,
                creadoEn,
                aplicaciones: aplicaciones.map((a) => ({ ventaId: a.ventaId, montoAplicado: a.montoAplicado })),
            });

            // Sorteo: lo cobrado a tiempo de ventas a credito de plazo corto
            // suma al acumulado del cliente y, si junta el monto, sale el
            // cupon junto con el recibo.
            const sorteoCobro = await emitirCuponesDeCobro(cliente, {
                empresaId,
                cobroId,
                clienteId,
                aplicaciones: aplicaciones.map((a) => ({ ventaId: a.ventaId, montoAplicado: a.montoAplicado })),
            });

            return {
                id: cobroId,
                empresaId,
                creadoEn,
                numeroRecibo,
                clienteId,
                clienteNombre: clienteFila.nombre,
                monto: Number(monto),
                pagos,
                aplicaciones,
                cupones: sorteoCobro?.cupones ?? [],
                cuponPendiente: sorteoCobro ? sorteoCobro.pendiente : null,
                sorteo: sorteoCobro?.sorteo ?? null,
                saldoAnterior,
                saldoRestante,
                clienteSaldoQuedaEnCero: saldoRestante <= 0.01,
                codigoVerificacion,
            };
        });

        res.status(201).json(cobro);
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// Verificacion publica de un recibo (sin login) - a esto apunta el QR
// impreso. Sin empresaId no hay forma de setear el contexto de RLS antes
// de saber a que empresa pertenece el cobro (mismo problema que resuelve
// login buscando por email en una tabla sin RLS) - por eso el propio QR
// incluye el empresaId como parte de la URL. No es un dato secreto (nadie
// gana nada solo con saber que empresa es), y el codigo de verificacion
// keyed sigue siendo lo unico que de verdad protege contra inventar un
// recibo: sin el codigo correcto para ese (id, empresaId) puntual, esta
// funcion siempre responde "no coincide", sin importar que empresaId se
// pruebe.
export async function verificarRecibo(req, res) {
    const { empresaId, id, h } = req.query;
    if (!empresaId || !id || !h) {
        return res.status(400).json({ valido: false, motivo: 'faltan_datos' });
    }

    const cobroResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT c.id, c.cliente_id, c.numero_recibo, c.monto, c.creado_en, cl.nombre AS cliente_nombre
         FROM cobros c
         JOIN clientes cl ON cl.id = c.cliente_id
         WHERE c.id = $1`,
        [id]
    );
    const cobro = cobroResultado.rows[0];
    if (!cobro) {
        return res.json({ valido: false, motivo: 'no_encontrado' });
    }

    const aplicacionesResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT venta_id, monto_aplicado FROM cobro_aplicaciones WHERE cobro_id = $1`,
        [id]
    );

    const codigoEsperado = calcularCodigoVerificacion({
        id: cobro.id,
        empresaId,
        clienteId: cobro.cliente_id,
        monto: cobro.monto,
        creadoEn: cobro.creado_en,
        aplicaciones: aplicacionesResultado.rows.map((a) => ({ ventaId: a.venta_id, montoAplicado: a.monto_aplicado })),
    });

    if (codigoEsperado !== h) {
        return res.json({ valido: false, motivo: 'no_coincide' });
    }

    res.json({
        valido: true,
        numeroRecibo: cobro.numero_recibo,
        clienteNombre: cobro.cliente_nombre,
        monto: Number(cobro.monto),
        fecha: cobro.creado_en,
    });
}

// Todos los cobros a crédito del día, de todos los clientes - mismo
// espíritu que resumenDia (ventasController.js) pero para cobros en vez de
// ventas nuevas: el dueño/encargado ve todo (con filtro opcional de
// sucursal, resuelta vía el turno en el que se registró cada cobro - un
// cobro no tiene sucursal propia, hereda la del turno abierto de quien lo
// hizo), un cajero solo ve los suyos.
export async function cobrosDelDia(req, res) {
    const { empresaId, usuarioId, rol } = req.usuario;
    const fecha = req.query.fecha || new Date().toISOString().slice(0, 10);
    const sucursalIdPedido = req.query.sucursalId || null;

    const puedeVerTodo = rol === 'dueno' || rol === 'encargado' || (await tienePermiso(empresaId, usuarioId, 'ver_reportes'));

    const condiciones = [`c.creado_en >= $1::date`, `c.creado_en < ($1::date + INTERVAL '1 day')`];
    const valores = [fecha];

    if (!puedeVerTodo) {
        valores.push(usuarioId);
        condiciones.push(`c.usuario_id = $${valores.length}`);
    } else if (sucursalIdPedido) {
        valores.push(sucursalIdPedido);
        condiciones.push(`t.sucursal_id = $${valores.length}`);
    }

    const cobros = await consultaDeEmpresa(
        empresaId,
        `SELECT c.id, c.numero_recibo, c.monto, c.creado_en, t.sucursal_id,
                cl.nombre AS cliente_nombre, u.nombre AS usuario_nombre
         FROM cobros c
         JOIN clientes cl ON cl.id = c.cliente_id
         JOIN usuarios u ON u.id = c.usuario_id
         LEFT JOIN turnos t ON t.id = c.turno_id
         WHERE ${condiciones.join(' AND ')}
         ORDER BY c.creado_en ASC`,
        valores
    );

    const cobroIds = cobros.rows.map((c) => c.id);
    let pagos = { rows: [] };
    if (cobroIds.length > 0) {
        pagos = await consultaDeEmpresa(
            empresaId,
            `SELECT cobro_id, forma_pago, monto FROM cobro_pagos WHERE cobro_id = ANY($1::uuid[])`,
            [cobroIds]
        );
    }
    const pagosPorCobro = new Map();
    for (const p of pagos.rows) {
        if (!pagosPorCobro.has(p.cobro_id)) pagosPorCobro.set(p.cobro_id, []);
        pagosPorCobro.get(p.cobro_id).push(p);
    }

    const detalle = cobros.rows.map((c) => ({ ...c, pagos: pagosPorCobro.get(c.id) || [] }));
    const totalCobrado = cobros.rows.reduce((acumulado, c) => acumulado + Number(c.monto), 0);

    res.json({ fecha, cobros: detalle, totalCobrado, cantidadCobros: cobros.rows.length });
}

export async function listarCobros(req, res) {
    const { empresaId } = req.usuario;
    const { id: clienteId } = req.params;

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT id, numero_recibo, monto, creado_en FROM cobros WHERE cliente_id = $1 ORDER BY creado_en DESC LIMIT 100`,
        [clienteId]
    );

    res.json(resultado.rows);
}

// Reconstruye un cobro ya emitido, con la misma forma que devuelve
// crearCobro, para poder reimprimir el Recibo de Cobro (ReciboCobro.js)
// sin volver a cobrar nada. codigoVerificacion se recalcula igual que en
// verificarRecibo - nunca se guardo en la base, asi que siempre sale del
// mismo calculo sobre lo que ya esta persistido, nunca desactualizado.
//
// A proposito NO trae saldoAnterior/saldoRestante/clienteSaldoQuedaEnCero
// (por eso el Comprobante interno de cuenta, que si los necesita, no se
// puede reimprimir con fidelidad - esos valores solo eran ciertos en el
// instante del cobro, y el saldo del cliente ya pudo moverse despues).
export async function obtenerCobro(req, res) {
    const { empresaId } = req.usuario;
    const { id: clienteId, cobroId } = req.params;

    const cobroResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT c.id, c.cliente_id, c.numero_recibo, c.monto, c.creado_en, u.nombre AS emisor_nombre
         FROM cobros c
         JOIN usuarios u ON u.id = c.usuario_id
         WHERE c.id = $1 AND c.cliente_id = $2`,
        [cobroId, clienteId]
    );
    const cobro = cobroResultado.rows[0];
    if (!cobro) {
        return res.status(404).json({ error: 'Cobro no encontrado' });
    }

    const pagosResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT forma_pago, monto FROM cobro_pagos WHERE cobro_id = $1`,
        [cobroId]
    );

    const aplicacionesResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT ca.venta_id, ca.monto_aplicado, v.numero_ticket, de.numero_formateado AS de_numero_formateado
         FROM cobro_aplicaciones ca
         JOIN ventas v ON v.id = ca.venta_id
         LEFT JOIN documentos_electronicos de ON de.venta_id = v.id AND de.estado = 'aprobado'
         WHERE ca.cobro_id = $1`,
        [cobroId]
    );

    const aplicaciones = aplicacionesResultado.rows.map((a) => ({
        ventaId: a.venta_id,
        numeroTicket: a.numero_ticket,
        numeroFacturaLegal: a.de_numero_formateado,
        montoAplicado: Number(a.monto_aplicado),
    }));

    const codigoVerificacion = calcularCodigoVerificacion({
        id: cobro.id,
        empresaId,
        clienteId: cobro.cliente_id,
        monto: cobro.monto,
        creadoEn: cobro.creado_en,
        aplicaciones: aplicaciones.map((a) => ({ ventaId: a.ventaId, montoAplicado: a.montoAplicado })),
    });

    // Cupones del sorteo que salieron con este recibo (para reimprimirlos).
    const cuponesResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT c.numero, c.cliente_nombre, c.cliente_celular, c.anulado, s.nombre AS sorteo_nombre,
                to_char(s.fecha_sorteo, 'YYYY-MM-DD') AS fecha_sorteo, s.premios
           FROM sorteo_cupones c JOIN sorteos s ON s.id = c.sorteo_id
          WHERE c.cobro_id = $1 ORDER BY c.numero`,
        [cobroId]
    );

    res.json({
        cupones: cuponesResultado.rows,
        id: cobro.id,
        empresaId,
        creadoEn: cobro.creado_en,
        numeroRecibo: cobro.numero_recibo,
        clienteId: cobro.cliente_id,
        monto: Number(cobro.monto),
        pagos: pagosResultado.rows.map((p) => ({ formaPago: p.forma_pago, monto: Number(p.monto) })),
        aplicaciones,
        codigoVerificacion,
        emisorNombre: cobro.emisor_nombre,
    });
}
