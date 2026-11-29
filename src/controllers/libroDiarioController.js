import { consultaDeEmpresa, transaccionDeEmpresa } from '../config/db.js';

// Libro Diario (contable) de las FACTURAS LEGALES emitidas. Solo lectura: no
// guarda asientos, los arma al vuelo desde las facturas aprobadas por SIFEN,
// sus notas de credito/debito y las facturas anuladas. Pensado para el
// contador de la empresa (rol 'contador', ver autenticar.js).
//
// Un asiento por documento:
//   Factura   Debe Caja / Bancos / Deudores por Ventas
//             Haber Ventas (neto) + IVA Debito Fiscal 10 % / 5 %
//   N. Credito: el asiento inverso (ajusta la venta y el IVA)
//   N. Debito:  igual que una factura
//   Anulada:    se lista con importes en cero para no perder el numero.
// No incluye el costo de ventas ni los cobros posteriores de ventas a credito.

export const CUENTAS_POR_DEFECTO = {
    caja: { codigo: '1.1.01', nombre: 'Caja' },
    bancos: { codigo: '1.1.02', nombre: 'Bancos' },
    deudores: { codigo: '1.1.03', nombre: 'Deudores por Ventas' },
    ventas: { codigo: '4.1.01', nombre: 'Ventas' },
    iva10: { codigo: '2.1.05', nombre: 'IVA Débito Fiscal 10%' },
    iva5: { codigo: '2.1.06', nombre: 'IVA Débito Fiscal 5%' },
};
const CLAVES_CUENTA = Object.keys(CUENTAS_POR_DEFECTO);
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DIAS = 366;
const LIMITE_FACTURAS = 5000;

const redondear = (n) => Math.round(Number(n) || 0);

// El CDC de SIFEN (44 digitos) lleva la fecha de emision en las posiciones
// 25-32 (AAAAMMDD): es la fecha fiscal real del documento.
function fechaDesdeCdc(cdc) {
    if (!cdc || cdc.length < 33 || !/^\d+$/.test(cdc.slice(25, 33))) return null;
    const f = cdc.slice(25, 33);
    return `${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}`;
}

