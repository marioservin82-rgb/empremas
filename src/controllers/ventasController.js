import bcrypt from 'bcrypt';
import { transaccionDeEmpresa, consultaDeEmpresa } from '../config/db.js';
import { ErrorNegocio } from '../utils/errorNegocio.js';
import { turnoAbiertoDe } from './turnosController.js';
import { tienePermiso } from '../utils/permisos.js';
import { redondearGs } from '../utils/redondeo.js';
import { emitirFacturaElectronica, descargarKude, ErrorSifen } from '../services/sifenService.js';
import {
    emitirFactura as emitirFacturaConector,
    descargarKude as descargarKudeConector,
    consultarDocumento as consultarDocumentoConector,
    consultarQr as consultarQrConector,
    cancelarDocumento as cancelarDocumentoConector,
    mapearVentaAConector,
    resolverReceptor as resolverReceptorConector,
    ErrorConector,
} from '../services/conectorSifen.js';
import { categoriaYVolumenDeCliente } from './clientesController.js';
import { contextoCuentas, cuentaDePago } from '../utils/cuentasPago.js';
import { SQL_HOY_PY, estadoDeMembresia } from '../utils/membresias.js';
import {
    sorteoVigente,
    clienteParaSorteo,
    calcularCupones,
    pendienteDeCliente,
    emitirCuponesDeVenta,
    anularCuponesDeVenta,
} from '../utils/cuponesSorteo.js';

// Deriva "EST-PUN-NNNNNNN" del CDC de SIFEN
// (44 díg.: iTiDE[2] RUC[8] DV[1] est[3] pun[3] num[7] ...).
function numeroDesdeCdc(cdc) {
    if (!cdc || cdc.length < 24) return null;
    return `${cdc.slice(11, 14)}-${cdc.slice(14, 17)}-${cdc.slice(17, 24)}`;
}

const COLUMNA_PRECIO = {
    contado: 'precio_contado',
    credito: 'precio_credito',
    mayorista: 'precio_mayorista',
};

// El plazo real usado por una venta a credito puntual puede terminar siendo
// distinto al de la empresa (override manual en la venta, o ciclo_facturacion
// semanal del cliente - ver crearVenta). En vez de guardar ese numero aparte,
// se lo vuelve a derivar de vencimiento-creado_en cuando haga falta reportarlo
// (SIFEN, reintentos, conversion a Factura Legal) - asi nunca puede quedar
// desincronizado de la fecha real que ya quedo grabada.
function diasCreditoDesde(vencimiento, creadoEn, plazoPorDefecto) {
    if (!vencimiento || !creadoEn) return plazoPorDefecto;
    const dias = Math.round((new Date(vencimiento) - new Date(creadoEn)) / 86400000);
    return dias > 0 ? dias : plazoPorDefecto;
}

const FORMAS_PAGO = ['efectivo', 'transferencia', 'tarjeta_credito', 'tarjeta_debito'];

// 'factura_legal' solo se puede elegir si la empresa tiene SIFEN
// configurado (empresas.sifen_api_key) - se valida aparte en crearVenta,
// no en esta lista fija, porque depende de cada empresa.
const TIPOS_COMPROBANTE_DISPONIBLES = ['ticket_comun', 'a4', 'sin_comprobante'];

// Deriva el número de 7 díg. para el conector desde el número formateado
// ("001-001-0000322" -> "0000322") o el CDC.
function numeroReintentoDe(numeroFormateado, cdc) {
    if (numeroFormateado && numeroFormateado.includes('-')) return numeroFormateado.split('-')[2];
    if (cdc && cdc.length >= 24) return cdc.slice(17, 24);
    return null;
}

// Registra (o actualiza) un intento de emisión en el log. `codigo` se saca del
// mensaje si viene con el formato "2377 - ...".
async function registrarIntento(empresaId, deId, intento, estado, cdc, mensaje) {
    const codigo = mensaje ? (mensaje.match(/^(\d{3,4})\s*-\s*/) || [])[1] || null : null;
    await consultaDeEmpresa(
        empresaId,
        `INSERT INTO documento_electronico_intentos (empresa_id, documento_id, intento, estado, cdc, codigo, mensaje)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (documento_id, intento)
           DO UPDATE SET estado = EXCLUDED.estado, cdc = EXCLUDED.cdc, codigo = EXCLUDED.codigo,
                         mensaje = EXCLUDED.mensaje, actualizado_en = now()`,
        [empresaId, deId, intento, estado, cdc, codigo, mensaje]
    );
}

// Actualiza el documento electronico de una venta con el resultado de la
// emision - se llama FUERA de la transaccion de la venta a proposito: un
// problema de SIFEN no debe hacer perder la venta ya registrada, solo deja
// el DE en 'error' para reintentar.
//
// `via`: 'conector' (EMPREMAS-SIFEN propio, empresas en produccion) o
// 'sifende' (proveedor tercero, camino legacy).
// `numeroReintento`: si viene, el conector reemite con ESE número (factura
// rechazada que se reprocesa manteniendo su número original).
async function emitirYActualizarDe({
    empresaId, deId, via, conectorTenantId, apiKey, establecimiento, puntoExpedicion, venta, items, cliente,
    numeroReintento = null,
}) {
    // Número del intento actual (para el log). El DE ya existe siempre acá.
    const intentoRes = await consultaDeEmpresa(
        empresaId,
        `SELECT intento FROM documentos_electronicos WHERE id = $1`,
        [deId]
    );
    const intento = intentoRes.rows[0]?.intento || 1;

    try {
        let estado;
        let cdc;
        let numeroFormateado;
        let totales = null;

        if (via === 'conector') {
            // Se clasifica al receptor contra el padrón de SIFEN: sin esto una
            // cédula escrita con verificador ("4659459-0") se manda como RUC y
            // SIFEN rechaza el DE.
            const receptor = await resolverReceptorConector({ cliente, tenantId: conectorTenantId });
            const payload = mapearVentaAConector({ venta, items, cliente, receptor });
            const r = await emitirFacturaConector(conectorTenantId, payload, numeroReintento);
            estado = (r.estado || 'enviado').toLowerCase();
            cdc = r.cdc;
            numeroFormateado = numeroDesdeCdc(r.cdc);
            totales = r.totales || null;
            if (Array.isArray(r.errores) && r.errores.length && estado !== 'aprobado') {
                const motivo = r.errores.join('; ');
                await consultaDeEmpresa(
                    empresaId,
                    `UPDATE documentos_electronicos SET estado = $2, cdc = $3, numero_formateado = $4, mensaje_error = $5,
                        gravado_5 = $6, gravado_10 = $7, exentas = $8, iva_5 = $9, iva_10 = $10, total_iva = $11,
                        actualizado_en = now() WHERE id = $1`,
                    [deId, estado || 'rechazado', cdc, numeroFormateado, motivo,
                     totales?.gravado5 ?? null, totales?.gravado10 ?? null, totales?.exentas ?? null,
                     totales?.iva5 ?? null, totales?.iva10 ?? null, totales?.totalIva ?? null]
                );
                await registrarIntento(empresaId, deId, intento, estado || 'rechazado', cdc, motivo);
                return;
            }
        } else {
            const r = await emitirFacturaElectronica({ apiKey, establecimiento, puntoExpedicion, venta, items, cliente });
            estado = r.estado?.toLowerCase() || 'enviado';
            cdc = r.cdc;
            numeroFormateado = r.numeroFormateado;
        }

        await consultaDeEmpresa(
            empresaId,
            `UPDATE documentos_electronicos SET estado = $2, cdc = $3, numero_formateado = $4, mensaje_error = NULL,
                gravado_5 = COALESCE($5, gravado_5), gravado_10 = COALESCE($6, gravado_10), exentas = COALESCE($7, exentas),
                iva_5 = COALESCE($8, iva_5), iva_10 = COALESCE($9, iva_10), total_iva = COALESCE($10, total_iva),
                actualizado_en = now() WHERE id = $1`,
            [deId, estado, cdc, numeroFormateado,
             totales?.gravado5 ?? null, totales?.gravado10 ?? null, totales?.exentas ?? null,
             totales?.iva5 ?? null, totales?.iva10 ?? null, totales?.totalIva ?? null]
        );
        await registrarIntento(empresaId, deId, intento, estado, cdc, null);
    } catch (error) {
        const mensaje =
            error instanceof ErrorSifen || error instanceof ErrorConector
                ? error.message
                : 'No se pudo conectar con SIFEN';
        await consultaDeEmpresa(
            empresaId,
            `UPDATE documentos_electronicos SET estado = 'error', mensaje_error = $2, actualizado_en = now() WHERE id = $1`,
            [deId, mensaje]
        );
        await registrarIntento(empresaId, deId, intento, 'error', null, mensaje);
    }
}

// Valida los pagos de una venta que no es fiado y calcula el vuelto.
// Permite pagos hibridos (ej. mitad efectivo, mitad tarjeta): solo el
// efectivo puede generar vuelto, porque no tiene sentido "dar vuelto" en
// tarjeta o transferencia.
export function calcularVuelto(pagos, total) {
    // Venta totalmente descontada (ej. regalo de cumpleaños en un salón de
    // belleza): no hay nada que cobrar, no hace falta elegir forma de pago.
    if (total === 0 && (!Array.isArray(pagos) || pagos.length === 0)) {
        return 0;
    }
    if (!Array.isArray(pagos) || pagos.length === 0) {
        throw new ErrorNegocio('Elegí la forma de cobro: efectivo, transferencia, tarjeta de crédito o débito');
    }
    for (const p of pagos) {
        if (!FORMAS_PAGO.includes(p.formaPago) || !(Number(p.monto) > 0)) {
            throw new ErrorNegocio('Cada pago necesita una forma de cobro válida y un monto mayor a cero');
        }
    }

    const totalNoEfectivo = pagos
        .filter((p) => p.formaPago !== 'efectivo')
        .reduce((acumulado, p) => acumulado + Number(p.monto), 0);
    const totalEfectivo = pagos
        .filter((p) => p.formaPago === 'efectivo')
        .reduce((acumulado, p) => acumulado + Number(p.monto), 0);

    if (totalNoEfectivo > total) {
        throw new ErrorNegocio(
            `Lo cobrado por tarjeta/transferencia (Gs ${totalNoEfectivo.toLocaleString('es-PY')}) no puede superar el total (Gs ${total.toLocaleString('es-PY')})`
        );
    }

    const faltaCubrirConEfectivo = total - totalNoEfectivo;
    if (totalEfectivo < faltaCubrirConEfectivo) {
        const falta = faltaCubrirConEfectivo - totalEfectivo;
        throw new ErrorNegocio(`Faltan Gs ${falta.toLocaleString('es-PY')} para cubrir el total`);
    }

    return totalEfectivo - faltaCubrirConEfectivo;
}

// Para la entrega inicial (opcional) de una venta a credito: a diferencia
// de calcularVuelto, un array vacio es valido (nada pagado ahora, todo
// fiado) - no exige cubrir ningun monto en particular.
function validarYSumarPagos(pagos) {
    if (!Array.isArray(pagos) || pagos.length === 0) {
        return 0;
    }
    for (const p of pagos) {
        if (!FORMAS_PAGO.includes(p.formaPago) || !(Number(p.monto) > 0)) {
            throw new ErrorNegocio('Cada pago necesita una forma de cobro válida y un monto mayor a cero');
        }
    }
    return pagos.reduce((acumulado, p) => acumulado + Number(p.monto), 0);
}

