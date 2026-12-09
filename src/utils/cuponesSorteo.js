import { ErrorNegocio } from './errorNegocio.js';
import { celularNormalizado } from './celularNormalizado.js';

// Sorteo con cupones: 1 cupon por cada `monto_por_cupon` Gs de compras al
// contado; el sobrante se acumula por cliente (sorteo_clientes). Todo corre
// dentro de la transaccion de la venta (el `client` que recibe cada funcion),
// asi un fallo en la venta tambien deshace los cupones.

// Sorteo activo y vigente hoy (fecha de Paraguay), o null. Solo si la empresa
// tiene el modulo habilitado por EMPREMAS.
export async function sorteoVigente(client, empresaId) {
    const r = await client.query(
        `SELECT s.*, to_char(s.fecha_sorteo, 'YYYY-MM-DD') AS fecha_sorteo_texto FROM sorteos s
          JOIN empresas e ON e.id = s.empresa_id
         WHERE s.empresa_id = $1 AND s.activo = true AND e.sorteos_habilitado = true
           AND (s.vigente_desde IS NULL OR s.vigente_desde <= (now() AT TIME ZONE 'America/Asuncion')::date)
           AND (s.vigente_hasta IS NULL OR s.vigente_hasta >= (now() AT TIME ZONE 'America/Asuncion')::date)`,
        [empresaId]
    );
    return r.rows[0] || null;
}

// Cliente que participa del sorteo, a partir de lo que cargo el cajero:
// - con cliente ya elegido: se le completa el celular si no tenia;
// - sin cliente: se busca por celular (ultimos 9 digitos, igual que las
//   reservas publicas) y si no existe se crea. Se hace aca (en el servidor) y no
//   desde el front porque el cajero no tiene permiso para crear clientes.
export async function clienteParaSorteo(client, empresaId, clienteId, datos) {
    const nombre = String(datos?.nombre || '').trim();
    const celular = celularNormalizado(datos?.celular);

    if (clienteId) {
        const fila = await client.query(`SELECT id, nombre, celular, telefono, es_generico FROM clientes WHERE id = $1`, [clienteId]);
        const c = fila.rows[0];
        if (!c) throw new ErrorNegocio('El cliente no existe');
        // Un cliente ya registrado con celular o teléfono no necesita que se lo
        // vuelvan a cargar: se usa el que tiene. Solo si el cajero escribió un
        // celular y el cliente no tenía ninguno, se completa la ficha.
        if (!c.celular && !c.telefono && celular) {
            await client.query(`UPDATE clientes SET celular = $2 WHERE id = $1`, [clienteId, celular]);
            c.celular = celular;
        }
        const contacto = c.celular || c.telefono;
        if (!contacto) throw new ErrorNegocio('Para participar del sorteo cargá el celular del cliente');
        return { id: c.id, nombre: c.nombre, celular: contacto };
    }

    // 11 dígitos alcanzan para un teléfono fijo (595 + 21 + 6 dígitos): un
    // cliente ya registrado solo con teléfono también participa.
    if (!nombre || !celular || celular.length < 11) {
        throw new ErrorNegocio('Para participar del sorteo cargá nombre y celular del cliente');
    }
    const existente = await client.query(
        `SELECT id, nombre, COALESCE(celular, telefono) AS celular FROM clientes
          WHERE activo = true AND es_generico = false
            AND (right(regexp_replace(COALESCE(celular, ''), '\\D', '', 'g'), 8) = right($1, 8)
              OR right(regexp_replace(COALESCE(telefono, ''), '\\D', '', 'g'), 8) = right($1, 8))
          ORDER BY creado_en DESC LIMIT 1`,
        [celular]
    );
    if (existente.rows[0]) return existente.rows[0];
    const nuevo = await client.query(
        `INSERT INTO clientes (empresa_id, nombre, celular) VALUES ($1, $2, $3) RETURNING id, nombre, celular`,
        [empresaId, nombre, celular]
    );
    return nuevo.rows[0];
}