function fechaLocal(d) {
    // Fecha en horario de Paraguay (UTC-3, sin horario de verano desde 2024).
    return new Date(new Date(d).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

function sumarDias(fecha, dias) {
    const d = new Date(`${fecha}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
}

// Reparte un total (con IVA incluido) en gravado/IVA por tasa. "porTasa" trae
// los importes brutos de cada tasa; si "ivaGuardado" existe (el que quedo en el
// XML de SIFEN) se respeta, si no se calcula como en el ticket (10/110, 5/105).
function desglosar(porTasa, ivaGuardado) {
    const iva10 = ivaGuardado?.iva10 != null ? redondear(ivaGuardado.iva10) : redondear((porTasa[10] * 10) / 110);
    const iva5 = ivaGuardado?.iva5 != null ? redondear(ivaGuardado.iva5) : redondear((porTasa[5] * 5) / 105);
    return { iva10, iva5, bruto10: porTasa[10], bruto5: porTasa[5], exento: porTasa[0] };
}

function brutosPorTasa(items, total) {
    const b = { 0: 0, 5: 0, 10: 0 };
    for (const it of items) {
        const tasa = [0, 5, 10].includes(Number(it.tasa_iva)) ? Number(it.tasa_iva) : 10;
        b[tasa] += Number(it.subtotal) || 0;
    }
    const suma = b[0] + b[5] + b[10];
    // Descuento global u otro ajuste: se prorratea para que el total cierre.
    if (suma > 0 && total > 0 && Math.abs(suma - total) > 1) {
        const k = total / suma;
        b[0] *= k;
        b[5] *= k;
        b[10] *= k;
    }
    return b;
}

// Lineas del lado "cobro" de un documento: de que forma entro (o se debe) la plata.
function lineasDeCobro(total, pagos, vuelto, esCredito) {
    let efectivo = 0;
    let bancos = 0;
    for (const p of pagos) {
        if (p.forma_pago === 'efectivo') efectivo += Number(p.monto);
        else bancos += Number(p.monto);
    }
    efectivo = Math.max(0, efectivo - Number(vuelto || 0));
    const lineas = [];
    if (efectivo > 0) lineas.push({ clave: 'caja', monto: redondear(efectivo) });
    if (bancos > 0) lineas.push({ clave: 'bancos', monto: redondear(bancos) });
    const resto = redondear(total) - lineas.reduce((a, l) => a + l.monto, 0);
    if (resto > 0 || (esCredito && lineas.length === 0)) lineas.push({ clave: 'deudores', monto: Math.max(resto, 0) });
    else if (resto < 0 && lineas.length) lineas[0].monto += resto; // redondeos
    return lineas.filter((l) => l.monto > 0);
}

function armarLineas({ lineasCobro, neto, iva10, iva5, invertido }) {
    const lineas = [];
    for (const l of lineasCobro) lineas.push(invertido ? { clave: l.clave, haber: l.monto } : { clave: l.clave, debe: l.monto });
    if (neto) lineas.push(invertido ? { clave: 'ventas', debe: neto } : { clave: 'ventas', haber: neto });
    if (iva10) lineas.push(invertido ? { clave: 'iva10', debe: iva10 } : { clave: 'iva10', haber: iva10 });
    if (iva5) lineas.push(invertido ? { clave: 'iva5', debe: iva5 } : { clave: 'iva5', haber: iva5 });
    // Las lineas de debe van primero, como se escribe un asiento.
    return lineas.sort((a, b) => (b.debe ? 1 : 0) - (a.debe ? 1 : 0));
}

async function cargarCuentas(empresaId) {
    const r = await consultaDeEmpresa(empresaId, `SELECT clave, codigo, nombre FROM libro_cuentas`, []);
    const cuentas = {};
    for (const clave of CLAVES_CUENTA) cuentas[clave] = { clave, ...CUENTAS_POR_DEFECTO[clave] };
    for (const f of r.rows) if (cuentas[f.clave]) cuentas[f.clave] = { clave: f.clave, codigo: f.codigo, nombre: f.nombre };
    return cuentas;
}

// GET /api/libro-diario?desde=YYYY-MM-DD&hasta=YYYY-MM-DD
export async function obtenerLibroDiario(req, res) {
    const { empresaId } = req.usuario;
    const { desde, hasta } = req.query;

    if (!FECHA_RE.test(desde || '') || !FECHA_RE.test(hasta || '')) {
        return res.status(400).json({ error: 'Indicá las fechas desde y hasta' });
    }
    if (desde > hasta) return res.status(400).json({ error: 'La fecha "desde" no puede ser posterior a "hasta"' });
    const dias = (new Date(hasta) - new Date(desde)) / 86400000;
    if (dias > MAX_DIAS) return res.status(400).json({ error: 'Elegí un período de hasta un año' });

    // Ventana amplia en SQL (la fecha fiscal sale del CDC y puede diferir en
    // horas de creado_en); el filtro exacto se aplica abajo.
    const ventana = [sumarDias(desde, -3), sumarDias(hasta, 4)];

    const [empresaR, cuentas, facturasR, notasR, ncTotalesR] = await Promise.all([
        consultaDeEmpresa(empresaId, `SELECT razon_social, ruc FROM empresas WHERE id = $1`, [empresaId]),
        cargarCuentas(empresaId),
        consultaDeEmpresa(
            empresaId,
            `SELECT v.id, v.tipo_pago, v.total, v.vuelto, v.anulada, v.creado_en,
                    c.nombre AS cliente_nombre, c.documento AS cliente_documento, c.es_generico,
                    de.cdc, de.numero_formateado, de.cancelado_en_sifen,
                    de.gravado_5, de.gravado_10, de.exentas, de.iva_5, de.iva_10
             FROM documentos_electronicos de
             JOIN ventas v ON v.id = de.venta_id
             JOIN clientes c ON c.id = v.cliente_id
             WHERE de.tipo = 'factura_electronica' AND de.estado = 'aprobado'
               AND v.tipo_comprobante = 'factura_legal'
               AND v.creado_en >= $1::date AND v.creado_en < $2::date
             ORDER BY v.creado_en
             LIMIT ${LIMITE_FACTURAS + 1}`,
            ventana
        ),
        consultaDeEmpresa(
            empresaId,
            `SELECT n.id, n.tipo, n.venta_id, n.total, n.es_total, n.creado_en, n.cdc, n.numero_formateado,
                    n.gravado_5, n.gravado_10, n.exentas, n.iva_5, n.iva_10,
                    v.tipo_pago, v.vuelto, c.nombre AS cliente_nombre, c.documento AS cliente_documento, c.es_generico,
                    de.numero_formateado AS factura_numero
             FROM notas_electronicas n
             JOIN ventas v ON v.id = n.venta_id
             JOIN clientes c ON c.id = v.cliente_id
             LEFT JOIN documentos_electronicos de ON de.venta_id = v.id
             WHERE n.estado = 'aprobado' AND n.creado_en >= $1::date AND n.creado_en < $2::date
             ORDER BY n.creado_en`,
            ventana
        ),
        // Ventas con Nota de Credito total aprobada (en cualquier fecha): su
        // factura NO se muestra en cero, porque la NC es la que la revierte.
        consultaDeEmpresa(
            empresaId,
            `SELECT DISTINCT venta_id FROM notas_electronicas
             WHERE tipo = 'credito' AND estado = 'aprobado' AND es_total`,
            []
        ),
    ]);

    const facturas = facturasR.rows;
    const truncado = facturas.length > LIMITE_FACTURAS;
    if (truncado) facturas.length = LIMITE_FACTURAS;
    const notas = notasR.rows;
    const ventasConNC = new Set(ncTotalesR.rows.map((r) => r.venta_id));

    const idsVenta = [...new Set([...facturas.map((f) => f.id), ...notas.map((n) => n.venta_id)])];
    const idsNota = notas.map((n) => n.id);
    const [itemsR, pagosR, itemsNotaR] = idsVenta.length
        ? await Promise.all([
              consultaDeEmpresa(
                  empresaId,
                  `SELECT vi.venta_id, vi.subtotal, p.tasa_iva
                   FROM venta_items vi JOIN productos p ON p.id = vi.producto_id
                   WHERE vi.venta_id = ANY($1::uuid[])`,
                  [idsVenta]
              ),
              consultaDeEmpresa(
                  empresaId,
                  `SELECT venta_id, forma_pago, monto FROM venta_pagos WHERE venta_id = ANY($1::uuid[])`,
                  [idsVenta]
              ),
              idsNota.length
                  ? consultaDeEmpresa(
                        empresaId,
                        `SELECT nota_id, subtotal, tasa_iva FROM nota_items WHERE nota_id = ANY($1::uuid[])`,
                        [idsNota]
                    )
                  : { rows: [] },
          ])
        : [{ rows: [] }, { rows: [] }, { rows: [] }];

    const agrupar = (filas, clave) => {
        const m = new Map();
        for (const f of filas) {
            if (!m.has(f[clave])) m.set(f[clave], []);
            m.get(f[clave]).push(f);
        }
        return m;
    };
    const itemsPorVenta = agrupar(itemsR.rows, 'venta_id');
    const pagosPorVenta = agrupar(pagosR.rows, 'venta_id');
    const itemsPorNota = agrupar(itemsNotaR.rows, 'nota_id');

    const nombreCliente = (f) => (f.es_generico ? 'Consumidor final' : f.cliente_nombre);
    const documento = (f) => (f.es_generico ? '' : f.cliente_documento || '');

    const asientos = [];

    for (const f of facturas) {
        const fecha = fechaDesdeCdc(f.cdc) || fechaLocal(f.creado_en);
        if (fecha < desde || fecha > hasta) continue;
        const base = {
            fecha,
            tipo: 'factura',
            documento: f.numero_formateado || '',
            cliente: nombreCliente(f),
            ruc: documento(f),
        };
        const total = redondear(f.total);

        const anuladaSinNC = (f.anulada || f.cancelado_en_sifen) && !ventasConNC.has(f.id);
        if (anuladaSinNC) {
            asientos.push({ ...base, glosa: `Factura ${base.documento} ANULADA`, anulada: true, lineas: [] });
            continue;
        }

        const items = itemsPorVenta.get(f.id) || [];
        const guardado = Number(f.gravado_5) > 0 || Number(f.gravado_10) > 0 || Number(f.exentas) > 0;
        const porTasa = guardado ? { 5: Number(f.gravado_5) || 0, 10: Number(f.gravado_10) || 0, 0: Number(f.exentas) || 0 } : brutosPorTasa(items, total);
        const d = desglosar(porTasa, guardado ? { iva10: f.iva_10, iva5: f.iva_5 } : null);
        const neto = total - d.iva10 - d.iva5;
        const lineasCobro = lineasDeCobro(total, pagosPorVenta.get(f.id) || [], f.vuelto, f.tipo_pago === 'credito');
        asientos.push({
            ...base,
            glosa: `Venta ${f.tipo_pago === 'credito' ? 'a crédito' : 'al contado'} · Factura ${base.documento}`,
            anulada: false,
            lineas: armarLineas({ lineasCobro, neto, iva10: d.iva10, iva5: d.iva5, invertido: false }),
        });
    }

    for (const n of notas) {
        const fecha = fechaDesdeCdc(n.cdc) || fechaLocal(n.creado_en);
        if (fecha < desde || fecha > hasta) continue;
        const esCredito = n.tipo === 'credito';
        const total = redondear(n.total);
        const guardado = Number(n.gravado_5) > 0 || Number(n.gravado_10) > 0 || Number(n.exentas) > 0;
        // Sin desglose guardado ni items propios, se usa la proporcion de la
        // factura original (la nota ajusta esa venta).
        const itemsDeLaNota = itemsPorNota.get(n.id) || [];
        const porTasa = guardado
            ? { 5: Number(n.gravado_5) || 0, 10: Number(n.gravado_10) || 0, 0: Number(n.exentas) || 0 }
            : brutosPorTasa(itemsDeLaNota.length ? itemsDeLaNota : itemsPorVenta.get(n.venta_id) || [], total);
        const d = desglosar(porTasa, guardado ? { iva10: n.iva_10, iva5: n.iva_5 } : null);
        const neto = total - d.iva10 - d.iva5;
        // Contrapartida: la misma forma en que se cobro la venta original.
        const cobroOriginal = lineasDeCobro(
            1,
            pagosPorVenta.get(n.venta_id) || [],
            0,
            n.tipo_pago === 'credito'
        );
        const clave = n.tipo_pago === 'credito' ? 'deudores' : cobroOriginal[0]?.clave || 'caja';
        asientos.push({
            fecha,
            tipo: esCredito ? 'nota_credito' : 'nota_debito',
            documento: n.numero_formateado || '',
            cliente: nombreCliente(n),
            ruc: documento(n),
            glosa: `${esCredito ? 'Nota de crédito' : 'Nota de débito'} sobre factura ${n.factura_numero || ''}`.trim(),
            anulada: false,
            lineas: armarLineas({ lineasCobro: [{ clave, monto: total }], neto, iva10: d.iva10, iva5: d.iva5, invertido: esCredito }),
        });
    }

    asientos.sort((a, b) => (a.fecha === b.fecha ? a.documento.localeCompare(b.documento) : a.fecha.localeCompare(b.fecha)));

    // Numero de asiento correlativo del periodo + nombres de cuenta.
    const mayor = {};
    let totalDebe = 0;
    let totalHaber = 0;
    const resultado = asientos.map((a, i) => {
        const lineas = a.lineas.map((l) => {
            const c = cuentas[l.clave];
            const debe = l.debe || 0;
            const haber = l.haber || 0;
            totalDebe += debe;
            totalHaber += haber;
            const m = (mayor[l.clave] ||= { clave: l.clave, codigo: c.codigo, nombre: c.nombre, debe: 0, haber: 0 });
            m.debe += debe;
            m.haber += haber;
            return { clave: l.clave, codigo: c.codigo, nombre: c.nombre, debe, haber };
        });
        return { numero: i + 1, ...a, lineas };
    });

    res.json({
        desde,
        hasta,
        empresa: empresaR.rows[0] || null,
        cuentas: CLAVES_CUENTA.map((k) => cuentas[k]),
        asientos: resultado,
        resumenCuentas: CLAVES_CUENTA.filter((k) => mayor[k]).map((k) => mayor[k]),
        totales: {
            asientos: resultado.length,
            facturas: resultado.filter((a) => a.tipo === 'factura' && !a.anulada).length,
            anuladas: resultado.filter((a) => a.anulada).length,
            notas: resultado.filter((a) => a.tipo !== 'factura').length,
            debe: totalDebe,
            haber: totalHaber,
        },
        truncado,
    });
}

// GET /api/libro-diario/cuentas
export async function obtenerCuentas(req, res) {
    const cuentas = await cargarCuentas(req.usuario.empresaId);
    res.json(CLAVES_CUENTA.map((k) => cuentas[k]));
}

// PUT /api/libro-diario/cuentas  { cuentas: [{ clave, codigo, nombre }] }
export async function guardarCuentas(req, res) {
    const { empresaId } = req.usuario;
    const lista = req.body?.cuentas;
    if (!Array.isArray(lista) || lista.length === 0) {
        return res.status(400).json({ error: 'Faltan las cuentas' });
    }
    for (const c of lista) {
        if (!CLAVES_CUENTA.includes(c?.clave)) return res.status(400).json({ error: 'Cuenta desconocida' });
        const codigo = String(c.codigo || '').trim();
        const nombre = String(c.nombre || '').trim();
        if (!codigo || !nombre) return res.status(400).json({ error: 'Cada cuenta necesita código y nombre' });
        if (codigo.length > 30 || nombre.length > 80) return res.status(400).json({ error: 'Código o nombre demasiado largo' });
        c.codigo = codigo;
        c.nombre = nombre;
    }
    await transaccionDeEmpresa(empresaId, async (cliente) => {
        for (const c of lista) {
            await cliente.query(
                `INSERT INTO libro_cuentas (empresa_id, clave, codigo, nombre) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (empresa_id, clave) DO UPDATE SET codigo = $3, nombre = $4, actualizado_en = now()`,
                [empresaId, c.clave, c.codigo, c.nombre]
            );
        }
    });
    const cuentas = await cargarCuentas(empresaId);
    res.json(CLAVES_CUENTA.map((k) => cuentas[k]));
}