export async function crearVenta(req, res) {
    const { empresaId, usuarioId, sucursalId, rol } = req.usuario;
    const {
        clienteId, tipoPago, pagos, items, tipoComprobante, presupuestoId, vendedorId, remisionId, citaId,
        reparacionId, internacionId, pin, diasCredito, clienteSorteo, sinCupones, ventaOrigenId, membresiaId,
        precioContadoEnCredito,
    } = req.body;
    const comprobante = tipoComprobante || 'ticket_comun';

    if (!COLUMNA_PRECIO[tipoPago]) {
        return res.status(400).json({ error: 'tipoPago debe ser contado, credito o mayorista' });
    }
    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'La venta necesita al menos un producto' });
    }
    if (tipoPago === 'credito' && !clienteId) {
        return res.status(400).json({ error: 'Un fiado necesita un cliente' });
    }
    if (diasCredito !== undefined && diasCredito !== null && diasCredito !== '' && !(Number(diasCredito) > 0)) {
        return res.status(400).json({ error: 'El plazo de crédito debe ser mayor a 0 días' });
    }
    if (!TIPOS_COMPROBANTE_DISPONIBLES.includes(comprobante) && comprobante !== 'factura_legal') {
        return res.status(400).json({ error: 'tipoComprobante debe ser ticket_comun, a4, sin_comprobante o factura_legal' });
    }
    for (const it of items || []) {
        if (Number(it.descuentoMonto) > 0 && !String(it.descuentoMotivo || '').trim()) {
            return res.status(400).json({ error: 'Un descuento necesita un motivo' });
        }
    }

    let deParaEmitir = null;

    try {
        const venta = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const empresaResultado = await cliente.query(
                `SELECT permitir_venta_sin_stock, plazo_credito_dias, sifen_api_key, sifen_establecimiento,
                        sifen_estado, sifen_conector_tenant_id, comisiones_habilitadas
                 FROM empresas WHERE id = $1`,
                [empresaId]
            );
            const permitirVentaSinStock = empresaResultado.rows[0]?.permitir_venta_sin_stock ?? false;
            const plazoCreditoDias = empresaResultado.rows[0]?.plazo_credito_dias ?? 30;
            const sifenApiKey = empresaResultado.rows[0]?.sifen_api_key;
            const sifenEstablecimiento = empresaResultado.rows[0]?.sifen_establecimiento;
            const sifenEstado = empresaResultado.rows[0]?.sifen_estado;
            const conectorTenantId = empresaResultado.rows[0]?.sifen_conector_tenant_id;
            const comisionesHabilitadas = empresaResultado.rows[0]?.comisiones_habilitadas ?? false;

            // Empresa en producción con el conector propio -> emite por ahí.
            // Si no, cae al camino legacy de Sifende (api key).
            const facturaPorConector = sifenEstado === 'produccion' && !!conectorTenantId;

            if (comprobante === 'factura_legal' && !facturaPorConector && !sifenApiKey) {
                throw new ErrorNegocio(
                    'Factura Legal todavía no está disponible: falta habilitar la facturación electrónica de esta empresa'
                );
            }

            // Si esta venta factura una Nota de Remisión ya emitida: la
            // mercadería ya salió del depósito (la remisión descontó el stock),
            // así que acá NO se vuelve a descontar, y la factura se asocia a la
            // remisión por su CDC.
            let remision = null;
            if (remisionId) {
                const rr = await cliente.query(
                    `SELECT id, cdc, estado, facturada, descuenta_stock FROM remisiones WHERE id = $1`,
                    [remisionId]
                );
                remision = rr.rows[0];
                if (!remision) throw new ErrorNegocio('La remisión no existe');
                if (remision.facturada) throw new ErrorNegocio('Esta remisión ya fue facturada');
            }
            const saltarStock = !!(remision && remision.descuenta_stock);

            // Cobro de una cita reservada (Agenda de citas, modulo opcional):
            // se valida que exista y no este ya cobrada/cancelada/marcada
            // como no-asistio - a diferencia de presupuestoId (reutilizable
            // a proposito), una cita cobrada una vez no se puede volver a
            // cobrar. FOR UPDATE evita que dos cobros simultaneos de la
            // misma cita pasen los dos la validacion.
            let cita = null;
            if (citaId) {
                const cr = await cliente.query(
                    `SELECT id, precio_unitario, producto_id, estado FROM citas WHERE id = $1 FOR UPDATE`,
                    [citaId]
                );
                cita = cr.rows[0];
                if (!cita) throw new ErrorNegocio('La cita no existe');
                if (cita.estado !== 'pendiente') {
                    throw new ErrorNegocio('Esta cita ya fue cobrada, cancelada o marcada como no asistió');
                }
            }

            // Venta a credito con el precio de contado (opcional, ej. instituciones
            // publicas): solo aplica a credito; el resto de las reglas no cambian.
            const columnaPrecio =
                tipoPago === 'credito' && precioContadoEnCredito === true ? COLUMNA_PRECIO.contado : COLUMNA_PRECIO[tipoPago];
            let total = 0;
            const itemsCalculados = [];

            // Toda venta necesita un comprador. Si no se eligio uno puntual,
            // se usa el "Consumidor Final" generico de la empresa. Se
            // resuelve ANTES del loop de items (se movio desde mas abajo)
            // porque los beneficios de categoria de fidelizacion, calculados
            // acá mismo, tienen que estar listos antes de calcular el precio
            // de cada item.
            // Cobro de la cuota de una membresia: solo al contado/transferencia, al
            // cliente de la membresia y como unico item (la cuota del plan). El
            // periodo se registra mas abajo, en esta misma transaccion.
            let membresiaCuota = null;
            if (membresiaId) {
                if (tipoPago !== 'contado') {
                    throw new ErrorNegocio('La cuota de la membresía se cobra al contado o por transferencia');
                }
                const m = await cliente.query(
                    `SELECT m.id, m.cliente_id, m.cancelada, mp.producto_id, mp.precio_mensual
                       FROM membresias m JOIN membresia_planes mp ON mp.id = m.plan_id
                      WHERE m.id = $1 FOR UPDATE OF m`,
                    [membresiaId]
                );
                const f = m.rows[0];
                if (!f) throw new ErrorNegocio('La membresía no existe');
                if (f.cancelada) throw new ErrorNegocio('Esa membresía está cancelada');
                if (clienteId !== f.cliente_id) throw new ErrorNegocio('La cuota tiene que cobrarse al cliente de la membresía');
                if (items.length !== 1 || items[0].productoId !== f.producto_id || Number(items[0].cantidad) !== 1) {
                    throw new ErrorNegocio('La cuota de la membresía se cobra sola: un único ítem, la cuota del plan');
                }
                membresiaCuota = f;
            }

            // Sorteo con cupones (modulo por empresa): solo compras al contado.
            // El participante se resuelve antes (puede crear/completar un
            // cliente) para que la venta quede a su nombre.
            let sorteoActivo = null;
            let participante = null;
            if (tipoPago === 'contado' && !sinCupones && !membresiaId) {
                sorteoActivo = await sorteoVigente(cliente, empresaId);
                if (sorteoActivo) {
                    if (clienteSorteo && (clienteSorteo.nombre || clienteSorteo.celular)) {
                        participante = await clienteParaSorteo(cliente, empresaId, clienteId, clienteSorteo);
                    } else if (clienteId) {
                        const fila = await cliente.query(
                            `SELECT id, nombre, celular, telefono, es_generico FROM clientes WHERE id = $1`,
                            [clienteId]
                        );
                        if (fila.rows[0] && !fila.rows[0].es_generico) {
                            participante = fila.rows[0];
                            // Con celular o teléfono ya registrado no se pide de nuevo.
                            participante.celular = participante.celular || participante.telefono || null;
                        }
                    }
                }
            }

            let clienteIdFinal = clienteId || participante?.id;
            if (!clienteIdFinal) {
                const generico = await cliente.query(
                    `SELECT id FROM clientes WHERE empresa_id = $1 AND es_generico = true LIMIT 1`,
                    [empresaId]
                );
                clienteIdFinal = generico.rows[0]?.id;
                if (!clienteIdFinal) {
                    throw new ErrorNegocio('No se encontró el cliente "Consumidor Final" de la empresa');
                }
            }

            // Beneficios de la categoria de fidelizacion del cliente (ver
            // clientesController.categoriaYVolumenDeCliente) - solo se
            // calculan si se eligio un cliente puntual, nunca para el
            // "Consumidor Final" generico (agrupa compradores anonimos, no
            // una persona identificable cuyo historial tenga sentido
            // premiar).
            let beneficios = { mayoristaAutomatico: false, descuentoPct: 0, lineaCreditoExtra: 0 };
            if (clienteId) {
                const { categoria } = await categoriaYVolumenDeCliente(cliente.query.bind(cliente), empresaId, clienteIdFinal);
                if (categoria) {
                    beneficios = {
                        mayoristaAutomatico: categoria.beneficio_mayorista_automatico,
                        descuentoPct: Number(categoria.beneficio_descuento_adicional_pct || 0),
                        lineaCreditoExtra: Number(categoria.beneficio_linea_credito_extra || 0),
                    };
                }
            }

            // Membresia vigente del cliente (modulo Membresias): mientras este activa
            // o en gracia, sus servicios llevan el descuento del plan. No aplica a la
            // venta de la propia cuota. Lo calcula el servidor, nunca lo manda el
            // cliente HTTP, y no pide PIN.
            let membresiaDescuento = null;
            if (!membresiaId) {
                const mq = await cliente.query(
                    `SELECT mp.nombre, mp.descuento_servicios_pct, mp.dias_gracia, (v.vence - ${SQL_HOY_PY}) AS dias
                       FROM membresias m
                       JOIN membresia_planes mp ON mp.id = m.plan_id
                       JOIN empresas e ON e.id = m.empresa_id AND e.membresias_habilitadas = true
                       LEFT JOIN LATERAL (
                           SELECT max(x.periodo_hasta) AS vence FROM membresia_pagos x
                            WHERE x.membresia_id = m.id AND x.anulado = false
                       ) v ON true
                      WHERE m.cliente_id = $1 AND m.cancelada = false`,
                    [clienteIdFinal]
                );
                const f = mq.rows[0];
                if (f) {
                    const estado = estadoDeMembresia({ cancelada: false, dias: f.dias, diasGracia: f.dias_gracia });
                    const pct = Number(f.descuento_servicios_pct);
                    if ((estado === 'activa' || estado === 'gracia') && pct > 0) {
                        membresiaDescuento = { nombre: f.nombre, pct };
                    }
                }
            }

            // Vendedor por comision (modulo opcional): prioridad al vendedor
            // asignado al cliente (protege su comision aunque el cliente
            // compre sin pasar por el) - un vendedorId mandado por el cajero
            // nunca lo pisa. Si el cliente no tiene uno asignado, se usa el
            // que eligio el cajero (opcional). Resuelto ANTES del loop de
            // items, mismo motivo que beneficios: la comision de cada linea
            // depende de esto.
            let vendedorIdFinal = null;
            let datosVendedor = null;
            let mapaComisionFija = new Map();
            if (comisionesHabilitadas) {
                const clienteFila = await cliente.query(`SELECT vendedor_id FROM clientes WHERE id = $1`, [clienteIdFinal]);
                vendedorIdFinal = clienteFila.rows[0]?.vendedor_id || vendedorId || null;
                if (vendedorIdFinal) {
                    const vendedorFila = await cliente.query(
                        `SELECT tipo_comision, valor_comision FROM vendedores WHERE id = $1 AND activo = true`,
                        [vendedorIdFinal]
                    );
                    datosVendedor = vendedorFila.rows[0] || null;
                    if (!datosVendedor) vendedorIdFinal = null; // vendedor invalido/inactivo, sin comision
                }
                if (vendedorIdFinal) {
                    const fijos = await cliente.query(
                        `SELECT producto_id, monto FROM productos_comision_fija WHERE empresa_id = $1`,
                        [empresaId]
                    );
                    mapaComisionFija = new Map(fijos.rows.map((f) => [f.producto_id, Number(f.monto)]));
                }
            }

            // Descuento manual por linea (ej. "regalo" de cumpleanos en un
            // salon de belleza: la cita ocupa el horario pero no entra
            // efectivo en caja - ver venta_items.descuento_monto). Si algun
            // item trae descuentoMonto > 0, se autoriza UNA sola vez para
            // toda la venta, mismo criterio que anularVenta: dueno/encargado
            // o cajero con el permiso 'aplicar_descuentos' lo hacen directo,
            // el resto necesita el PIN de un dueno/encargado activo.
            const tieneDescuento = items.some((it) => Number(it.descuentoMonto) > 0);
            // Servicio con precio y costo libres (ej. flete): el cajero escribe el
            // precio y el costo en cada venta, asi que pide la misma autorizacion
            // que un descuento (dueno/encargado, cajero con permiso, o PIN).
            const idsProductos = items.map((it) => it.productoId).filter((x) => typeof x === 'string');
            const libresResultado = idsProductos.length
                ? await cliente.query(`SELECT id FROM productos WHERE id = ANY($1::uuid[]) AND precio_libre = true`, [idsProductos])
                : { rows: [] };
            const idsPrecioLibre = new Set(libresResultado.rows.map((r) => r.id));
            let descuentoAutorizadoPor = null;
            if (tieneDescuento || idsPrecioLibre.size > 0) {
                descuentoAutorizadoPor = usuarioId;
                if (rol === 'cajero' && !(await tienePermiso(empresaId, usuarioId, 'aplicar_descuentos'))) {
                    if (!pin) {
                        throw new ErrorNegocio(
                            tieneDescuento
                                ? 'Necesitás el PIN de un dueño o encargado para aplicar un descuento'
                                : 'Necesitás el PIN de un dueño o encargado para cargar un precio libre'
                        );
                    }
                    const supervisores = await cliente.query(
                        `SELECT id, pin_hash FROM usuarios
                         WHERE empresa_id = $1 AND rol IN ('dueno', 'encargado') AND activo = true AND pin_hash IS NOT NULL`,
                        [empresaId]
                    );
                    let coincidencia = null;
                    for (const s of supervisores.rows) {
                        if (await bcrypt.compare(pin, s.pin_hash)) {
                            coincidencia = s.id;
                            break;
                        }
                    }
                    if (!coincidencia) {
                        throw new ErrorNegocio('PIN de autorización incorrecto');
                    }
                    descuentoAutorizadoPor = coincidencia;
                }
            }
            // ventas.descuento_autorizado_por es solo de descuentos: un precio libre
            // sin descuento no lo completa.
            if (!tieneDescuento) descuentoAutorizadoPor = null;

            // Reutilizar una venta anulada: los precios de sus items se pueden
            // mantener. Solo se acepta un precio enviado si coincide con el que
            // tenia esa venta para ese producto, y solo si la venta esta
            // anulada y es de esta empresa (RLS) - asi ventaOrigenId no sirve
            // para fijar un precio inventado.
            let preciosVentaOrigen = null;
            if (ventaOrigenId) {
                const origen = await cliente.query(`SELECT anulada FROM ventas WHERE id = $1`, [ventaOrigenId]);
                if (origen.rows[0]?.anulada) {
                    const itemsOrigen = await cliente.query(
                        `SELECT producto_id, precio_unitario FROM venta_items WHERE venta_id = $1`,
                        [ventaOrigenId]
                    );
                    preciosVentaOrigen = new Map();
                    for (const r of itemsOrigen.rows) {
                        if (!preciosVentaOrigen.has(r.producto_id)) preciosVentaOrigen.set(r.producto_id, new Set());
                        preciosVentaOrigen.get(r.producto_id).add(Number(r.precio_unitario));
                    }
                }
            }

            // FOR UPDATE: bloquea la fila de stock (de esta sucursal) hasta
            // que termine la transaccion, asi dos ventas al mismo tiempo no
            // descuentan el mismo stock dos veces sin verlo.
            for (const {
                productoId,
                cantidad: cantidadRecibida,
                precioUnitario: precioDelPresupuesto,
                esMayorista,
                descuentoMonto,
                descuentoMotivo,
                precioLibre: precioLibreRecibido,
                costoLibre: costoLibreRecibido,
            } of items) {
                // La base guarda la cantidad con 3 decimales (NUMERIC(14,3)): se
                // normaliza acá para que el subtotal, lo guardado y lo que se
                // manda a SIFEN usen exactamente la misma cantidad.
                const cantidad = Math.round(Number(cantidadRecibida) * 1000) / 1000;
                if (!(cantidad > 0)) {
                    throw new ErrorNegocio('La cantidad debe ser mayor a cero');
                }
                const productoResultado = await cliente.query(
                    `SELECT nombre, tasa_iva, precio_costo, es_compuesto, es_servicio, ${columnaPrecio} AS precio, precio_mayorista FROM productos WHERE id = $1`,
                    [productoId]
                );
                const producto = productoResultado.rows[0];
                if (!producto) {
                    throw new ErrorNegocio('Uno de los productos ya no existe');
                }

                // Servicio con precio y costo libres (ej. flete): precio y costo
                // vienen del cajero en esta venta (nunca del catalogo) y quedan
                // congelados en la linea, asi la ganancia de la venta es la real.
                // Un presupuesto que ya trae el precio cotizado lo reusa; el costo
                // siempre hay que cargarlo. Solo vale para productos marcados asi.
                const esPrecioLibre = idsPrecioLibre.has(productoId);
                let precioLibreNum = null;
                let costoLibreNum = null;
                if (esPrecioLibre) {
                    precioLibreNum = Math.round(Number(precioLibreRecibido ?? precioDelPresupuesto));
                    if (!Number.isFinite(precioLibreNum) || precioLibreNum <= 0) {
                        throw new ErrorNegocio(`Cargá el precio de "${producto.nombre}"`);
                    }
                    costoLibreNum =
                        costoLibreRecibido === undefined || costoLibreRecibido === null || costoLibreRecibido === ''
                            ? NaN
                            : Math.round(Number(costoLibreRecibido));
                    if (!Number.isFinite(costoLibreNum) || costoLibreNum < 0) {
                        throw new ErrorNegocio(`Cargá el costo de "${producto.nombre}" (puede ser 0 si no te cuesta)`);
                    }
                }

                // Producto compuesto (ej. Sandwich): nunca tiene stock
                // propio, se arma al vender - en vez de chequear/bloquear
                // su propia fila de producto_stock, se chequea cada
                // ingrediente de su receta (multiplicado por la cantidad
                // vendida) y se guarda la lista para descontarla mas abajo,
                // despues de insertar la venta (ver segundo loop).
                let consumosInsumo = null;
                if (producto.es_compuesto) {
                    const recetaResultado = await cliente.query(
                        `SELECT insumo_id, cantidad FROM producto_receta_items WHERE producto_id = $1`,
                        [productoId]
                    );
                    consumosInsumo = [];
                    for (const recetaItem of recetaResultado.rows) {
                        const cantidadNecesaria = Number(recetaItem.cantidad) * cantidad;
                        await cliente.query(
                            `INSERT INTO producto_stock (empresa_id, producto_id, sucursal_id, stock)
                             VALUES ($1, $2, $3, 0)
                             ON CONFLICT (producto_id, sucursal_id) DO NOTHING`,
                            [empresaId, recetaItem.insumo_id, sucursalId]
                        );
                        const stockInsumoResultado = await cliente.query(
                            `SELECT stock FROM producto_stock WHERE producto_id = $1 AND sucursal_id = $2 FOR UPDATE`,
                            [recetaItem.insumo_id, sucursalId]
                        );
                        const stockInsumoActual = Number(stockInsumoResultado.rows[0].stock);
                        if (!permitirVentaSinStock && stockInsumoActual < cantidadNecesaria) {
                            throw new ErrorNegocio(
                                `No hay suficiente stock de un ingrediente de "${producto.nombre}"`
                            );
                        }
                        consumosInsumo.push({ insumoId: recetaItem.insumo_id, cantidad: cantidadNecesaria });
                    }
                } else if (producto.es_servicio) {
                    // Un servicio (Agenda de citas) no tiene stock propio -
                    // ni se chequea ni se descuenta nada, igual de simple
                    // que un compuesto pero sin ingredientes que consumir.
                } else {
                    // Si esta sucursal todavia no tiene fila de stock para
                    // este producto (ej. nunca se vendio ahi), la crea en 0
                    // antes de bloquearla.
                    await cliente.query(
                        `INSERT INTO producto_stock (empresa_id, producto_id, sucursal_id, stock)
                         VALUES ($1, $2, $3, 0)
                         ON CONFLICT (producto_id, sucursal_id) DO NOTHING`,
                        [empresaId, productoId, sucursalId]
                    );
                    const stockResultado = await cliente.query(
                        `SELECT stock FROM producto_stock WHERE producto_id = $1 AND sucursal_id = $2 FOR UPDATE`,
                        [productoId, sucursalId]
                    );
                    const stockActual = Number(stockResultado.rows[0].stock);

                    if (!permitirVentaSinStock && stockActual < cantidad) {
                        throw new ErrorNegocio(`No hay suficiente stock de "${producto.nombre}"`);
                    }
                }
                // El precio cotizado en un presupuesto (posiblemente editado a
                // mano) se respeta al convertir a venta, en vez de recalcular
                // con el precio de catalogo actual. Fuera de esa conversion,
                // el precio siempre sale del catalogo — nunca de lo que mande
                // el cliente HTTP. La marca esMayorista por item (manual o por
                // el beneficio automatico de categoria) solo tiene efecto en
                // una venta al contado (no en credito) y nunca pisa el precio
                // ya congelado de un presupuesto.
                // El precio de un item de presupuesto O de una cita ya
                // reservada viene congelado de antes - nunca se recalcula
                // con el precio de catalogo actual (que puede haber
                // cambiado desde entonces).
                const precioDeVentaOrigen =
                    precioDelPresupuesto != null &&
                    !!preciosVentaOrigen?.get(productoId)?.has(Number(precioDelPresupuesto));
                // El item de la cuota de una membresia siempre va al precio del plan
                // (sin mayorista ni descuento de categoria).
                const esItemCuota = !!membresiaCuota && productoId === membresiaCuota.producto_id;
                const precioYaCongelado = ((presupuestoId || citaId) && precioDelPresupuesto != null) || precioDeVentaOrigen || esItemCuota;
                const usaMayoristaPorItem =
                    tipoPago === 'contado' && (!!esMayorista || beneficios.mayoristaAutomatico) && !precioYaCongelado && !esPrecioLibre;
                let precioUnitario = esPrecioLibre
                    ? precioLibreNum
                    : precioYaCongelado
                    ? Number(esItemCuota ? membresiaCuota.precio_mensual : precioDelPresupuesto)
                    : usaMayoristaPorItem
                    ? Number(producto.precio_mayorista)
                    : Number(producto.precio);
                // Descuento adicional de categoria: nunca pisa un precio ya
                // congelado de presupuesto, redondeado a guarani entero
                // (moneda sin decimales en la practica, igual que el resto
                // de los precios de la app).
                // Descuento de membresia: solo a servicios, y no se suma al de
                // categoria - se aplica el mayor de los dos (un precio congelado de
                // cita o presupuesto nunca recibe el de categoria, asi que ahi gana
                // la membresia). Ver lib/preciosVenta.js, el espejo del frente.
                const aplicaMembresia =
                    !!membresiaDescuento &&
                    !!producto.es_servicio &&
                    !esItemCuota &&
                    !esPrecioLibre &&
                    membresiaDescuento.pct > (!precioYaCongelado ? beneficios.descuentoPct : 0);
                if (!precioYaCongelado && !esPrecioLibre && beneficios.descuentoPct > 0 && !aplicaMembresia) {
                    precioUnitario = Math.round(precioUnitario * (1 - beneficios.descuentoPct / 100));
                }
                const subtotalBruto = precioUnitario * cantidad;
                const descuentoMembresiaMonto = aplicaMembresia ? Math.round((subtotalBruto * membresiaDescuento.pct) / 100) : 0;
                // Descuento manual (ver arriba, tieneDescuento/descuentoAutorizadoPor)
                // - a diferencia del descuento automatico de categoria, este
                // SI puede aplicarse sobre un precio ya congelado de
                // presupuesto/cita: es una decision puntual del cajero/dueno
                // en el momento, no un beneficio que corre solo. Nunca puede
                // superar el valor de la linea (evita un subtotal negativo).
                const descuentoManual = Number(descuentoMonto) || 0;
                const descuentoAplicado = Math.min(descuentoManual + descuentoMembresiaMonto, subtotalBruto);
                // Guarani sin centavos: cada linea se redondea a entero (misma
                // regla que el conector SIFEN, ver utils/redondeo.js) y el total
                // es la suma de lineas enteras.
                const subtotal = redondearGs(subtotalBruto - descuentoAplicado);
                total += subtotal;

                // Comision congelada de esta linea (ver venta_items.comision_monto):
                // producto con comision fija a nivel empresa pisa el tipo de
                // comision del vendedor, sin importar cual sea. El porcentaje
                // se calcula sobre subtotalBruto (precio de lista, ANTES del
                // descuento manual) a proposito: si el salon le regala el
                // servicio a su cliente, es una decision del negocio, no del
                // profesional - su trabajo fue el mismo, cobra su comision
                // igual. El descuento SI sigue reduciendo lo que paga el
                // cliente (subtotal/total de la venta), solo no afecta la
                // comision.
                let comisionMonto = 0;
                if (vendedorIdFinal) {
                    const fija = mapaComisionFija.get(productoId);
                    comisionMonto =
                        fija != null
                            ? fija * cantidad
                            : datosVendedor.tipo_comision === 'porcentaje'
                            ? subtotalBruto * (Number(datosVendedor.valor_comision) / 100)
                            : Number(datosVendedor.valor_comision) * cantidad;
                }

                itemsCalculados.push({
                    productoId,
                    cantidad,
                    precioUnitario,
                    // Foto del costo promedio ponderado al momento de la
                    // venta (ver venta_items.costo_unitario en el schema) -
                    // si el costo cambia despues, el margen de esta venta ya
                    // vendida no se mueve retroactivamente.
                    costoUnitario: esPrecioLibre ? costoLibreNum : Number(producto.precio_costo),
                    esMayorista: usaMayoristaPorItem,
                    comisionMonto,
                    descuentoMonto: descuentoAplicado,
                    descuentoMotivo:
                        descuentoAplicado > 0
                            ? [
                                  descuentoManual > 0 ? String(descuentoMotivo ?? '').trim() : null,
                                  descuentoMembresiaMonto > 0 ? `Membresía ${membresiaDescuento.nombre} (${membresiaDescuento.pct}%)` : null,
                              ]
                                  .filter(Boolean)
                                  .join(' + ') || null
                            : null,
                    subtotal,
                    nombre: producto.nombre,
                    tasa_iva: producto.tasa_iva,
                    consumosInsumo,
                    esServicio: producto.es_servicio,
                });
            }

            // Se manda de vuelta en la respuesta (ver mas abajo) para que el
            // ticket pueda imprimir el saldo acumulado del cliente despues de
            // esta compra - pedido explicito para despensas/almacenes que
            // fian: el cliente se va sabiendo cuanto debe en total y cuanto
            // credito le queda, no solo lo de esta venta puntual.
            let infoCredito = null;
            // Cuanto de la venta queda fiado (0 si no es credito). En
            // credito arranca en "todo el total" y baja si hay entrega
            // inicial (pago parcial al momento, ver abajo).
            let montoFiado = 0;
            // Dias de plazo con los que se calcula el vencimiento de ESTA
            // venta puntual: si el cajero lo escribio a mano (diasCredito)
            // se usa ese; si no, y el cliente tiene ciclo_facturacion
            // 'semanal', 7 dias; si no, el plazo default de la empresa.
            let diasParaVencimiento = plazoCreditoDias;
            if (tipoPago === 'credito') {
                const resultado = await cliente.query(
                    `SELECT linea_credito, saldo, ciclo_facturacion FROM clientes WHERE id = $1 FOR UPDATE`,
                    [clienteIdFinal]
                );
                const c = resultado.rows[0];
                if (!c) {
                    throw new ErrorNegocio('El cliente ya no existe');
                }
                diasParaVencimiento = Number(diasCredito) > 0
                    ? Number(diasCredito)
                    : c.ciclo_facturacion === 'semanal'
                        ? 7
                        : plazoCreditoDias;

                // Entrega inicial opcional: el cliente paga una parte ahora
                // (efectivo/transferencia/tarjeta) y el resto queda fiado -
                // solo esa parte fiada consume linea de credito.
                const entregaInicial = validarYSumarPagos(pagos);
                if (entregaInicial > total) {
                    throw new ErrorNegocio('La entrega inicial no puede ser mayor al total de la venta');
                }
                montoFiado = total - entregaInicial;

                // lineaCreditoExtra del beneficio de categoria suma acá -
                // mismo numero que ya calcula conSaldoDisponibleYCategoria
                // para lo que ve el cajero en pantalla al elegir el cliente,
                // para que nunca se rechace en el momento un crédito que la
                // ficha le mostró como disponible.
                const lineaCreditoEfectiva = Number(c.linea_credito) + beneficios.lineaCreditoExtra;
                const disponible = lineaCreditoEfectiva - Number(c.saldo);
                if (montoFiado > disponible) {
                    throw new ErrorNegocio(
                        `Crédito insuficiente: disponible Gs ${disponible.toLocaleString('es-PY')}, el saldo a fiar es de Gs ${montoFiado.toLocaleString('es-PY')}`
                    );
                }
                await cliente.query(`UPDATE clientes SET saldo = saldo + $2 WHERE id = $1`, [clienteIdFinal, montoFiado]);
                const nuevoSaldo = Number(c.saldo) + montoFiado;
                infoCredito = {
                    entregaInicial,
                    montoFiado,
                    clienteSaldo: nuevoSaldo,
                    clienteLineaCredito: lineaCreditoEfectiva,
                    clienteSaldoDisponible: lineaCreditoEfectiva - nuevoSaldo,
                };
            }

            const vuelto = tipoPago === 'credito' ? null : calcularVuelto(pagos, total);
            const turnoId = await turnoAbiertoDe(cliente, usuarioId);
            if (!turnoId) {
                throw new ErrorNegocio('Tenés que abrir la caja antes de vender.');
            }

            const vencimiento =
                tipoPago === 'credito'
                    ? new Date(Date.now() + Number(diasParaVencimiento) * 86400000).toISOString().slice(0, 10)
                    : null;

            // Numeracion correlativa del ticket (independiente del CDC de
            // SIFEN): el UPDATE bloquea la fila de la empresa, asi dos
            // ventas al mismo tiempo nunca sacan el mismo numero.
            const numeroResultado = await cliente.query(
                `UPDATE empresas SET siguiente_numero_ticket = siguiente_numero_ticket + 1
                 WHERE id = $1
                 RETURNING siguiente_numero_ticket - 1 AS numero`,
                [empresaId]
            );
            const numeroTicket = numeroResultado.rows[0].numero;

            const ventaInsertada = await cliente.query(
                `INSERT INTO ventas (empresa_id, cliente_id, usuario_id, turno_id, sucursal_id, numero_ticket, tipo_pago, vuelto, total, vencimiento, saldo_pendiente, tipo_comprobante, presupuesto_id, vendedor_id, cita_id, descuento_autorizado_por, reparacion_id, internacion_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
                 RETURNING id, creado_en`,
                [
                    empresaId,
                    clienteIdFinal,
                    usuarioId,
                    turnoId,
                    sucursalId,
                    numeroTicket,
                    tipoPago,
                    vuelto,
                    total,
                    vencimiento,
                    montoFiado,
                    comprobante,
                    presupuestoId || null,
                    vendedorIdFinal,
                    citaId || null,
                    descuentoAutorizadoPor,
                    // A diferencia de citaId, reparacionId NO se valida (sin
                    // SELECT...FOR UPDATE, sin chequeo de estado, sin marcar
                    // "ya usado") ni pisa precioYaCongelado - una reparacion
                    // nunca congela precio (recien se sabe al diagnosticar) y
                    // se puede cobrar mas de una vez (anticipo + saldo, etc.).
                    // Es solo trazabilidad: se confia el valor tal cual llega.
                    reparacionId || null,
                    // Misma logica que reparacionId: una internacion tampoco
                    // tiene precio de catalogo (depende de cuantos dias se
                    // quedo), y se puede cobrar en cualquier momento sin que
                    // eso cambie su estado.
                    internacionId || null,
                ]
            );
            const ventaId = ventaInsertada.rows[0].id;

            // Cuota de membresia: el periodo arranca cuando termina el actual (si
            // sigue vigente) o hoy (si ya vencio / primer pago) y dura 30 dias.
            if (membresiaCuota) {
                await cliente.query(
                    `INSERT INTO membresia_pagos (empresa_id, membresia_id, venta_id, periodo_desde, periodo_hasta, monto)
                     SELECT $1, $2, $3, d.desde, d.desde + 30, $4
                       FROM (
                           SELECT CASE WHEN v.vence IS NOT NULL AND v.vence >= ${SQL_HOY_PY} THEN v.vence ELSE ${SQL_HOY_PY} END AS desde
                             FROM (SELECT max(periodo_hasta) AS vence FROM membresia_pagos
                                    WHERE membresia_id = $2 AND anulado = false) v
                       ) d`,
                    [empresaId, membresiaCuota.id, ventaId, total]
                );
            }

            // Cupones del sorteo. Sin participante identificado la venta no
            // suma; si igual le tocaria algun cupon (total >= monto por cupon)
            // se frena para pedir nombre y celular en vez de perderlo.
            let cuponesEmitidos = [];
            let cuponPendiente = null;
            if (sorteoActivo) {
                if (!participante) {
                    if (calcularCupones(0, total, sorteoActivo.monto_por_cupon).cupones > 0) {
                        throw new ErrorNegocio(
                            'Esta compra suma cupones para el sorteo: cargá nombre y celular del cliente (o marcá que no participa)'
                        );
                    }
                } else {
                    const proyectado = calcularCupones(
                        await pendienteDeCliente(cliente, sorteoActivo.id, participante.id),
                        total,
                        sorteoActivo.monto_por_cupon
                    );
                    if (proyectado.cupones > 0 && !participante.celular) {
                        throw new ErrorNegocio('Para entregar cupones del sorteo cargá el celular del cliente');
                    }
                    const emision = await emitirCuponesDeVenta(cliente, {
                        empresaId,
                        sorteo: sorteoActivo,
                        ventaId,
                        cliente: participante,
                        total,
                    });
                    cuponesEmitidos = emision.cupones;
                    cuponPendiente = emision.pendiente;
                    await cliente.query(`UPDATE ventas SET sorteo_id = $2 WHERE id = $1`, [ventaId, sorteoActivo.id]);
                }
            }

            // Se guardan tambien en credito si hubo entrega inicial (ver
            // arriba) - sin esto, esa plata no aparecia en la reconciliacion
            // de caja (efectivoEsperadoDeTurno suma venta_pagos).
            const ctxCuentas = await contextoCuentas(cliente.query.bind(cliente));
            for (const p of pagos || []) {
                let origenAnticipoId = null;
                // Una linea de pago puede venir de un anticipo ya cobrado
                // antes (internacion/reparacion/presupuesto) - se valida acá
                // (nunca se confia en el estado que mande el front) y se
                // marca "aplicado" para que no se pueda usar dos veces por un
                // doble clic o dos pestañas abiertas. Esa plata NO se cuenta
                // de nuevo en caja hoy: ya se contó el día que se recibió el
                // anticipo (ver efectivoEsperadoDeTurno, filtro origen_anticipo_id).
                if (p.anticipoId) {
                    const anticipoResultado = await cliente.query(
                        `SELECT id FROM anticipos WHERE id = $1 AND cliente_id = $2 AND estado = 'disponible' FOR UPDATE`,
                        [p.anticipoId, clienteIdFinal]
                    );
                    if (!anticipoResultado.rows[0]) {
                        throw new ErrorNegocio('Ese anticipo ya no está disponible');
                    }
                    await cliente.query(`UPDATE anticipos SET estado = 'aplicado' WHERE id = $1`, [p.anticipoId]);
                    origenAnticipoId = p.anticipoId;
                }
                // La cuenta de una transferencia se pide al cobrar; un anticipo ya
                // la registro el dia que se recibio, no se vuelve a pedir.
                const { cuentaId, nroOperacion } = origenAnticipoId
                    ? { cuentaId: null, nroOperacion: null }
                    : cuentaDePago(ctxCuentas, p.formaPago, p.cuentaId, p.nroOperacion);
                await cliente.query(
                    `INSERT INTO venta_pagos (empresa_id, venta_id, forma_pago, monto, origen_anticipo_id, cuenta_id, nro_operacion)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    [empresaId, ventaId, p.formaPago, p.monto, origenAnticipoId, cuentaId, nroOperacion]
                );
            }

            for (const item of itemsCalculados) {
                await cliente.query(
                    `INSERT INTO venta_items (empresa_id, venta_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario, es_mayorista, comision_monto, descuento_monto, descuento_motivo)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                    [
                        empresaId,
                        ventaId,
                        item.productoId,
                        item.cantidad,
                        item.precioUnitario,
                        item.subtotal,
                        item.costoUnitario,
                        item.esMayorista,
                        item.comisionMonto,
                        item.descuentoMonto,
                        item.descuentoMotivo,
                    ]
                );
                // Producto compuesto: nunca se toca su propio stock (no
                // tiene) - se descuenta cada ingrediente de su receta en su
                // lugar, ya multiplicado por la cantidad vendida (ver
                // consumosInsumo, calculado en el primer loop).
                if (item.esServicio) {
                    // Un servicio no tiene stock que descontar.
                } else if (saltarStock) {
                    // La remisión ya descontó el stock al salir del depósito.
                } else if (item.consumosInsumo) {
                    for (const consumo of item.consumosInsumo) {
                        await cliente.query(
                            `UPDATE producto_stock SET stock = stock - $3 WHERE producto_id = $1 AND sucursal_id = $2`,
                            [consumo.insumoId, sucursalId, consumo.cantidad]
                        );
                    }
                } else {
                    await cliente.query(
                        `UPDATE producto_stock SET stock = stock - $3 WHERE producto_id = $1 AND sucursal_id = $2`,
                        [item.productoId, sucursalId, item.cantidad]
                    );
                }
            }

            if (remision) {
                await cliente.query(
                    `UPDATE remisiones SET venta_id = $2, facturada = true, actualizado_en = now() WHERE id = $1`,
                    [remision.id, ventaId]
                );
            }

            if (cita) {
                await cliente.query(`UPDATE citas SET estado = 'atendida' WHERE id = $1`, [cita.id]);
            }

            if (comprobante === 'factura_legal') {
                const deInsertado = await cliente.query(
                    `INSERT INTO documentos_electronicos (empresa_id, venta_id) VALUES ($1, $2) RETURNING id`,
                    [empresaId, ventaId]
                );
                const clienteResultado = await cliente.query(
                    `SELECT nombre, documento, direccion, es_generico, clasificacion_sifen FROM clientes WHERE id = $1`,
                    [clienteIdFinal]
                );
                const sucursalResultado = await cliente.query(
                    `SELECT punto_expedicion FROM sucursales WHERE id = $1`,
                    [sucursalId]
                );
                // Se guarda para emitir DESPUES de que esta transaccion
                // confirme - un problema de SIFEN no debe hacer fallar/perder
                // la venta ya registrada.
                deParaEmitir = {
                    deId: deInsertado.rows[0].id,
                    via: facturaPorConector ? 'conector' : 'sifende',
                    conectorTenantId,
                    apiKey: sifenApiKey,
                    establecimiento: sifenEstablecimiento,
                    puntoExpedicion: sucursalResultado.rows[0]?.punto_expedicion || 1,
                    venta: {
                        tipoPago,
                        pagos: pagos || [],
                        vencimiento,
                        plazoCreditoDias: diasParaVencimiento,
                        cdcRemisionAsociada: remision?.cdc || undefined,
                    },
                    items: itemsCalculados,
                    cliente: clienteResultado.rows[0],
                    remisionId: remision?.id || null,
                };
            }

            return {
                id: ventaId,
                creadoEn: ventaInsertada.rows[0].creado_en,
                numeroTicket,
                tipoPago,
                tipoComprobante: comprobante,
                pagos: pagos || [],
                clienteId: clienteIdFinal,
                // Cliente resuelto por el sorteo (para mostrarlo en el ticket).
                clienteNombre: participante?.nombre || null,
                clienteCelular: participante?.celular || null,
                vuelto,
                vencimiento,
                saldoPendiente: montoFiado,
                total,
                items: itemsCalculados,
                cupones: cuponesEmitidos,
                cuponPendiente,
                sorteo: sorteoActivo
                    ? {
                          nombre: sorteoActivo.nombre,
                          fechaSorteo: sorteoActivo.fecha_sorteo_texto,
                          premios: sorteoActivo.premios,
                          montoPorCupon: Number(sorteoActivo.monto_por_cupon),
                      }
                    : null,
                ...infoCredito,
            };
        });

        if (deParaEmitir) {
            // Se espera SÓLO hasta tener el CDC (envío aceptado por SIFEN): ~6-8s.
            // La APROBACIÓN final (asíncrona, por lote) la resuelve el barredor de
            // fondo — la caja no espera eso. Si falla, el DE queda 'error'/'enviado'
            // y el barredor lo reintenta.
            await emitirYActualizarDe({ empresaId, ...deParaEmitir }).catch((e) =>
                console.error('[SIFEN] emisión falló:', e?.message)
            );

            // Deja el CDC de la factura en la remisión (para el detalle de la remisión).
            if (deParaEmitir.remisionId) {
                await consultaDeEmpresa(
                    empresaId,
                    `UPDATE remisiones r SET factura_cdc = de.cdc, actualizado_en = now()
                       FROM documentos_electronicos de
                      WHERE de.id = $2 AND r.id = $1 AND de.cdc IS NOT NULL`,
                    [deParaEmitir.remisionId, deParaEmitir.deId]
                ).catch(() => {});
            }
        }

        res.status(201).json({ ...venta, tieneDocumentoElectronico: !!deParaEmitir });
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// Resuelve el documento electrónico de una venta según su estado actual:
//  - 'enviado' vía conector (lote en trámite) -> re-consulta por CDC.
//  - 'error' / 'pendiente' / 'rechazado'      -> re-emite (rechazado mantiene
//    su MISMO número; error/pendiente reusan el número ya asignado).
// Cada emisión queda en el log documento_electronico_intentos.
// Lo usa el botón "reintentar" y el barredor de fondo (barrerDocumentosElectronicos).
export async function resolverDocumentoDeVenta(empresaId, ventaId) {
    // --- Sección crítica: se lee y se "reclama" el DE bajo lock de fila, para
    // que dos llamadas concurrentes (doble click en "reintentar" + el barredor)
    // no lo emitan dos veces y hagan saltar el número. ---
    const plan = await transaccionDeEmpresa(empresaId, async (db) => {
        const { rows } = await db.query(
            `SELECT de.id AS de_id, de.estado AS de_estado, de.cdc AS de_cdc, de.intento AS de_intento,
                    de.numero_formateado AS de_numero_formateado, de.actualizado_en AS de_actualizado_en,
                    v.tipo_pago, v.vencimiento, v.creado_en AS venta_creado_en,
                    e.sifen_api_key, e.sifen_establecimiento, e.sifen_estado, e.sifen_conector_tenant_id,
                    e.plazo_credito_dias,
                    s.punto_expedicion,
                    c.nombre AS cliente_nombre, c.documento AS cliente_documento, c.es_generico AS cliente_es_generico,
                    c.clasificacion_sifen AS cliente_clasificacion_sifen, c.direccion AS cliente_direccion
             FROM documentos_electronicos de
             JOIN ventas v ON v.id = de.venta_id
             JOIN empresas e ON e.id = v.empresa_id
             LEFT JOIN sucursales s ON s.id = v.sucursal_id
             LEFT JOIN clientes c ON c.id = v.cliente_id
             WHERE de.venta_id = $1
             FOR UPDATE OF de`,
            [ventaId]
        );
        const fila = rows[0];
        if (!fila) throw new ErrorNegocio('Esta venta no tiene un documento electrónico asociado');
        const viaConector = fila.sifen_estado === 'produccion' && !!fila.sifen_conector_tenant_id;

        if (fila.de_estado === 'aprobado') return { accion: 'nada', estado: 'aprobado' };

        // 'pendiente' tocado hace menos de 3 min: hay una emisión en curso (otro
        // click o el barredor). No se re-emite: evita duplicar y que salte el número.
        const recienTocado = Date.now() - new Date(fila.de_actualizado_en).getTime() < 3 * 60 * 1000;
        if (fila.de_estado === 'pendiente' && recienTocado) {
            return { accion: 'nada', estado: 'pendiente' };
        }

        if (fila.de_cdc && viaConector && fila.de_estado === 'enviado') {
            return { accion: 'reconsultar', fila };
        }

        if (!['error', 'pendiente', 'enviado', 'rechazado'].includes(fila.de_estado)) {
            return { accion: 'nada', estado: fila.de_estado };
        }
        if (!viaConector && !fila.sifen_api_key) throw new ErrorNegocio('SIFEN ya no está configurado para esta empresa');

        // Reclamo: se marca 'pendiente' (con actualizado_en fresco) para que nadie
        // más lo tome. Si venía rechazado se abre un intento nuevo — el número NO
        // cambia (el conector reemite con numeroReintento).
        let numeroReintento = null;
        if (fila.de_estado === 'rechazado') {
            await db.query(
                `UPDATE documentos_electronicos
                    SET intento = intento + 1, estado = 'pendiente', mensaje_error = NULL, actualizado_en = now()
                  WHERE id = $1`,
                [fila.de_id]
            );
            numeroReintento = numeroReintentoDe(fila.de_numero_formateado, fila.de_cdc);
        } else {
            await db.query(
                `UPDATE documentos_electronicos SET estado = 'pendiente', actualizado_en = now() WHERE id = $1`,
                [fila.de_id]
            );
        }
        return { accion: 'emitir', fila, viaConector, numeroReintento };
    });

    if (plan.accion === 'nada') return plan.estado;

    if (plan.accion === 'reconsultar') {
        const { fila } = plan;
        const r = await consultarDocumentoConector(fila.de_cdc);
        const nuevoEstado = (r.estado || 'enviado').toLowerCase();
        const motivo = Array.isArray(r.errores) && r.errores.length ? r.errores.join('; ') : null;
        await consultaDeEmpresa(
            empresaId,
            `UPDATE documentos_electronicos SET estado = $2, mensaje_error = $3, actualizado_en = now() WHERE id = $1`,
            [fila.de_id, nuevoEstado, nuevoEstado === 'rechazado' ? motivo : null]
        );
        await registrarIntento(empresaId, fila.de_id, fila.de_intento || 1, nuevoEstado, fila.de_cdc, motivo);
        return nuevoEstado;
    }

    // plan.accion === 'emitir'
    const { fila, viaConector, numeroReintento } = plan;
    const deIdParaEmitir = fila.de_id;

    const items = await consultaDeEmpresa(
        empresaId,
        `SELECT vi.producto_id, vi.cantidad, vi.precio_unitario AS "precioUnitario", vi.subtotal, p.nombre, p.tasa_iva
         FROM venta_items vi JOIN productos p ON p.id = vi.producto_id WHERE vi.venta_id = $1`,
        [ventaId]
    );
    const pagos = await consultaDeEmpresa(
        empresaId,
        `SELECT forma_pago AS "formaPago", monto FROM venta_pagos WHERE venta_id = $1`,
        [ventaId]
    );

    await emitirYActualizarDe({
        via: viaConector ? 'conector' : 'sifende',
        conectorTenantId: fila.sifen_conector_tenant_id,
        empresaId,
        deId: deIdParaEmitir,
        numeroReintento,
        apiKey: fila.sifen_api_key,
        establecimiento: fila.sifen_establecimiento,
        puntoExpedicion: fila.punto_expedicion || 1,
        venta: {
            tipoPago: fila.tipo_pago,
            pagos: pagos.rows,
            vencimiento: fila.vencimiento,
            plazoCreditoDias: diasCreditoDesde(fila.vencimiento, fila.venta_creado_en, fila.plazo_credito_dias),
        },
        items: items.rows,
        cliente: {
            nombre: fila.cliente_nombre,
            documento: fila.cliente_documento,
            es_generico: fila.cliente_es_generico,
            clasificacion_sifen: fila.cliente_clasificacion_sifen,
            direccion: fila.cliente_direccion,
        },
    });

    const act = await consultaDeEmpresa(
        empresaId,
        `SELECT estado FROM documentos_electronicos WHERE id = $1`,
        [deIdParaEmitir]
    );
    return act.rows[0]?.estado;
}