// Cantidad de cupones y sobrante nuevo para un pendiente + total (pura, la usa
// tambien el front para avisar antes de cerrar la venta).
export function calcularCupones(pendiente, total, montoPorCupon) {
    const base = Number(pendiente) + Number(total);
    const cupones = Math.floor(base / Number(montoPorCupon));
    return { cupones, pendienteNuevo: base - cupones * Number(montoPorCupon) };
}

export async function pendienteDeCliente(client, sorteoId, clienteId) {
    const r = await client.query(
        `SELECT monto_pendiente FROM sorteo_clientes WHERE sorteo_id = $1 AND cliente_id = $2`,
        [sorteoId, clienteId]
    );
    return Number(r.rows[0]?.monto_pendiente || 0);
}

// Emite los cupones de una venta contado. Devuelve { cupones: [...], pendiente }.
// Bloquea la fila del sorteo (numeracion correlativa sin duplicados) y la del
// acumulador del cliente.
export async function emitirCuponesDeVenta(client, { empresaId, sorteo, ventaId, cliente, total, cobroId = null }) {
    await client.query(
        `INSERT INTO sorteo_clientes (empresa_id, sorteo_id, cliente_id, monto_pendiente)
         VALUES ($1, $2, $3, 0) ON CONFLICT (sorteo_id, cliente_id) DO NOTHING`,
        [empresaId, sorteo.id, cliente.id]
    );
    const acum = await client.query(
        `SELECT monto_pendiente FROM sorteo_clientes WHERE sorteo_id = $1 AND cliente_id = $2 FOR UPDATE`,
        [sorteo.id, cliente.id]
    );
    const { cupones: cantidad, pendienteNuevo } = calcularCupones(
        acum.rows[0].monto_pendiente, total, sorteo.monto_por_cupon
    );
    await client.query(
        `UPDATE sorteo_clientes SET monto_pendiente = $3 WHERE sorteo_id = $1 AND cliente_id = $2`,
        [sorteo.id, cliente.id, pendienteNuevo]
    );
    if (cantidad === 0) return { cupones: [], pendiente: pendienteNuevo };

    const numeracion = await client.query(
        `UPDATE sorteos SET siguiente_numero = siguiente_numero + $2 WHERE id = $1
         RETURNING siguiente_numero - $2 AS primero`,
        [sorteo.id, cantidad]
    );
    const primero = Number(numeracion.rows[0].primero);
    const cupones = [];
    for (let i = 0; i < cantidad; i++) {
        const numero = primero + i;
        await client.query(
            `INSERT INTO sorteo_cupones (empresa_id, sorteo_id, numero, venta_id, cliente_id, cliente_nombre, cliente_celular, monto_por_cupon, cobro_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [empresaId, sorteo.id, numero, ventaId, cliente.id, cliente.nombre, cliente.celular, sorteo.monto_por_cupon, cobroId]
        );
        cupones.push({ numero, clienteNombre: cliente.nombre, clienteCelular: cliente.celular });
    }
    return { cupones, pendiente: pendienteNuevo };
}

// Cupones por un cobro de ventas a credito (se llama al emitir el recibo).
// Suma al acumulado del cliente lo cobrado de cada factura que cumpla TODO:
//   - el sorteo admite credito (credito_max_dias) y esta vigente hoy;
//   - el plazo de la factura (vencimiento - dia de la venta) no pasa de ese maximo;
//   - se cobra a tiempo: hoy <= vencimiento (inclusive);
//   - la venta se hizo dentro de las fechas del sorteo (el cobro, hoy, ya esta
//     dentro porque el sorteo tiene que estar vigente).
// `aplicaciones` = [{ ventaId, montoAplicado }] del cobro. Devuelve null si nada
// de este cobro participa, o { cupones, pendiente, sorteo } (cupones puede ser
// [] si todavia no se junto el monto).
export async function emitirCuponesDeCobro(client, { empresaId, cobroId, clienteId, aplicaciones }) {
    if (!aplicaciones || aplicaciones.length === 0) return null;
    const sorteo = await sorteoVigente(client, empresaId);
    if (!sorteo || !sorteo.credito_max_dias) return null;

    const elegibles = await client.query(
        `SELECT v.id, ap.monto
           FROM unnest($1::uuid[], $2::numeric[]) AS ap(id, monto)
           JOIN ventas v ON v.id = ap.id
          WHERE v.anulada = false AND v.tipo_pago = 'credito' AND v.vencimiento IS NOT NULL
            AND v.vencimiento - (v.creado_en AT TIME ZONE 'America/Asuncion')::date <= $3
            AND (now() AT TIME ZONE 'America/Asuncion')::date <= v.vencimiento
            AND ($4::date IS NULL OR (v.creado_en AT TIME ZONE 'America/Asuncion')::date >= $4::date)
            AND ($5::date IS NULL OR (v.creado_en AT TIME ZONE 'America/Asuncion')::date <= $5::date)`,
        [
            aplicaciones.map((a) => a.ventaId),
            aplicaciones.map((a) => a.montoAplicado),
            sorteo.credito_max_dias,
            sorteo.vigente_desde,
            sorteo.vigente_hasta,
        ]
    );
    if (elegibles.rows.length === 0) return null;
    const total = elegibles.rows.reduce((suma, f) => suma + Number(f.monto), 0);
    if (!(total > 0)) return null;

    const fila = await client.query(`SELECT id, nombre, celular, telefono, es_generico FROM clientes WHERE id = $1`, [clienteId]);
    const c = fila.rows[0];
    if (!c || c.es_generico) return null;

    // Sin celular ni telefono igual participa (el nombre queda en el cupon):
    // no se frena el cobro por esto.
    const participante = { id: c.id, nombre: c.nombre, celular: c.celular || c.telefono || null };
    const emision = await emitirCuponesDeVenta(client, {
        empresaId,
        sorteo,
        ventaId: elegibles.rows[elegibles.rows.length - 1].id,
        cliente: participante,
        total,
        cobroId,
    });
    return {
        ...emision,
        sorteo: {
            nombre: sorteo.nombre,
            fechaSorteo: sorteo.fecha_sorteo_texto,
            premios: sorteo.premios,
            montoPorCupon: Number(sorteo.monto_por_cupon),
        },
    };
}

// Revierte la participacion de una venta en el sorteo (venta anulada o Nota
// de Credito total): anula sus cupones y devuelve el sobrante al cliente.
// Antes de la venta el cliente tenia p0, despues p1 = p0 + total - n*monto,
// asi que se revierte con p1 - total + n*monto (piso en 0 si hubo ventas
// posteriores que ya consumieron ese sobrante). Funciona tambien si la venta
// no dio cupones (n = 0): igual saca su aporte del acumulador.
export async function anularCuponesDeVenta(client, ventaId) {
    const v = await client.query(
        `SELECT v.sorteo_id, v.cliente_id, v.total, s.monto_por_cupon
           FROM ventas v JOIN sorteos s ON s.id = v.sorteo_id
          WHERE v.id = $1`,
        [ventaId]
    );
    if (!v.rows[0]) return 0;
    const { sorteo_id, cliente_id, total, monto_por_cupon } = v.rows[0];
    const cupones = await client.query(
        `UPDATE sorteo_cupones SET anulado = true WHERE venta_id = $1 AND anulado = false RETURNING id, monto_por_cupon`,
        [ventaId]
    );
    // El monto por cupon pudo cambiar despues de la venta: cada cupon guarda el
    // monto con el que se emitio (los viejos sin dato usan el del sorteo).
    const montoEmitido = cupones.rows.reduce((suma, c) => suma + Number(c.monto_por_cupon ?? monto_por_cupon), 0);
    await client.query(
        `UPDATE sorteo_clientes
            SET monto_pendiente = GREATEST(0, monto_pendiente - $3 + $4)
          WHERE sorteo_id = $1 AND cliente_id = $2`,
        [sorteo_id, cliente_id, total, montoEmitido]
    );
    // Evita revertir dos veces si se vuelve a llamar (anulada + NC total).
    await client.query(`UPDATE ventas SET sorteo_id = NULL WHERE id = $1`, [ventaId]);
    return cupones.rows.length;
}
