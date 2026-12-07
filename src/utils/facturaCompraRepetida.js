// Evita cargar dos veces la misma factura de un proveedor, sea electronica o
// no. Se compara el numero de factura sin guiones ni espacios, y tambien cuando
// uno de los dos esta abreviado ("1803424" vs "001-007-1803424"): si uno
// termina como el otro (4 digitos o mas) se considera la misma factura.

export function digitosDeFactura(numero) {
    return String(numero || '').replace(/\D/g, '');
}

// Parametros: $1 = proveedor, $2 = numero de factura en digitos.
export const SQL_FACTURA_REPETIDA = `
    SELECT id, to_char(fecha_compra, 'DD/MM/YYYY') AS fecha, total
      FROM compras
     WHERE proveedor_id = $1 AND anulada = false
       AND length(regexp_replace(COALESCE(numero_factura, ''), '\\D', '', 'g')) >= 4
       AND (
            regexp_replace(COALESCE(numero_factura, ''), '\\D', '', 'g') = $2
         OR regexp_replace(COALESCE(numero_factura, ''), '\\D', '', 'g') LIKE '%' || $2
         OR $2 LIKE '%' || regexp_replace(COALESCE(numero_factura, ''), '\\D', '', 'g')
       )
     ORDER BY creado_en DESC LIMIT 1`;

// Compra ya cargada con ese numero de factura de ese proveedor, o null.
// `ejecutar(sql, params)` es la consulta del contexto (transaccion o empresa).
export async function buscarFacturaRepetida(ejecutar, proveedorId, numeroFactura) {
    const digitos = digitosDeFactura(numeroFactura);
    if (!proveedorId || digitos.length < 4) return null;
    const r = await ejecutar(SQL_FACTURA_REPETIDA, [proveedorId, digitos]);
    return r.rows[0] || null;
}