// Reintenta / re-consulta el documento electrónico de una venta (botón manual).
export async function reintentarSifen(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    try {
        await resolverDocumentoDeVenta(empresaId, id);
    } catch (error) {
        if (error instanceof ErrorNegocio) return res.status(400).json({ error: error.message });
        return res.status(422).json({ error: error.message });
    }
    const actualizado = await consultaDeEmpresa(
        empresaId,
        `SELECT de.estado, de.cdc, de.numero_formateado, de.mensaje_error
         FROM documentos_electronicos de WHERE de.venta_id = $1`,
        [id]
    );
    res.json(actualizado.rows[0]);
}

// Convierte una venta ya emitida como ticket comun/A4/sin comprobante en
// Factura Legal (SIFEN) - sin tocar stock ni caja: la venta ya quedo
// registrada en su momento (venta_items, producto_stock, venta_pagos,
// clientes.saldo si era credito), esto solo le agrega el documento
// electronico que le faltaba.
//
// A proposito NO pasa por resolverDocumentoDeVenta para la emision: esa
// funcion tiene una guarda anti-doble-emision ("si el DE esta 'pendiente'
// y se toco hace menos de 3 min, asumir que YA hay una emision en curso y
// no hacer nada") pensada para el boton "Reintentar"/el barredor de fondo,
// donde 'pendiente' reciente significa "otro proceso ya lo esta
// procesando". Aca el DE recien se creo, en 'pendiente' porque todavia NO
// se intento nunca - con esa guarda, la emision real jamas se dispara y el
// documento queda pegado hasta que alguien entre a mano a /ventas/:id y
// aprete Reintentar. Se llama emitirYActualizarDe directo, mismo camino
// que ya usa crearVenta para una Factura Legal nueva.
//
// Aviso importante (no es un bug, es una limitacion real de SIFEN/del
// conector): la factura sale con fecha de EMISION de hoy, nunca la fecha
// original de la venta - mismo comportamiento que cualquier Factura Legal
// ya tiene hoy (sifenService.js/conectorSifen.js siempre mandan "ahora").
export async function convertirAFacturaLegal(req, res) {
    const { empresaId } = req.usuario;
    const { id: ventaId } = req.params;

    const empresaResultado = await consultaDeEmpresa(
        empresaId,
        `SELECT sifen_api_key, sifen_estado, sifen_conector_tenant_id, sifen_establecimiento, plazo_credito_dias
         FROM empresas WHERE id = $1`,
        [empresaId]
    );
    const empresaFila = empresaResultado.rows[0];
    const facturaPorConector = empresaFila?.sifen_estado === 'produccion' && !!empresaFila?.sifen_conector_tenant_id;
    if (!facturaPorConector && !empresaFila?.sifen_api_key) {
        return res
            .status(400)
            .json({ error: 'Factura Legal todavía no está disponible: falta habilitar la facturación electrónica de esta empresa' });
    }

    let deParaEmitir;
    try {
        deParaEmitir = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const ventaResultado = await cliente.query(
                `SELECT tipo_pago, vencimiento, creado_en, sucursal_id, tipo_comprobante, anulada FROM ventas WHERE id = $1 FOR UPDATE`,
                [ventaId]
            );
            const venta = ventaResultado.rows[0];
            if (!venta) throw new ErrorNegocio('La venta no existe');
            if (venta.anulada) throw new ErrorNegocio('Esta venta está anulada — no se puede convertir');
            if (venta.tipo_comprobante === 'factura_legal') {
                throw new ErrorNegocio('Esta venta ya es una Factura Legal');
            }

            const deExistente = await cliente.query(`SELECT id FROM documentos_electronicos WHERE venta_id = $1`, [
                ventaId,
            ]);
            if (deExistente.rows.length > 0) {
                throw new ErrorNegocio('Esta venta ya tiene un documento electrónico asociado');
            }

            await cliente.query(`UPDATE ventas SET tipo_comprobante = 'factura_legal' WHERE id = $1`, [ventaId]);
            const deInsertado = await cliente.query(
                `INSERT INTO documentos_electronicos (empresa_id, venta_id) VALUES ($1, $2) RETURNING id`,
                [empresaId, ventaId]
            );

            const itemsResultado = await cliente.query(
                `SELECT vi.producto_id, vi.cantidad, vi.precio_unitario AS "precioUnitario", vi.subtotal, p.nombre, p.tasa_iva
                 FROM venta_items vi JOIN productos p ON p.id = vi.producto_id WHERE vi.venta_id = $1`,
                [ventaId]
            );
            const pagosResultado = await cliente.query(
                `SELECT forma_pago AS "formaPago", monto FROM venta_pagos WHERE venta_id = $1`,
                [ventaId]
            );
            const clienteResultado = await cliente.query(
                `SELECT nombre, documento, direccion, es_generico, clasificacion_sifen FROM clientes WHERE id =
                    (SELECT cliente_id FROM ventas WHERE id = $1)`,
                [ventaId]
            );
            const sucursalResultado = await cliente.query(`SELECT punto_expedicion FROM sucursales WHERE id = $1`, [
                venta.sucursal_id,
            ]);

            return {
                deId: deInsertado.rows[0].id,
                via: facturaPorConector ? 'conector' : 'sifende',
                conectorTenantId: empresaFila.sifen_conector_tenant_id,
                apiKey: empresaFila.sifen_api_key,
                establecimiento: empresaFila.sifen_establecimiento,
                puntoExpedicion: sucursalResultado.rows[0]?.punto_expedicion || 1,
                venta: {
                    tipoPago: venta.tipo_pago,
                    pagos: pagosResultado.rows,
                    vencimiento: venta.vencimiento,
                    plazoCreditoDias: diasCreditoDesde(venta.vencimiento, venta.creado_en, empresaFila.plazo_credito_dias),
                },
                items: itemsResultado.rows,
                cliente: clienteResultado.rows[0] || { nombre: 'Consumidor Final', es_generico: true },
            };
        });
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }

    // Emision real, FUERA de la transaccion de arriba (mismo criterio que
    // crearVenta): si SIFEN falla o tarda, la conversion ya quedo
    // registrada (tipo_comprobante='factura_legal' + DE en 'error') - se
    // reintenta con el mismo boton "Reintentar" que ya existe en
    // /ventas/:id (ese SI pasa por resolverDocumentoDeVenta, correcto para
    // un DE que ya tuvo un primer intento), sin perder nada.
    await emitirYActualizarDe({ empresaId, ...deParaEmitir }).catch((e) =>
        console.error('[SIFEN] conversión a factura legal falló:', e?.message)
    );

    const actualizado = await consultaDeEmpresa(
        empresaId,
        `SELECT de.estado, de.cdc, de.numero_formateado, de.mensaje_error
         FROM documentos_electronicos de WHERE de.venta_id = $1`,
        [ventaId]
    );
    res.json({ ventaId, ...actualizado.rows[0] });
}

// Descarga el KuDE (PDF con QR) de la Factura Legal de una venta, solo
// disponible una vez que SIFEN la aprobo. El PDF en si no se guarda en
// EMPREMAS - se pide a Sifende al vuelo cada vez.
export async function descargarKudeVenta(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;

    const datos = await consultaDeEmpresa(
        empresaId,
        `SELECT de.estado, de.cdc, e.sifen_api_key, e.sifen_estado, e.sifen_conector_tenant_id
         FROM documentos_electronicos de
         JOIN empresas e ON e.id = de.empresa_id
         WHERE de.venta_id = $1`,
        [id]
    );
    const fila = datos.rows[0];
    if (!fila || !fila.cdc) {
        return res.status(404).json({ error: 'Esta venta no tiene un documento electrónico aprobado' });
    }
    if (fila.estado !== 'aprobado') {
        return res.status(400).json({ error: 'El documento todavía no fue aprobado por SIFEN' });
    }

    const viaConector = fila.sifen_estado === 'produccion' && !!fila.sifen_conector_tenant_id;
    const pdf = viaConector
        ? await descargarKudeConector(fila.cdc)
        : await descargarKude({ apiKey: fila.sifen_api_key, cdc: fila.cdc });
    res.setHeader('Content-Type', 'application/pdf');
    res.send(pdf);
}

// QR oficial (con el hash de seguridad del CSC) para el ticket termico de
// mostrador - ver comentario en conectorSifen.js/consultarQr sobre por que
// un QR armado solo con el CDC nunca es valido. Solo disponible via
// conector (Sifende, en camino a dejar de usarse, no expone el XML
// firmado) - si no aplica, el frontend se cae al QR "de solo CDC" de
// siempre (mejor un QR que no verifica a nada que mostrar un error acá).
export async function obtenerQrSifenVenta(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;

    const datos = await consultaDeEmpresa(
        empresaId,
        `SELECT de.estado, de.cdc, e.sifen_estado, e.sifen_conector_tenant_id
         FROM documentos_electronicos de
         JOIN empresas e ON e.id = de.empresa_id
         WHERE de.venta_id = $1`,
        [id]
    );
    const fila = datos.rows[0];
    const viaConector = fila?.sifen_estado === 'produccion' && !!fila?.sifen_conector_tenant_id;
    if (!fila || !fila.cdc || fila.estado !== 'aprobado' || !viaConector) {
        return res.status(404).json({ error: 'QR oficial no disponible para este documento' });
    }
    const { qrUrl } = await consultarQrConector(fila.cdc);
    res.json({ qrUrl });
}

export async function listarVentas(req, res) {
    const { empresaId } = req.usuario;
    const { q, desde, hasta } = req.query;

    const condiciones = [];
    const valores = [];

    if (q) {
        valores.push(`%${q}%`, `%${q}%`);
        condiciones.push(`(c.documento LIKE $${valores.length - 1} OR unaccent(lower(c.nombre)) LIKE unaccent(lower($${valores.length})))`);
    }
    if (desde) {
        valores.push(desde);
        condiciones.push(`v.creado_en >= $${valores.length}::date`);
    }
    if (hasta) {
        // hasta es inclusive: hasta el final de ese dia.
        valores.push(hasta);
        condiciones.push(`v.creado_en < ($${valores.length}::date + INTERVAL '1 day')`);
    }

    const where = condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '';

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT v.*, c.nombre AS cliente_nombre, c.documento AS cliente_documento, c.es_generico AS cliente_es_generico
         FROM ventas v
         LEFT JOIN clientes c ON c.id = v.cliente_id
         ${where}
         ORDER BY v.creado_en DESC LIMIT 200`,
        valores
    );

    res.json(resultado.rows);
}

// Resumen de ventas de un dia puntual (por defecto hoy), pensado para
// consultar a distancia como acompañante del cierre de caja: totales
// grandes arriba, detalle venta por venta abajo (items, forma de pago,
// cliente si es fiado, cajero). Mismo criterio de alcance que
// listarRetirosDeTurno: dueño/encargado/ver_reportes ven todo (y pueden
// filtrar por sucursal); un cajero sin ese permiso solo ve sus propias
// ventas del dia, sin importar que sucursalId mande.
export async function resumenDia(req, res) {
    const { empresaId, usuarioId, rol } = req.usuario;
    const fecha = req.query.fecha || new Date().toISOString().slice(0, 10);
    const sucursalIdPedido = req.query.sucursalId || null;

    const puedeVerTodo = rol === 'dueno' || rol === 'encargado' || (await tienePermiso(empresaId, usuarioId, 'ver_reportes'));

    const condiciones = [`v.anulada = false`, `v.creado_en >= $1::date`, `v.creado_en < ($1::date + INTERVAL '1 day')`];
    const valores = [fecha];

    if (!puedeVerTodo) {
        valores.push(usuarioId);
        condiciones.push(`v.usuario_id = $${valores.length}`);
    } else if (sucursalIdPedido) {
        valores.push(sucursalIdPedido);
        condiciones.push(`v.sucursal_id = $${valores.length}`);
    }

    const ventas = await consultaDeEmpresa(
        empresaId,
        `SELECT v.id, v.numero_ticket, v.tipo_pago, v.total, v.vuelto, v.creado_en,
                c.nombre AS cliente_nombre, u.nombre AS usuario_nombre
         FROM ventas v
         LEFT JOIN clientes c ON c.id = v.cliente_id
         JOIN usuarios u ON u.id = v.usuario_id
         WHERE ${condiciones.join(' AND ')}
         ORDER BY v.creado_en ASC`,
        valores
    );

    const ventaIds = ventas.rows.map((v) => v.id);

    let items = { rows: [] };
    let pagos = { rows: [] };
    if (ventaIds.length > 0) {
        items = await consultaDeEmpresa(
            empresaId,
            `SELECT vi.venta_id, vi.cantidad, vi.precio_unitario, p.nombre AS producto_nombre
             FROM venta_items vi JOIN productos p ON p.id = vi.producto_id
             WHERE vi.venta_id = ANY($1::uuid[])`,
            [ventaIds]
        );
        pagos = await consultaDeEmpresa(
            empresaId,
            `SELECT venta_id, forma_pago, monto FROM venta_pagos WHERE venta_id = ANY($1::uuid[])`,
            [ventaIds]
        );
    }

    const itemsPorVenta = new Map();
    for (const item of items.rows) {
        if (!itemsPorVenta.has(item.venta_id)) itemsPorVenta.set(item.venta_id, []);
        itemsPorVenta.get(item.venta_id).push(item);
    }
    const pagosPorVenta = new Map();
    for (const pago of pagos.rows) {
        if (!pagosPorVenta.has(pago.venta_id)) pagosPorVenta.set(pago.venta_id, []);
        pagosPorVenta.get(pago.venta_id).push(pago);
    }

    const detalle = ventas.rows.map((v) => ({
        ...v,
        items: itemsPorVenta.get(v.id) || [],
        pagos: pagosPorVenta.get(v.id) || [],
    }));

    // Mismo criterio ya usado en obtenerBalanceMensual: "contado" es todo
    // lo que no es credito (incluye mayorista, que tambien se cobra en el
    // momento, solo con otro precio).
    const totalVendido = ventas.rows.reduce((acumulado, v) => acumulado + Number(v.total), 0);
    const totalCredito = ventas.rows
        .filter((v) => v.tipo_pago === 'credito')
        .reduce((acumulado, v) => acumulado + Number(v.total), 0);
    const totalContado = totalVendido - totalCredito;

    // Desglose del Contado por forma de pago (Efectivo/Transferencia/T.
    // Crédito/T. Débito) - pensado para que el dueño, sin estar en el
    // local, entienda cuánto de lo vendido al contado le entró en cada
    // forma. Suma exacto a totalContado: solo se cuentan pagos de ventas
    // no-crédito (la entrega inicial de una venta a crédito es un abono a
    // cuenta, un concepto distinto, no encaja acá), y el efectivo se
    // descuenta el vuelto entregado - mismo criterio ya usado en
    // efectivoEsperadoDeTurno (turnosController.js) para no contar de más
    // lo que un cliente pagó de más en efectivo y se llevó de vuelto.
    const ventaIdsContado = new Set(ventas.rows.filter((v) => v.tipo_pago !== 'credito').map((v) => v.id));
    const totalPorFormaPago = { efectivo: 0, transferencia: 0, tarjeta_credito: 0, tarjeta_debito: 0 };
    for (const p of pagos.rows) {
        if (!ventaIdsContado.has(p.venta_id)) continue;
        if (totalPorFormaPago[p.forma_pago] !== undefined) {
            totalPorFormaPago[p.forma_pago] += Number(p.monto);
        }
    }
    const totalVueltoContado = ventas.rows
        .filter((v) => ventaIdsContado.has(v.id))
        .reduce((acumulado, v) => acumulado + Number(v.vuelto || 0), 0);
    totalPorFormaPago.efectivo -= totalVueltoContado;

    res.json({
        fecha,
        puedeVerTodo,
        totalVendido,
        totalContado,
        totalPorFormaPago,
        totalCredito,
        cantidadVentas: ventas.rows.length,
        ventas: detalle,
    });
}

// Solo las ventas que se facturaron como Factura Legal (SIFEN) - vista
// separada de /ventas para lo fiscal, sin mezclarse con tickets comunes.
export async function listarFacturasElectronicas(req, res) {
    const { empresaId } = req.usuario;
    const { desde, hasta } = req.query;

    const condiciones = [`v.tipo_comprobante = 'factura_legal'`];
    const valores = [];
    if (desde) {
        valores.push(desde);
        condiciones.push(`v.creado_en >= $${valores.length}::date`);
    }
    if (hasta) {
        valores.push(hasta);
        condiciones.push(`v.creado_en < ($${valores.length}::date + INTERVAL '1 day')`);
    }

    const resultado = await consultaDeEmpresa(
        empresaId,
        `SELECT v.id, v.numero_ticket, v.total, v.creado_en, v.anulada,
                c.nombre AS cliente_nombre,
                de.id AS de_id, de.estado AS de_estado, de.cdc AS de_cdc,
                de.numero_formateado AS de_numero_formateado, de.mensaje_error AS de_mensaje_error,
                de.intento AS de_intento,
                -- cuántos intentos previos terminaron rechazados/error (para mostrar "reprocesada")
                (SELECT count(*) FROM documento_electronico_intentos i
                  WHERE i.documento_id = de.id AND i.intento < de.intento
                    AND i.estado IN ('rechazado', 'error')) AS de_rechazos_previos
         FROM ventas v
         LEFT JOIN clientes c ON c.id = v.cliente_id
         LEFT JOIN documentos_electronicos de ON de.venta_id = v.id
         WHERE ${condiciones.join(' AND ')}
         ORDER BY v.creado_en DESC LIMIT 300`,
        valores
    );

    res.json(resultado.rows);
}

// Para reimprimir/reenviar un comprobante: trae la venta con cliente,
// items y pagos, con la misma forma que espera Recibo.js.
export async function obtenerVenta(req, res) {
    const { empresaId, rol } = req.usuario;
    const { id } = req.params;

    const venta = await consultaDeEmpresa(
        empresaId,
        `SELECT v.*, c.nombre AS cliente_nombre, c.documento AS cliente_documento, c.celular AS cliente_celular,
                c.direccion AS cliente_direccion, c.es_generico AS cliente_es_generico,
                u.nombre AS anulada_por_nombre,
                de.id AS de_id, de.estado AS de_estado, de.cdc AS de_cdc, de.numero_formateado AS de_numero_formateado,
                de.mensaje_error AS de_mensaje_error, de.intento AS de_intento, de.creado_en AS de_creado_en,
                de.cancelado_en_sifen AS de_cancelado_en_sifen, de.cancelacion_mensaje AS de_cancelacion_mensaje,
                de.gravado_5, de.gravado_10, de.exentas AS de_exentas,
                de.iva_5, de.iva_10, de.total_iva
         FROM ventas v
         LEFT JOIN clientes c ON c.id = v.cliente_id
         LEFT JOIN usuarios u ON u.id = v.anulada_por
         LEFT JOIN documentos_electronicos de ON de.venta_id = v.id
         WHERE v.id = $1`,
        [id]
    );
    if (!venta.rows[0]) {
        return res.status(404).json({ error: 'Venta no encontrada' });
    }

    // Historial de intentos de emisión del documento electrónico (si tiene).
    let intentos = [];
    if (venta.rows[0].de_id) {
        const intentosRes = await consultaDeEmpresa(
            empresaId,
            `SELECT intento, estado, cdc, codigo, mensaje, creado_en, actualizado_en
             FROM documento_electronico_intentos WHERE documento_id = $1 ORDER BY intento`,
            [venta.rows[0].de_id]
        );
        intentos = intentosRes.rows;
    }

    const items = await consultaDeEmpresa(
        empresaId,
        `SELECT vi.*, p.nombre AS producto_nombre, p.unidad_medida, p.tasa_iva, p.es_servicio, p.precio_libre
         FROM venta_items vi
         JOIN productos p ON p.id = vi.producto_id
         WHERE vi.venta_id = $1`,
        [id]
    );

    // El costo de la mercaderia y la ganancia son informacion del dueno (mismo
    // criterio que el Balance del mes): cajero y encargado ven la venta sin
    // costos, y el dueno ademas ve la ganancia de cada linea y de la venta.
    const esDueno = rol === 'dueno';
    let itemsVisibles = items.rows;
    let ganancia = null;
    if (esDueno) {
        let vendido = 0;
        let costo = 0;
        let comision = 0;
        let lineasSinCosto = 0;
        // Todo sin IVA: el IVA de la venta se paga a la DNIT, no es ganancia (se
        // supone que el costo cargado incluye IVA a la misma tasa que el precio).
        let vendidoConIva = 0;
        itemsVisibles = items.rows.map((it) => {
            const factorIva = 1 + Number(it.tasa_iva || 0) / 100;
            const vendidoLinea = Number(it.subtotal) / factorIva;
            const costoLinea = (Number(it.cantidad) * Number(it.costo_unitario)) / factorIva;
            vendidoConIva += Number(it.subtotal);
            vendido += vendidoLinea;
            costo += costoLinea;
            comision += Number(it.comision_monto || 0);
            if (Number(it.costo_unitario) === 0 && !it.es_servicio) lineasSinCosto += 1;
            return { ...it, costo_total: Math.round(costoLinea), ganancia_linea: Math.round(vendidoLinea - costoLinea) };
        });
        vendido = Math.round(vendido);
        costo = Math.round(costo);
        ganancia = {
            vendido,
            costo,
            vendidoConIva,
            ivaDeLaVenta: vendidoConIva - vendido,
            comision,
            ganancia: vendido - costo,
            margenPct: vendido > 0 ? ((vendido - costo) / vendido) * 100 : 0,
            lineasSinCosto,
        };
    } else {
        itemsVisibles = items.rows.map(({ costo_unitario, ...resto }) => resto);
    }

    const pagos = await consultaDeEmpresa(
        empresaId,
        `SELECT forma_pago, monto FROM venta_pagos WHERE venta_id = $1`,
        [id]
    );

    const f = venta.rows[0];
    // Desglose de IVA que quedó en el XML/KuDE (para el ticket). Si el conector
    // todavía no lo devolvió (o es camino Sifende), queda en null y el ticket
    // simplemente no lo muestra.
    const desgloseIva =
        f.total_iva != null || f.gravado_5 != null || f.gravado_10 != null
            ? {
                  gravado5: Number(f.gravado_5 || 0),
                  gravado10: Number(f.gravado_10 || 0),
                  exentas: Number(f.de_exentas || 0),
                  iva5: Number(f.iva_5 || 0),
                  iva10: Number(f.iva_10 || 0),
                  totalIva: Number(f.total_iva || 0),
              }
            : null;

    // Cupones del sorteo (para reimprimir): mismos numeros, no se emiten nuevos.
    const cupones = await consultaDeEmpresa(
        empresaId,
        `SELECT c.numero, c.cliente_nombre, c.cliente_celular, c.anulado, s.nombre AS sorteo_nombre,
                to_char(s.fecha_sorteo, 'YYYY-MM-DD') AS fecha_sorteo, s.premios
           FROM sorteo_cupones c JOIN sorteos s ON s.id = c.sorteo_id
          WHERE c.venta_id = $1 ORDER BY c.numero`,
        [id]
    );
    res.json({ ...f, items: itemsVisibles, pagos: pagos.rows, intentos, desglose_iva: desgloseIva, cupones: cupones.rows, ganancia });
}

// Anula una venta: revierte el stock vendido y, si era fiado, el saldo que
// se le habia cargado al cliente. La fila nunca se borra, queda marcada
// para auditoria. Si quien la anula es cajero, hace falta el PIN de un
// dueno/encargado activo de la misma empresa (se prueba contra todos los
// que tengan PIN configurado, no hace falta indicar cual).
export async function anularVenta(req, res) {
    const { empresaId, usuarioId, rol } = req.usuario;
    const { id } = req.params;
    const { motivo, pin } = req.body;

    if (!motivo || !motivo.trim()) {
        return res.status(400).json({ error: 'Indicá el motivo de la anulación' });
    }

    try {
        const resultado = await transaccionDeEmpresa(empresaId, async (cliente) => {
            const ventaResultado = await cliente.query(`SELECT * FROM ventas WHERE id = $1 FOR UPDATE`, [id]);
            const venta = ventaResultado.rows[0];
            if (!venta) {
                throw new ErrorNegocio('La venta no existe');
            }
            if (venta.anulada) {
                throw new ErrorNegocio('Esta venta ya está anulada');
            }
            // Si ya se le aplico algun cobro (fiado parcial o totalmente
            // pagado), anular a ciegas dejaria plata cobrada sin respaldo.
            // Hay que revertir esos cobros primero, esto no lo hace solo.
            if (venta.tipo_pago === 'credito' && Number(venta.saldo_pendiente) !== Number(venta.total)) {
                throw new ErrorNegocio('Esta venta ya tiene cobros aplicados — no se puede anular directamente');
            }

            let autorizadaPor = usuarioId;
            if (rol === 'cajero' && !(await tienePermiso(empresaId, usuarioId, 'anular_sin_pin'))) {
                if (!pin) {
                    throw new ErrorNegocio('Necesitás el PIN de un dueño o encargado para anular');
                }
                const supervisores = await cliente.query(
                    `SELECT id, pin_hash FROM usuarios
                     WHERE empresa_id = $1 AND rol IN ('dueno', 'encargado') AND activo = true AND pin_hash IS NOT NULL`,
                    [empresaId]
                );
                let coincidencia = null;
                for (const s of supervisores.rows) {
                    if (await bcrypt.compare(pin, s.pin_hash)) {
                        coincidencia = s.id;
                        break;
                    }
                }
                if (!coincidencia) {
                    throw new ErrorNegocio('PIN de autorización incorrecto');
                }
                autorizadaPor = coincidencia;
            }

            // Se devuelve el stock a la MISMA sucursal de la que salio (la
            // de la venta, no la sucursal actual de quien anula — pueden
            // no ser la misma persona ni el mismo lugar).
            const items = await cliente.query(
                `SELECT producto_id, cantidad FROM venta_items WHERE venta_id = $1`,
                [id]
            );
            for (const item of items.rows) {
                await cliente.query(
                    `INSERT INTO producto_stock (empresa_id, producto_id, sucursal_id, stock)
                     VALUES ($1, $2, $3, 0)
                     ON CONFLICT (producto_id, sucursal_id) DO NOTHING`,
                    [empresaId, item.producto_id, venta.sucursal_id]
                );
                await cliente.query(
                    `SELECT stock FROM producto_stock WHERE producto_id = $1 AND sucursal_id = $2 FOR UPDATE`,
                    [item.producto_id, venta.sucursal_id]
                );
                await cliente.query(
                    `UPDATE producto_stock SET stock = stock + $3 WHERE producto_id = $1 AND sucursal_id = $2`,
                    [item.producto_id, venta.sucursal_id, item.cantidad]
                );
            }

            if (venta.tipo_pago === 'credito') {
                await cliente.query(`UPDATE clientes SET saldo = saldo - $2 WHERE id = $1`, [
                    venta.cliente_id,
                    venta.total,
                ]);
            }

            await cliente.query(
                `UPDATE ventas
                 SET anulada = true, anulada_en = now(), anulada_por = $2, motivo_anulacion = $3, saldo_pendiente = 0
                 WHERE id = $1`,
                [id, autorizadaPor, motivo.trim()]
            );
            // Si participaba del sorteo, sus cupones dejan de valer.
            await anularCuponesDeVenta(cliente, id);
            // Si era la cuota de una membresia, ese periodo deja de valer.
            await cliente.query(`UPDATE membresia_pagos SET anulado = true WHERE venta_id = $1`, [id]);

            return { id, anuladaPor: autorizadaPor };
        });

        // Si la venta tenía Factura Legal aprobada, se comunica la anulación a
        // SIFEN (evento de cancelación). Va DESPUÉS de la transacción: si SIFEN
        // no acepta (p. ej. pasaron las 48h), la anulación local igual queda
        // hecha y el resultado se guarda para reintentar desde el detalle.
        const cancelacionSifen = await cancelarFacturaEnSifen(empresaId, id, motivo.trim());

        res.json({ ...resultado, cancelacionSifen });
    } catch (error) {
        if (error instanceof ErrorNegocio) {
            return res.status(400).json({ error: error.message });
        }
        throw error;
    }
}

// Comunica a SIFEN la cancelación de la Factura Legal de una venta (evento de
// cancelación). No lanza: devuelve { aplicable, ok, mensaje }.
async function cancelarFacturaEnSifen(empresaId, ventaId, motivo) {
    const r = await consultaDeEmpresa(
        empresaId,
        `SELECT de.id AS de_id, de.cdc, de.estado, de.cancelado_en_sifen,
                e.sifen_estado, e.sifen_conector_tenant_id
         FROM documentos_electronicos de
         JOIN empresas e ON e.id = de.empresa_id
         WHERE de.venta_id = $1 AND de.tipo = 'factura_electronica'`,
        [ventaId]
    );
    const de = r.rows[0];
    const viaConector = de && de.sifen_estado === 'produccion' && !!de.sifen_conector_tenant_id;
    if (!de || !viaConector || de.estado !== 'aprobado' || !de.cdc) {
        return { aplicable: false };
    }
    if (de.cancelado_en_sifen) {
        return { aplicable: true, ok: true, mensaje: 'Ya estaba cancelada en SIFEN' };
    }

    // El motivo de SIFEN debe tener 5-500 caracteres.
    const motivoSifen = (motivo && motivo.length >= 5 ? motivo : `Anulación: ${motivo || 'operación no concretada'}`).slice(0, 500);

    try {
        await cancelarDocumentoConector(de.sifen_conector_tenant_id, de.cdc, motivoSifen);
        await consultaDeEmpresa(
            empresaId,
            `UPDATE documentos_electronicos
                SET cancelado_en_sifen = true, cancelacion_mensaje = NULL, cancelacion_en = now()
              WHERE id = $1`,
            [de.de_id]
        );
        return { aplicable: true, ok: true, mensaje: 'Cancelada en SIFEN' };
    } catch (error) {
        const mensaje = error instanceof ErrorConector ? error.message : 'No se pudo cancelar en SIFEN';
        await consultaDeEmpresa(
            empresaId,
            `UPDATE documentos_electronicos SET cancelacion_mensaje = $2, cancelacion_en = now() WHERE id = $1`,
            [de.de_id, mensaje]
        );
        return { aplicable: true, ok: false, mensaje };
    }
}

// POST /api/ventas/:id/cancelar-sifen  { motivo }
// Reintenta la cancelación en SIFEN de una venta ya anulada (p. ej. facturas
// anuladas antes de que existiera este paso, o si la primera vez SIFEN no
// respondió).
export async function cancelarVentaEnSifen(req, res) {
    const { empresaId } = req.usuario;
    const { id } = req.params;
    const motivo = String(req.body?.motivo || '').trim();

    const v = await consultaDeEmpresa(
        empresaId,
        `SELECT anulada, motivo_anulacion FROM ventas WHERE id = $1`,
        [id]
    );
    if (!v.rows[0]) return res.status(404).json({ error: 'Venta no encontrada' });
    if (!v.rows[0].anulada) {
        return res.status(400).json({ error: 'Primero anulá la venta en EMPREMAS' });
    }

    const resultado = await cancelarFacturaEnSifen(empresaId, id, motivo || v.rows[0].motivo_anulacion || 'Anulación');
    if (!resultado.aplicable) {
        return res.status(400).json({ error: 'Esta venta no tiene Factura Legal aprobada para cancelar en SIFEN' });
    }
    if (!resultado.ok) {
        return res.status(422).json({ error: resultado.mensaje });
    }
    res.json(resultado);
}

// Reporte simple de ventas de un periodo: total vendido, cantidad de
// ventas, ticket promedio, top 5 productos por cantidad vendida, y
// desglose por forma de pago. Excluye ventas anuladas (no fueron ventas
// reales). Por defecto el periodo es "hoy" si no se manda desde/hasta.
export async function reporteVentas(req, res) {
    const { empresaId } = req.usuario;
    const hoy = new Date().toISOString().slice(0, 10);
    const desde = req.query.desde || hoy;
    const hasta = req.query.hasta || hoy;

    const totales = await consultaDeEmpresa(
        empresaId,
        `SELECT COUNT(*) AS cantidad_ventas, COALESCE(SUM(total), 0) AS total_vendido
         FROM ventas
         WHERE anulada = false AND creado_en >= $1::date AND creado_en < ($2::date + INTERVAL '1 day')`,
        [desde, hasta]
    );

    const topProductos = await consultaDeEmpresa(
        empresaId,
        `SELECT p.nombre, SUM(vi.cantidad) AS cantidad_vendida, SUM(vi.subtotal) AS total_vendido
         FROM venta_items vi
         JOIN ventas v ON v.id = vi.venta_id
         JOIN productos p ON p.id = vi.producto_id
         WHERE v.anulada = false AND v.creado_en >= $1::date AND v.creado_en < ($2::date + INTERVAL '1 day')
         GROUP BY p.id, p.nombre
         ORDER BY cantidad_vendida DESC
         LIMIT 5`,
        [desde, hasta]
    );

    const porFormaPago = await consultaDeEmpresa(
        empresaId,
        `SELECT vp.forma_pago, SUM(vp.monto) AS total
         FROM venta_pagos vp
         JOIN ventas v ON v.id = vp.venta_id
         WHERE v.anulada = false AND v.creado_en >= $1::date AND v.creado_en < ($2::date + INTERVAL '1 day')
         GROUP BY vp.forma_pago`,
        [desde, hasta]
    );

    // Distinto de porFormaPago (esa es la forma en que se cobró - efectivo/
    // tarjeta/transferencia - y una venta a crédito recién cargada no tiene
    // ningún venta_pagos todavía). Esto es tipo_pago (contado/credito/
    // mayorista), la clasificación de la venta en sí - mismo campo que ya
    // usa el resumen de "Ventas de hoy" (resumenDia, más arriba en este
    // archivo) para su desglose Contado/Crédito.
    const porTipoPago = await consultaDeEmpresa(
        empresaId,
        `SELECT tipo_pago, COUNT(*) AS cantidad_ventas, COALESCE(SUM(total), 0) AS total
         FROM ventas
         WHERE anulada = false AND creado_en >= $1::date AND creado_en < ($2::date + INTERVAL '1 day')
         GROUP BY tipo_pago`,
        [desde, hasta]
    );

    const cantidadVentas = Number(totales.rows[0].cantidad_ventas);
    const totalVendido = Number(totales.rows[0].total_vendido);

    res.json({
        desde,
        hasta,
        cantidadVentas,
        totalVendido,
        ticketPromedio: cantidadVentas > 0 ? totalVendido / cantidadVentas : 0,
        topProductos: topProductos.rows,
        porFormaPago: porFormaPago.rows,
        porTipoPago: porTipoPago.rows,
    });
}

// Ranking de clientes por compras y por ganancia (solo dueno: muestra costos).
// Misma ganancia que reporteGanancia (sin IVA, costo congelado de cada venta),
// sumada por cliente. "Solo contado" incluye contado y mayorista, que se cobran
// en el momento. Las ventas a "Consumidor Final" no se atribuyen a nadie: salen
// aparte en sinIdentificar. Excluye ventas anuladas.
export async function rankingClientes(req, res) {
    const { empresaId } = req.usuario;
    const hoy = new Date().toISOString().slice(0, 10);
    const desde = /^\d{4}-\d{2}-\d{2}$/.test(req.query.desde || '') ? req.query.desde : hoy.slice(0, 8) + '01';
    const hasta = /^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta || '') ? req.query.hasta : hoy;
    const soloContado = req.query.soloContado === '1';

    const LIMITE = 1000;
    const r = await consultaDeEmpresa(
        empresaId,
        `WITH vv AS (
             SELECT v.id, v.cliente_id, v.tipo_pago, v.saldo_pendiente, v.creado_en,
                    SUM(vi.subtotal) AS con_iva,
                    SUM(vi.subtotal / (1 + p.tasa_iva::numeric / 100)) AS vendido,
                    SUM(vi.cantidad * vi.costo_unitario / (1 + p.tasa_iva::numeric / 100)) AS costo,
                    COUNT(*) FILTER (WHERE vi.costo_unitario = 0 AND NOT p.es_servicio) AS sin_costo
             FROM ventas v
             JOIN venta_items vi ON vi.venta_id = v.id
             JOIN productos p ON p.id = vi.producto_id
             WHERE v.anulada = false AND v.creado_en >= $1::date AND v.creado_en < ($2::date + INTERVAL '1 day')
               ${soloContado ? "AND v.tipo_pago IN ('contado', 'mayorista')" : ''}
             GROUP BY v.id
         )
         SELECT c.id, c.nombre, c.documento, c.celular, c.es_generico,
                COUNT(*) AS visitas,
                SUM(vv.con_iva) AS compras,
                SUM(vv.vendido) AS vendido,
                SUM(vv.costo) AS costo,
                SUM(vv.sin_costo) AS sin_costo,
                SUM(vv.saldo_pendiente) AS pendiente,
                MAX(vv.creado_en) AS ultima_compra
         FROM vv
         JOIN clientes c ON c.id = vv.cliente_id
         GROUP BY c.id
         ORDER BY SUM(vv.vendido) - SUM(vv.costo) DESC
         LIMIT ${LIMITE + 1}`,
        [desde, hasta]
    );

    const fila = (f) => {
        const vendido = Math.round(Number(f.vendido));
        const costo = Math.round(Number(f.costo));
        const visitas = Number(f.visitas);
        const compras = Math.round(Number(f.compras));
        return {
            id: f.id,
            nombre: f.nombre,
            documento: f.documento,
            celular: f.celular,
            visitas,
            compras,
            ticketPromedio: visitas > 0 ? Math.round(compras / visitas) : 0,
            vendidoSinIva: vendido,
            lineasSinCosto: Number(f.sin_costo),
            ganancia: vendido - costo,
            margenPct: vendido > 0 ? ((vendido - costo) / vendido) * 100 : 0,
            pendiente: Math.round(Number(f.pendiente)),
            ultimaCompra: f.ultima_compra,
        };
    };

    const truncado = r.rows.length > LIMITE;
    const todas = r.rows.slice(0, LIMITE);
    const genericos = todas.filter((f) => f.es_generico).map(fila);
    const clientes = todas.filter((f) => !f.es_generico).map(fila);

    const suma = (lista, k) => lista.reduce((a, f) => a + f[k], 0);
    const resumen = (lista) => {
        const compras = suma(lista, 'compras');
        const ganancia = suma(lista, 'ganancia');
        const vendido = suma(lista, 'vendidoSinIva');
        return { visitas: suma(lista, 'visitas'), compras, ganancia, margenPct: vendido > 0 ? (ganancia / vendido) * 100 : 0 };
    };
    const general = resumen([...clientes, ...genericos]);

    // "Compra mucho pero deja poco": de la mitad de arriba por monto comprado, con
    // margen 5 puntos o mas por debajo del general del periodo Y menor a 3/4 de
    // ese margen (asi un 45 % frente a un 52 % general no se marca).
    const ordenadasPorCompras = [...clientes].sort((a, b) => b.compras - a.compras);
    const corte = ordenadasPorCompras[Math.floor((ordenadasPorCompras.length - 1) / 2)]?.compras ?? 0;
    for (const c of clientes) {
        c.margenBajo = clientes.length >= 4 && c.compras >= corte && c.visitas >= 2 && c.margenPct < general.margenPct - 5 && c.margenPct < general.margenPct * 0.75;
    }

    res.json({
        desde,
        hasta,
        soloContado,
        truncado,
        general,
        sinIdentificar: genericos.length ? resumen(genericos) : null,
        clientes,
    });
}

// Ganancia por venta de un periodo (solo dueno - ver la ruta). Ganancia bruta
// = lo cobrado por cada linea (ya con descuentos) menos el costo que tenia el
// producto AL MOMENTO de vender (venta_items.costo_unitario, mismo dato que usa
// el Resultado operativo del Balance del mes). No resta gastos generales: esos
// no se pueden asignar a una venta puntual, se ven en el Balance del mes.
// Excluye ventas anuladas. Por defecto el periodo es "hoy".
export async function reporteGanancia(req, res) {
    const { empresaId } = req.usuario;
    const hoy = new Date().toISOString().slice(0, 10);
    const desde = req.query.desde || hoy;
    const hasta = req.query.hasta || hoy;
    const { q } = req.query;

    const valores = [desde, hasta];
    const condiciones = [
        'v.anulada = false',
        'v.creado_en >= $1::date',
        "v.creado_en < ($2::date + INTERVAL '1 day')",
    ];
    if (q) {
        valores.push(`%${q}%`);
        const n = valores.length;
        condiciones.push(`(c.documento LIKE $${n} OR unaccent(lower(c.nombre)) LIKE unaccent(lower($${n})))`);
    }
    const where = condiciones.join(' AND ');

    const LIMITE = 2000;
    const filas = await consultaDeEmpresa(
        empresaId,
        `SELECT v.id, v.numero_ticket, v.creado_en, v.tipo_pago, v.saldo_pendiente,
                c.nombre AS cliente_nombre, c.es_generico AS cliente_es_generico,
                SUM(vi.subtotal) AS vendido_con_iva,
                SUM(vi.subtotal / (1 + p.tasa_iva::numeric / 100)) AS vendido,
                SUM(vi.cantidad * vi.costo_unitario / (1 + p.tasa_iva::numeric / 100)) AS costo,
                SUM(vi.comision_monto) AS comision,
                COUNT(*) FILTER (WHERE vi.costo_unitario = 0 AND NOT p.es_servicio) AS lineas_sin_costo
         FROM ventas v
         JOIN venta_items vi ON vi.venta_id = v.id
         JOIN productos p ON p.id = vi.producto_id
         LEFT JOIN clientes c ON c.id = v.cliente_id
         WHERE ${where}
         GROUP BY v.id, c.id
         ORDER BY v.creado_en DESC
         LIMIT ${LIMITE}`,
        valores
    );

    const totales = await consultaDeEmpresa(
        empresaId,
        `SELECT COUNT(DISTINCT v.id) AS cantidad_ventas,
                COALESCE(SUM(vi.subtotal), 0) AS vendido_con_iva,
                COALESCE(SUM(vi.subtotal / (1 + p.tasa_iva::numeric / 100)), 0) AS vendido,
                COALESCE(SUM(vi.cantidad * vi.costo_unitario / (1 + p.tasa_iva::numeric / 100)), 0) AS costo,
                COALESCE(SUM(vi.comision_monto), 0) AS comision,
                COUNT(*) FILTER (WHERE vi.costo_unitario = 0 AND NOT p.es_servicio) AS lineas_sin_costo
         FROM ventas v
         JOIN venta_items vi ON vi.venta_id = v.id
         JOIN productos p ON p.id = vi.producto_id
         LEFT JOIN clientes c ON c.id = v.cliente_id
         WHERE ${where}`,
        valores
    );
    const pendiente = await consultaDeEmpresa(
        empresaId,
        `SELECT COALESCE(SUM(v.saldo_pendiente), 0) AS pendiente
         FROM ventas v
         LEFT JOIN clientes c ON c.id = v.cliente_id
         WHERE ${where}`,
        valores
    );

    const t = totales.rows[0];
    // Todo sin IVA (el IVA de cada venta se paga a la DNIT, no es ganancia): cada
    // linea se divide por (1 + su tasa). Se supone que el costo cargado tambien
    // incluye IVA a la misma tasa que el precio de venta.
    const vendido = Math.round(Number(t.vendido));
    const costo = Math.round(Number(t.costo));
    const vendidoConIva = Number(t.vendido_con_iva);
    const comision = Number(t.comision);
    const margen = (v, c) => (v > 0 ? ((v - c) / v) * 100 : 0);

    res.json({
        desde,
        hasta,
        totales: {
            cantidadVentas: Number(t.cantidad_ventas),
            vendido,
            costo,
            vendidoConIva,
            ivaDeLasVentas: vendidoConIva - vendido,
            ganancia: vendido - costo,
            margenPct: margen(vendido, costo),
            comision,
            gananciaTrasComision: vendido - costo - comision,
            pendienteDeCobro: Number(pendiente.rows[0].pendiente),
            lineasSinCosto: Number(t.lineas_sin_costo),
        },
        truncado: Number(t.cantidad_ventas) > LIMITE,
        ventas: filas.rows.map((f) => {
            const v = Math.round(Number(f.vendido));
            const c = Math.round(Number(f.costo));
            return {
                id: f.id,
                numeroTicket: f.numero_ticket,
                creadoEn: f.creado_en,
                tipoPago: f.tipo_pago,
                clienteNombre: f.cliente_es_generico ? null : f.cliente_nombre,
                vendidoConIva: Number(f.vendido_con_iva),
                vendido: v,
                costo: c,
                ganancia: v - c,
                margenPct: margen(v, c),
                comision: Number(f.comision),
                saldoPendiente: Number(f.saldo_pendiente),
                lineasSinCosto: Number(f.lineas_sin_costo),
            };
        }),
    });
}
